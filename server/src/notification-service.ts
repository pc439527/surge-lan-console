import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { isIP } from "node:net";
import { request as httpsRequest } from "node:https";
import type { AppDatabase } from "./database.js";
import type { ConsoleEvent, ConsoleEventType, EventBus } from "./event-bus.js";
import { CoreError } from "./errors.js";
import { providerBackoffRemainingMs } from "./notification-backoff.js";
import type { RuntimeVault } from "./runtime-vault.js";
import type { SecretVault } from "./secret-vault.js";

const EVENT_TYPES: ConsoleEventType[] = [
  "device-offline", "device-recovery", "surge-authentication-error",
  "dns-failure", "dns-high-latency", "dns-recovery",
  "policy-node-unreachable", "policy-node-recovery",
  "event-warning", "event-error",
  "profile-reload-success", "profile-reload-failure",
  "scheduled-job-failure", "scheduled-job-recovery",
  "engine-restart", "unauthorized-ban", "daily-digest",
];

/**
 * Phase 16 P0: event taxonomy for the Notification state machine.
 *
 * Stateful conditions (device offline, DNS, policy node, scheduled job, auth)
 * pair with a recovery event and are modeled by the per-channel+fingerprint
 * Active state: the FIRST failure sends exactly one notification, repeats
 * while still Active are suppressed (cooldown expiry must NOT act as an
 * implicit repeat reminder), and only a transition back to normal sends one
 * Recovery. A new failure after Recovery is a new condition and may notify.
 *
 * Stateless occurrences (digest, warnings/errors, reload results, restart...)
 * have no persistent condition. They never touch the Active state and are
 * throttled by rule cooldown + quiet hours only, so they can still repeat
 * under reasonable rules. Any future explicit repeat/reminder must be a
 * deliberate design, never cooldown-based re-sends.
 */
const STATELESS_EVENT_TYPES = new Set<ConsoleEventType>([
  "event-warning",
  "event-error",
  "profile-reload-success",
  "profile-reload-failure",
  "engine-restart",
  "unauthorized-ban",
  "daily-digest",
]);



interface ChannelRow {
  id: string;
  provider: "bark";
  name: string;
  enabled: number;
  secret_id: string | null;
  created_at: string;
  updated_at: string;
}

interface RuleRow {
  id: string;
  channel_id: string;
  event_type: ConsoleEventType;
  enabled: number;
  cooldown_seconds: number;
  quiet_start: string | null;
  quiet_end: string | null;
  time_zone: string;
  created_at: string;
  updated_at: string;
}

interface EventStateRow {
  /** True only after the active condition was successfully delivered. */
  active: number;
  last_sent_at: string | null;
}

export interface NotificationChannel {
  id: string;
  provider: "bark";
  name: string;
  enabled: boolean;
  configured: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRule {
  id: string;
  channelId: string;
  eventType: ConsoleEventType;
  enabled: boolean;
  cooldownSeconds: number;
  quietStart: string | null;
  quietEnd: string | null;
  timeZone: string;
  updatedAt: string;
}

export interface NotificationHistoryItem {
  id: string;
  channelId: string | null;
  eventType: string;
  fingerprint: string;
  title: string;
  body: string;
  status: "sent" | "error" | "suppressed";
  errorMessage: string | null;
  createdAt: string;
}

export function isForbiddenNotificationAddress(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0] ?? "";
  if (isIP(normalized) === 4) {
    const [a, b] = normalized.split(".").map(Number);
    return a === 0 || a === 127 || (a === 169 && b === 254) || a >= 224;
  }
  if (isIP(normalized) === 6) {
    return normalized === "::" || normalized === "::1" || normalized.startsWith("fe8") || normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb") || normalized.startsWith("ff");
  }
  return true;
}

async function resolveNotificationTarget(hostname: string): Promise<{ address: string; family: number }> {
  let results;
  try { results = await lookup(hostname, { all: true, verbatim: true }); }
  catch { throw new CoreError("bark_unreachable", 502, "无法解析 Bark 服务地址。"); }
  if (results.length === 0 || results.some((entry) => isForbiddenNotificationAddress(entry.address))) {
    throw new CoreError("invalid_bark_endpoint", 400, "Bark 服务解析到了禁止访问的地址。");
  }
  return results[0] as { address: string; family: number };
}

export class NotificationService {
  private readonly unsubscribe: () => void;

  constructor(
    private readonly database: AppDatabase,
    private readonly vault: SecretVault,
    private readonly runtimeVault: RuntimeVault,
    eventBus: EventBus,
  ) {
    this.unsubscribe = eventBus.subscribe((event) => { void this.handleEvent(event); });
  }

  close(): void { this.unsubscribe(); }

  listChannels(): NotificationChannel[] {
    return this.database.queryAll<ChannelRow>(`
      SELECT id, provider, name, enabled, secret_id, created_at, updated_at
      FROM notification_channels ORDER BY created_at ASC
    `).map((row) => this.publicChannel(row));
  }

  saveChannel(input: { id?: string; name: string; endpoint?: string; enabled?: boolean }, vaultKey: Buffer): NotificationChannel {
    const name = input.name.trim();
    if (!name || name.length > 80) throw new CoreError("invalid_channel", 400, "通知渠道名称不能为空且不能超过 80 个字符。");
    const existing = input.id ? this.findChannel(input.id) : null;
    const id = existing?.id ?? `notify-${randomUUID()}`;
    const secretId = existing?.secret_id ?? `notification:${id}:bark-endpoint`;
    const endpoint = input.endpoint?.trim();
    if (!existing && !endpoint) throw new CoreError("bark_endpoint_required", 400, "请填写 Bark Token 地址。");
    if (endpoint) this.validateBarkEndpoint(endpoint);
    const now = new Date().toISOString();

    this.database.transaction(() => {
      if (endpoint) this.vault.put(secretId, "bark-endpoint", endpoint, vaultKey);
      if (existing) {
        this.database.execute(`
          UPDATE notification_channels SET name = ?, enabled = ?, secret_id = ?, updated_at = ? WHERE id = ?
        `, name, input.enabled === undefined ? existing.enabled : Number(input.enabled), secretId, now, id);
      } else {
        this.database.execute(`
          INSERT INTO notification_channels(id, provider, name, enabled, secret_id, created_at, updated_at)
          VALUES (?, 'bark', ?, ?, ?, ?, ?)
        `, id, name, input.enabled === false ? 0 : 1, secretId, now, now);
        for (const eventType of EVENT_TYPES) {
          this.database.execute(`
            INSERT INTO notification_rules(id, channel_id, event_type, enabled, cooldown_seconds, quiet_start, quiet_end, time_zone, created_at, updated_at)
            VALUES (?, ?, ?, 1, ?, NULL, NULL, 'Asia/Shanghai', ?, ?)
          `, `rule-${randomUUID()}`, id, eventType, this.defaultCooldown(eventType), now, now);
        }
      }
    });
    return this.requireChannel(id);
  }

  deleteChannel(id: string): void {
    const row = this.requireChannelRow(id);
    this.database.transaction(() => {
      this.database.execute("DELETE FROM notification_channels WHERE id = ?", id);
      if (row.secret_id) this.vault.delete(row.secret_id);
    });
  }

  listRules(channelId?: string): NotificationRule[] {
    const rows = channelId
      ? this.database.queryAll<RuleRow>(`SELECT * FROM notification_rules WHERE channel_id = ? ORDER BY event_type`, channelId)
      : this.database.queryAll<RuleRow>(`SELECT * FROM notification_rules ORDER BY channel_id, event_type`);
    return rows.map((row) => ({
      id: row.id,
      channelId: row.channel_id,
      eventType: row.event_type,
      enabled: Boolean(row.enabled),
      cooldownSeconds: row.cooldown_seconds,
      quietStart: row.quiet_start,
      quietEnd: row.quiet_end,
      timeZone: row.time_zone,
      updatedAt: row.updated_at,
    }));
  }

  updateRule(id: string, input: { enabled?: boolean; cooldownSeconds?: number; quietStart?: string | null; quietEnd?: string | null; timeZone?: string }): NotificationRule {
    const row = this.database.queryOne<RuleRow>("SELECT * FROM notification_rules WHERE id = ?", id);
    if (!row) throw new CoreError("rule_not_found", 404, "通知规则不存在。");
    const cooldown = input.cooldownSeconds ?? row.cooldown_seconds;
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 86_400) throw new CoreError("invalid_rule", 400, "Cooldown 必须在 0-86400 秒之间。");
    const quietStart = input.quietStart === undefined ? row.quiet_start : this.validateClock(input.quietStart);
    const quietEnd = input.quietEnd === undefined ? row.quiet_end : this.validateClock(input.quietEnd);
    const timeZone = input.timeZone?.trim() || row.time_zone;
    this.validateTimeZone(timeZone);
    this.database.execute(`
      UPDATE notification_rules
      SET enabled = ?, cooldown_seconds = ?, quiet_start = ?, quiet_end = ?, time_zone = ?, updated_at = ?
      WHERE id = ?
    `, input.enabled === undefined ? row.enabled : Number(input.enabled), cooldown, quietStart, quietEnd, timeZone, new Date().toISOString(), id);
    return this.listRules().find((rule) => rule.id === id) as NotificationRule;
  }

  listHistory(limit = 100): NotificationHistoryItem[] {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    return this.database.queryAll<{
      id: string; channel_id: string | null; event_type: string; fingerprint: string; title: string; body: string;
      status: "sent" | "error" | "suppressed"; error_message: string | null; created_at: string;
    }>(`
      SELECT id, channel_id, event_type, fingerprint, title, body, status, error_message, created_at
      FROM notification_history ORDER BY created_at DESC LIMIT ?
    `, safeLimit).map((row) => ({
      id: row.id, channelId: row.channel_id, eventType: row.event_type, fingerprint: row.fingerprint,
      title: row.title, body: row.body, status: row.status, errorMessage: row.error_message, createdAt: row.created_at,
    }));
  }

  async testChannel(id: string, vaultKey: Buffer): Promise<void> {
    const row = this.requireChannelRow(id);
    if (!row.secret_id) throw new CoreError("channel_not_configured", 409, "Bark 渠道尚未配置 Token 地址。");
    const endpoint = this.vault.read(row.secret_id, "bark-endpoint", vaultKey);
    try {
      await this.sendBark(endpoint, "Surge LAN Console", "Bark 通知测试成功");
      this.recordHistory(id, "test", `test:${id}`, "Surge LAN Console", "Bark 通知测试成功", "sent", null);
    } catch (error) {
      const message = error instanceof CoreError ? error.message : "Bark 推送失败";
      this.recordHistory(id, "test", `test:${id}`, "Surge LAN Console", "Bark 通知测试失败", "error", message);
      throw error;
    }
  }

  private async handleEvent(event: ConsoleEvent): Promise<void> {
    if (!this.runtimeVault.isUnlocked()) return;
    const channels = this.database.queryAll<ChannelRow>(`
      SELECT id, provider, name, enabled, secret_id, created_at, updated_at FROM notification_channels WHERE enabled = 1
    `);
    for (const channel of channels) {
      const rule = this.database.queryOne<RuleRow>(`
        SELECT * FROM notification_rules WHERE channel_id = ? AND event_type = ? AND enabled = 1
      `, channel.id, event.type);
      if (!rule || !channel.secret_id) continue;
      await this.dispatch(channel, rule, event);
    }
  }

  private async dispatch(channel: ChannelRow, rule: RuleRow, event: ConsoleEvent): Promise<void> {
    if (!channel.secret_id) return;
    const state = this.database.queryOne<EventStateRow>(`
      SELECT active, last_sent_at FROM event_states WHERE channel_id = ? AND fingerprint = ?
    `, channel.id, event.fingerprint);

    const stateful = !STATELESS_EVENT_TYPES.has(event.type);

    if (stateful) {
      // Recovery is meaningful only when the corresponding active condition was
      // actually delivered. A condition suppressed entirely by Quiet Hours — or
      // whose Bark delivery failed — must never produce a standalone Recovery.
      if (event.recovery && !state?.active) return;

      // Phase 16 P0: a repeated failure while the condition is still Active is
      // suppressed unconditionally. Cooldown expiry must NOT resurrect the
      // notification — otherwise every Node Quality cycle re-alerts every node
      // that stayed unreachable (AGENTS.md: "不得每次 polling failure 都推送").
      // The next notification for this fingerprint requires a Recovery first.
      if (!event.recovery && state?.active) return;
    } else if (state?.last_sent_at) {
      // Stateless occurrences (digest, event warnings/errors, reload results,
      // restart...) are not gated by the Active model. Cooldown is the explicit
      // throttle that keeps them repeatable without spamming.
      const elapsed = Date.now() - new Date(state.last_sent_at).getTime();
      if (elapsed < rule.cooldown_seconds * 1000) {
        this.recordHistory(channel.id, event.type, event.fingerprint, event.title, event.body, "suppressed", "cooldown");
        return;
      }
    }

    if (this.inQuietHours(rule)) {
      // Do not mark a newly observed failure as active when nobody was notified.
      // If a previously-notified failure recovers during Quiet Hours, clear its
      // active state so it cannot emit a stale Recovery after the quiet window.
      if (event.recovery && state?.active) {
        this.setEventState(channel.id, event.fingerprint, false, state.last_sent_at);
      }
      this.recordHistory(channel.id, event.type, event.fingerprint, event.title, event.body, "suppressed", "quiet-hours");
      return;
    }

    const providerBackoffMs = this.providerBackoffRemaining(channel.id);
    if (providerBackoffMs > 0) {
      this.recordHistory(
        channel.id,
        event.type,
        event.fingerprint,
        event.title,
        event.body,
        "suppressed",
        `provider-backoff:${Math.ceil(providerBackoffMs / 1000)}s`,
      );
      return;
    }

    const key = this.runtimeVault.getKey();
    try {
      const endpoint = this.vault.read(channel.secret_id, "bark-endpoint", key);
      await this.sendBark(endpoint, event.title, event.body);
      const sentAt = new Date().toISOString();
      // Provider delivery SUCCEEDED → reflect the event on the Active model:
      //  - stateful failure → Active (one notification per condition)
      //  - stateful recovery → cleared (so a later failure may notify again)
      //  - stateless occurrence → cooldown stamp only, Active never touched.
      // A failed delivery (catch below) never writes event_states, so Bark
      // errors can not establish an Active condition nobody received.
      this.setEventState(channel.id, event.fingerprint, stateful ? !event.recovery : false, sentAt);
      this.recordHistory(channel.id, event.type, event.fingerprint, event.title, event.body, "sent", null);
    } catch (error) {
      const message = error instanceof CoreError ? error.message : "Bark 推送失败";
      this.recordHistory(channel.id, event.type, event.fingerprint, event.title, event.body, "error", message);
    } finally {
      key.fill(0);
    }
  }

  private providerBackoffRemaining(channelId: string): number {
    const attempts = this.database.queryAll<{ status: "sent" | "error"; created_at: string }>(`
      SELECT status, created_at
      FROM notification_history
      WHERE channel_id = ? AND status IN ('sent', 'error')
      ORDER BY created_at DESC
      LIMIT 10
    `, channelId);
    return providerBackoffRemainingMs(
      attempts.map((attempt) => ({ status: attempt.status, createdAt: attempt.created_at })),
    );
  }

  private async sendBark(endpoint: string, title: string, body: string): Promise<void> {
    const target = new URL(endpoint);
    target.pathname = `${target.pathname.replace(/\/$/, "")}/${encodeURIComponent(title)}/${encodeURIComponent(body)}`;
    const resolved = await resolveNotificationTarget(target.hostname);
    const requestFn = target.protocol === "https:" ? httpsRequest : httpRequest;
    await new Promise<void>((resolve, reject) => {
      const request = requestFn({
        protocol: target.protocol,
        hostname: resolved.address,
        family: resolved.family,
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        method: "GET",
        servername: target.protocol === "https:" ? target.hostname : undefined,
        headers: { Accept: "application/json", Host: target.host },
      }, (response) => {
        response.resume();
        response.on("end", () => {
          const status = response.statusCode ?? 500;
          if (status >= 200 && status < 300) resolve();
          else reject(new CoreError("bark_failed", 502, `Bark 服务返回 HTTP ${status}。`));
        });
      });
      request.setTimeout(8_000, () => request.destroy(new Error("timeout")));
      request.on("error", () => reject(new CoreError("bark_unreachable", 502, "无法连接 Bark 服务。")));
      request.end();
    });
  }

  private setEventState(channelId: string, fingerprint: string, active: boolean, lastSentAt: string | null): void {
    this.database.execute(`
      INSERT INTO event_states(channel_id, fingerprint, active, last_sent_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(channel_id, fingerprint) DO UPDATE SET
        active = excluded.active, last_sent_at = excluded.last_sent_at, updated_at = excluded.updated_at
    `, channelId, fingerprint, Number(active), lastSentAt, new Date().toISOString());
  }

  private recordHistory(channelId: string | null, eventType: string, fingerprint: string, title: string, body: string, status: "sent" | "error" | "suppressed", errorMessage: string | null): void {
    this.database.execute(`
      INSERT INTO notification_history(id, channel_id, event_type, fingerprint, title, body, status, error_message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, `history-${randomUUID()}`, channelId, eventType, fingerprint, title.slice(0, 200), body.slice(0, 2000), status, errorMessage?.slice(0, 500) ?? null, new Date().toISOString());
  }

  private findChannel(id: string): ChannelRow | null {
    return this.database.queryOne<ChannelRow>(`SELECT id, provider, name, enabled, secret_id, created_at, updated_at FROM notification_channels WHERE id = ?`, id);
  }

  private requireChannelRow(id: string): ChannelRow {
    const row = this.findChannel(id);
    if (!row) throw new CoreError("channel_not_found", 404, "通知渠道不存在。");
    return row;
  }

  private requireChannel(id: string): NotificationChannel { return this.publicChannel(this.requireChannelRow(id)); }
  private publicChannel(row: ChannelRow): NotificationChannel {
    return { id: row.id, provider: row.provider, name: row.name, enabled: Boolean(row.enabled), configured: Boolean(row.secret_id), createdAt: row.created_at, updatedAt: row.updated_at };
  }

  private validateBarkEndpoint(endpoint: string): void {
    let url: URL;
    try { url = new URL(endpoint); } catch { throw new CoreError("invalid_bark_endpoint", 400, "Bark Token 地址不是有效 URL。"); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.pathname === "/") {
      throw new CoreError("invalid_bark_endpoint", 400, "Bark Token 地址必须是包含 Device Key 的 HTTP(S) URL。");
    }
    if (isIP(url.hostname) && isForbiddenNotificationAddress(url.hostname)) {
      throw new CoreError("invalid_bark_endpoint", 400, "Bark Token 地址不能指向本机、链路本地或保留地址。");
    }
  }

  private validateClock(value: string | null): string | null {
    if (value === null || value === "") return null;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new CoreError("invalid_quiet_hours", 400, "Quiet Hours 时间必须为 HH:mm。");
    return value;
  }

  private validateTimeZone(value: string): void {
    try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(); }
    catch { throw new CoreError("invalid_time_zone", 400, "时区名称无效。"); }
  }

  private inQuietHours(rule: RuleRow): boolean {
    if (!rule.quiet_start || !rule.quiet_end) return false;
    try {
      const parts = new Intl.DateTimeFormat("en-GB", { timeZone: rule.time_zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
      const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
      const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
      const current = hour * 60 + minute;
      const toMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
      const start = toMinutes(rule.quiet_start); const end = toMinutes(rule.quiet_end);
      return start === end ? false : start < end ? current >= start && current < end : current >= start || current < end;
    } catch { return false; }
  }

  private defaultCooldown(type: ConsoleEventType): number {
    if (type === "event-warning") return 900;
    if (type === "event-error") return 300;
    if (type === "daily-digest") return 3600;
    return 300;
  }
}
