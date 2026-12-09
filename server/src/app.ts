import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";
import { BackupService } from "./backup-service.js";
import { AppDatabase } from "./database.js";
import { UnlockRateLimiter } from "./unlock-rate-limiter.js";
import { AuthError, AuthService } from "./auth-service.js";
import { ConnectionService, type ConnectionInput } from "./connection-service.js";
import { ErrorAnalyticsService } from "./error-analytics.js";
import { EventBus } from "./event-bus.js";
import { CoreError } from "./errors.js";
import { EventsHistoryService } from "./events-history.js";
import { HealthAnalyticsService, type HealthRange } from "./health-analytics.js";
import { NotificationService } from "./notification-service.js";
import { PolicyTrafficAnalyticsService } from "./policy-traffic-analytics.js";
import { ProfileHistoryService } from "./profile-history.js";
import { RetentionService } from "./retention-service.js";
import { RuntimeAnalyticsService } from "./runtime-analytics.js";
import { RuntimeVault } from "./runtime-vault.js";
import { SchedulerService } from "./scheduler-service.js";
import { SecretVault } from "./secret-vault.js";
import { SessionStore, type SessionInfo } from "./session-store.js";
import { McpService } from "./mcp-service.js";
import { SurgeTransport } from "./surge-transport.js";
import { TrafficAnalyticsService, type TrafficRange } from "./traffic-analytics.js";
import { TrafficThresholdService, parseTrafficThresholdInput } from "./traffic-threshold.js";
import { UpdateCheckService, type UpdateCheckConfig } from "./update-check-service.js";
import { queryNodeLatencyHistory } from "./node-quality-collector.js";

const SESSION_COOKIE = "slc_session";
const MAX_JSON_BODY_BYTES = 256 * 1024;
const MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024;
interface CoreAppOptions {
  databasePath: string;
  sessionIdleMs: number;
  sessionAbsoluteMs: number;
  /** Defense-in-depth against DNS rebinding (SLC_ALLOWED_HOST). Empty = no Host filtering. */
  allowedHosts?: string[];
  now?: () => number;
  onRestartRequested?: (restoreSucceeded: boolean) => void;
  updateCheck?: UpdateCheckConfig;
}
function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.statusCode = statusCode;
  response.setHeader("Content-Type", "application/json; charset=utf-8"); response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff"); response.setHeader("Referrer-Policy", "no-referrer"); response.end(JSON.stringify(body));
}
async function readBuffer(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []; let total = 0;
  for await (const chunk of request) { const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); total += buffer.length; if (total > limit) throw new CoreError("request_too_large", 413, "请求内容过大。"); chunks.push(buffer); }
  return Buffer.concat(chunks);
}
async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const buffer = await readBuffer(request, MAX_JSON_BODY_BYTES); if (buffer.length === 0) return {};
  try { const parsed = JSON.parse(buffer.toString("utf8")) as unknown; if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("object required"); return parsed as Record<string, unknown>; }
  catch { throw new CoreError("invalid_json", 400, "请求 JSON 无法解析。"); }
}
function stringField(body: Record<string, unknown>, key: string): string { const value = body[key]; return typeof value === "string" ? value : ""; }
function buildField(value: string | null): string { return (value ?? "").trim().slice(0, 128); }
function cookieValue(request: IncomingMessage, name: string): string | null {
  const cookie = request.headers.cookie; if (!cookie) return null;
  for (const segment of cookie.split(";")) { const [rawName, ...rest] = segment.trim().split("="); if (rawName === name) return rest.join("="); } return null;
}
function isSecureRequest(request: IncomingMessage): boolean {
  const forwardedProto = request.headers["x-forwarded-proto"];
  if (Array.isArray(forwardedProto)) return false;
  return forwardedProto?.trim().toLowerCase() === "https";
}
function setSessionCookie(request: IncomingMessage, response: ServerResponse, token: string, expiresAt: number, now: number): void {
  const maxAge = Math.max(1, Math.floor((expiresAt - now) / 1000)); const parts = [`${SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Strict", `Max-Age=${maxAge}`, "Priority=High"]; if (isSecureRequest(request)) parts.push("Secure"); response.setHeader("Set-Cookie", parts.join("; "));
}
function clearSessionCookie(request: IncomingMessage, response: ServerResponse): void {
  const parts = [`${SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Strict", "Max-Age=0", "Priority=High"]; if (isSecureRequest(request)) parts.push("Secure"); response.setHeader("Set-Cookie", parts.join("; "));
}
function requestIp(request: IncomingMessage): string {
  // Never key security controls from client-supplied forwarding headers. In the
  // supported Compose topology nginx is the only peer, so this deliberately
  // applies one conservative unlock budget to all users behind that proxy.
  return request.socket.remoteAddress || "unknown";
}
function ensureOrigin(request: IncomingMessage): void {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method ?? "GET")) return;
  const origin = request.headers.origin;
  const host = request.headers.host;
  const peer = request.socket.remoteAddress ?? "";
  const loopbackPeer = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
  // Local CLI/test automation may omit Origin. Every non-loopback write must
  // carry one unambiguous same-origin value.
  if (!origin && loopbackPeer) return;
  if (!origin || Array.isArray(origin) || !host) throw new CoreError("origin_rejected", 403, "请求来源校验失败。");
  try {
    if (new URL(origin).host !== host) throw new Error("origin mismatch");
  } catch {
    throw new CoreError("origin_rejected", 403, "请求来源校验失败。");
  }
}
// ensureOrigin cannot stop DNS rebinding: a rebound Origin equals the attacker
// Host and passes. When SLC_ALLOWED_HOST is configured, every request (any
// method) whose Host header is not on the list is rejected before anything
// else runs. Unset keeps the previous behavior.
function ensureAllowedHost(request: IncomingMessage, allowedHosts: string[]): void {
  if (allowedHosts.length === 0) return;
  const host = request.headers.host;
  if (!host || !allowedHosts.includes(host.trim().toLowerCase())) {
    throw new CoreError("host_not_allowed", 403, "请求 Host 不在允许列表中。");
  }
}
function decodedPathSegment(value: string): string {
  try { return decodeURIComponent(value); }
  catch { throw new CoreError("invalid_path", 400, "请求路径编码无效。"); }
}
function requireSession(sessions: SessionStore, token: string | null): SessionInfo { const session = sessions.get(token); if (!session) throw new CoreError("session_required", 401, "控制台已锁定，请重新输入 PIN。"); return session; }
function requireBackups(backups: BackupService | null): BackupService { if (!backups) throw new CoreError("backup_unavailable", 409, "当前数据库不支持持久化备份。"); return backups; }
function asConnectionInput(body: Record<string, unknown>): ConnectionInput {
  const platform = typeof body.platform === "string" ? body.platform : null;
  return { ...(typeof body.id === "string" ? { id: body.id } : {}), name: stringField(body, "name"), protocol: body.protocol === "https" ? "https" : "http", host: stringField(body, "host"), port: typeof body.port === "number" ? body.port : Number(body.port), platform: platform === "ios" || platform === "tvos" || platform === "macos" ? platform : null, ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}) };
}
function trafficRange(value: string | null): TrafficRange {
  if (value === null || value === "24h") return "24h";
  if (value === "7d" || value === "30d" || value === "90d" || value === "365d") return value;
  throw new CoreError("invalid_analytics_range", 400, "Traffic Analytics range 仅支持 24h、7d、30d、90d 或 365d。");
}
function healthRange(value: string | null): HealthRange {
  if (value === null || value === "24h") return "24h";
  if (value === "7d") return value;
  throw new CoreError("invalid_health_range", 400, "Health Analytics range 仅支持 24h 或 7d。");
}

export function createCoreApp(options: CoreAppOptions) {
  const now = options.now ?? (() => Date.now()); const database = new AppDatabase(options.databasePath);
  const allowedHosts = (options.allowedHosts ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean);
  const sessions = new SessionStore(options.sessionIdleMs, options.sessionAbsoluteMs, now); const runtimeVault = new RuntimeVault(); const secretVault = new SecretVault(database);
  const connections = new ConnectionService(database, secretVault); const surge = new SurgeTransport(); const events = new EventBus();
  const notifications = new NotificationService(database, secretVault, runtimeVault, events);
  const trafficAnalytics = new TrafficAnalyticsService(database, now);
  const policyTrafficAnalytics = new PolicyTrafficAnalyticsService(database, now);
  const healthAnalytics = new HealthAnalyticsService(database, now);
  const errorAnalytics = new ErrorAnalyticsService(database, now);
  const runtimeAnalytics = new RuntimeAnalyticsService(database, now);
  const eventsHistory = new EventsHistoryService(database);
  const profileHistory = new ProfileHistoryService(database, now);
  const retention = new RetentionService(database, now);
  const updateCheck = new UpdateCheckService(options.updateCheck);
  const trafficThresholds = new TrafficThresholdService(database, events, now);
  const backups = database.location() ? new BackupService(database) : null;
  const auth = new AuthService(database, sessions, runtimeVault); const limiter = new UnlockRateLimiter(now);
  const scheduler = new SchedulerService(database, connections, surge, events, runtimeVault, updateCheck, trafficThresholds);
  scheduler.start();
  let runtimeClosed = false;
  let runtimeQuiesced = false;
  let restoreInProgress = false;

  const quiesceRuntime = () => {
    if (runtimeQuiesced) return;
    runtimeQuiesced = true;
    scheduler.stop();
    notifications.close();
  };
  const closeRuntime = () => {
    if (runtimeClosed) return;
    runtimeClosed = true;
    quiesceRuntime();
    auth.lock();
    database.close();
  };

  const handleRequest = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const method = request.method ?? "GET"; const url = new URL(request.url ?? "/", "http://localhost"); const pathname = url.pathname; const sessionToken = cookieValue(request, SESSION_COOKIE);
    try {
      ensureAllowedHost(request, allowedHosts);
      ensureOrigin(request);
      if (method === "GET" && pathname === "/api/health") { sendJson(response, 200, { status: "ok", database: database.ping() ? "ok" : "error", initialized: auth.isInitialized() }); return; }
      if (method === "GET" && pathname === "/api/auth/state") { sendJson(response, 200, auth.state(sessionToken)); return; }
      if (method === "POST" && pathname === "/api/auth/setup") { const body = await readJson(request); const session = await auth.setup(stringField(body, "password"), stringField(body, "confirmPassword"), requestIp(request)); setSessionCookie(request, response, session.token, session.expiresAt, now()); sendJson(response, 201, auth.state(session.token)); return; }
      if (method === "POST" && pathname === "/api/auth/unlock") {
        const ip = requestIp(request);
        // Rate-limit admission happens before the body is read so a flood of
        // unlock requests cannot make Core buffer payloads while blocked.
        const admission = limiter.acquire(ip);
        if (!admission.accepted) {
          response.setHeader("Retry-After", admission.retryAfterSeconds.toString());
          if (admission.reason === "blocked") events.publish({ type: "unauthorized-ban", fingerprint: `auth:${ip}`, title: "Unauthorized Ban", body: "PIN 连续错误，当前来源已被临时限速。", severity: "warning" });
          throw new AuthError(admission.reason === "blocked" ? "too_many_attempts" : "unlock_busy", 429, admission.reason === "blocked" ? "PIN 错误次数过多，请稍后再试。" : "正在处理解锁请求，请稍后重试。");
        }
        try {
          const body = await readJson(request);
          const session = await auth.unlock(stringField(body, "password"), ip);
          limiter.success(ip);
          setSessionCookie(request, response, session.token, session.expiresAt, now());
          sendJson(response, 200, auth.state(session.token));
        } catch (error) {
          if (error instanceof AuthError && error.code === "invalid_password") limiter.failure(ip);
          throw error;
        } finally {
          admission.release();
        }
        return;
      }

      if (method === "POST" && pathname === "/api/auth/change-password") {
        const ip = requestIp(request);
        // Same admission discipline as unlock: the limiter gates before the
        // body is buffered, and a wrong current PIN consumes one failure.
        const admission = limiter.acquire(ip);
        if (!admission.accepted) {
          response.setHeader("Retry-After", admission.retryAfterSeconds.toString());
          if (admission.reason === "blocked") events.publish({ type: "unauthorized-ban", fingerprint: `auth:${ip}`, title: "Unauthorized Ban", body: "PIN 连续错误，当前来源已被临时限速。", severity: "warning" });
          throw new AuthError(admission.reason === "blocked" ? "too_many_attempts" : "unlock_busy", 429, admission.reason === "blocked" ? "PIN 错误次数过多，请稍后再试。" : "正在处理密码修改请求，请稍后重试。");
        }
        try {
          requireSession(sessions, sessionToken);
          const body = await readJson(request);
          await auth.changePassword(stringField(body, "currentPassword"), stringField(body, "newPassword"));
          limiter.success(ip);
          // The DEK is unchanged, so existing sessions and the runtime lease
          // stay valid — no cookie rotation needed.
          sendJson(response, 200, { ok: true });
        } catch (error) {
          if (error instanceof AuthError && error.code === "invalid_password") limiter.failure(ip);
          throw error;
        } finally {
          admission.release();
        }
        return;
      }

      if (method === "POST" && pathname === "/api/auth/lock") { requireSession(sessions, sessionToken); auth.lock(); clearSessionCookie(request, response); sendJson(response, 200, auth.state(null)); return; }

      if (method === "GET" && pathname === "/api/auth/sessions") { requireSession(sessions, sessionToken); sendJson(response, 200, { sessions: sessions.list(sessionToken) }); return; }
      const sessionRevokeMatch = pathname.match(/^\/api\/auth\/sessions\/([^/]+)$/);
      if (method === "DELETE" && sessionRevokeMatch) {
        requireSession(sessions, sessionToken);
        const sid = decodedPathSegment(sessionRevokeMatch[1] ?? "");
        const ownSid = sessions.sidForToken(sessionToken);
        if (!sessions.revokeBySid(sid)) throw new CoreError("session_not_found", 404, "会话不存在或已失效。");
        // Revoking the requesting session is an immediate personal lockout.
        if (ownSid === sid) clearSessionCookie(request, response);
        sendJson(response, 200, { ok: true });
        return;
      }

      if (method === "GET" && pathname === "/api/update-check") {
        requireSession(sessions, sessionToken);
        const result = await updateCheck.check({
          version: buildField(url.searchParams.get("version")),
          commit: buildField(url.searchParams.get("commit")),
          branch: buildField(url.searchParams.get("branch")),
        }, url.searchParams.get("refresh") === "1");
        sendJson(response, 200, result);
        return;
      }

      if (method === "GET" && pathname === "/api/connections") { requireSession(sessions, sessionToken); sendJson(response, 200, connections.list()); return; }
      if (method === "POST" && pathname === "/api/connections") { const session = requireSession(sessions, sessionToken); const body = await readJson(request); const created = connections.create(asConnectionInput(body), session.vaultKey); scheduler.ensureDefaults(created.id); sendJson(response, 201, created); return; }
      if (method === "POST" && pathname === "/api/connections/import") { const session = requireSession(sessions, sessionToken); const body = await readJson(request); const rawItems = Array.isArray(body.connections) ? body.connections : []; const items = rawItems.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)).map(asConnectionInput); const result = connections.importLegacy(items, session.vaultKey); scheduler.ensureDefaultsForAll(); sendJson(response, 200, result); return; }
      const connectionMatch = pathname.match(/^\/api\/connections\/([^/]+)$/);
      if (connectionMatch) {
        const id = decodedPathSegment(connectionMatch[1] ?? "");
        if (method === "PATCH") { const session = requireSession(sessions, sessionToken); const body = await readJson(request); const patch: Partial<ConnectionInput> = {}; if ("name" in body) patch.name = stringField(body, "name"); if (body.protocol === "http" || body.protocol === "https") patch.protocol = body.protocol; if ("host" in body) patch.host = stringField(body, "host"); if ("port" in body) patch.port = typeof body.port === "number" ? body.port : Number(body.port); if ("platform" in body) patch.platform = body.platform === "ios" || body.platform === "tvos" || body.platform === "macos" ? body.platform : null; if (typeof body.apiKey === "string" && body.apiKey.trim()) patch.apiKey = body.apiKey; sendJson(response, 200, connections.update(id, patch, session.vaultKey)); return; }
        if (method === "DELETE") { requireSession(sessions, sessionToken); connections.delete(id); sendJson(response, 200, { deleted: true }); return; }
      }
      const connectionTestMatch = pathname.match(/^\/api\/connections\/([^/]+)\/test$/);
      if (method === "POST" && connectionTestMatch) { const session = requireSession(sessions, sessionToken); const id = decodedPathSegment(connectionTestMatch[1] ?? ""); sendJson(response, 200, await surge.test(connections.getCredentials(id, session.vaultKey))); return; }

      if (method === "GET" && pathname === "/api/notifications/channels") { requireSession(sessions, sessionToken); sendJson(response, 200, notifications.listChannels()); return; }
      if (method === "POST" && pathname === "/api/notifications/channels") {
        const session = requireSession(sessions, sessionToken);
        const body = await readJson(request);
        sendJson(response, 201, notifications.saveChannel({
          name: stringField(body, "name"),
          endpoint: stringField(body, "endpoint"),
          provider: typeof body.provider === "string" ? body.provider : undefined,
          token: typeof body.token === "string" ? body.token : undefined,
          enabled: body.enabled !== false,
        }, session.vaultKey));
        return;
      }
      const channelMatch = pathname.match(/^\/api\/notifications\/channels\/([^/]+)$/);
      if (channelMatch) {
        const id = decodedPathSegment(channelMatch[1] ?? "");
        if (method === "PATCH") {
          const session = requireSession(sessions, sessionToken);
          const body = await readJson(request);
          const current = notifications.listChannels().find((channel) => channel.id === id);
          if (!current) throw new CoreError("channel_not_found", 404, "通知渠道不存在。");
          sendJson(response, 200, notifications.saveChannel({
            id,
            name: typeof body.name === "string" ? body.name : current.name,
            ...(typeof body.endpoint === "string" && body.endpoint.trim() ? { endpoint: body.endpoint } : {}),
            ...(typeof body.token === "string" ? { token: body.token } : {}),
            enabled: typeof body.enabled === "boolean" ? body.enabled : current.enabled,
          }, session.vaultKey));
          return;
        }
        if (method === "DELETE") { requireSession(sessions, sessionToken); notifications.deleteChannel(id); sendJson(response, 200, { deleted: true }); return; }
      }
      const channelTestMatch = pathname.match(/^\/api\/notifications\/channels\/([^/]+)\/test$/);
      if (method === "POST" && channelTestMatch) { const session = requireSession(sessions, sessionToken); await notifications.testChannel(decodedPathSegment(channelTestMatch[1] ?? ""), session.vaultKey); sendJson(response, 200, { sent: true }); return; }
      if (method === "GET" && pathname === "/api/notifications/rules") { requireSession(sessions, sessionToken); sendJson(response, 200, notifications.listRules(url.searchParams.get("channelId") ?? undefined)); return; }
      const ruleMatch = pathname.match(/^\/api\/notifications\/rules\/([^/]+)$/);
      if (method === "PATCH" && ruleMatch) { requireSession(sessions, sessionToken); const body = await readJson(request); sendJson(response, 200, notifications.updateRule(decodedPathSegment(ruleMatch[1] ?? ""), { ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}), ...(typeof body.cooldownSeconds === "number" ? { cooldownSeconds: body.cooldownSeconds } : {}), ...(body.quietStart === null || typeof body.quietStart === "string" ? { quietStart: body.quietStart } : {}), ...(body.quietEnd === null || typeof body.quietEnd === "string" ? { quietEnd: body.quietEnd } : {}), ...(typeof body.timeZone === "string" ? { timeZone: body.timeZone } : {}) })); return; }
      if (method === "GET" && pathname === "/api/notifications/history") {
        requireSession(sessions, sessionToken);
        sendJson(response, 200, notifications.listHistory({
          status: url.searchParams.get("status") ?? undefined,
          eventType: url.searchParams.get("eventType") ?? undefined,
          limit: url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : undefined,
        }));
        return;
      }

      if (method === "GET" && pathname === "/api/automation/jobs") { requireSession(sessions, sessionToken); sendJson(response, 200, scheduler.listJobs()); return; }
      const jobMatch = pathname.match(/^\/api\/automation\/jobs\/([^/]+)$/);
      if (method === "PATCH" && jobMatch) { requireSession(sessions, sessionToken); const body = await readJson(request); sendJson(response, 200, scheduler.updateJob(decodedPathSegment(jobMatch[1] ?? ""), { ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}), ...(typeof body.intervalSeconds === "number" ? { intervalSeconds: body.intervalSeconds } : {}), ...(body.config !== undefined ? { config: body.config } : {}) })); return; }
      const jobRunMatch = pathname.match(/^\/api\/automation\/jobs\/([^/]+)\/run$/);
      if (method === "POST" && jobRunMatch) { requireSession(sessions, sessionToken); sendJson(response, 200, await scheduler.runNow(decodedPathSegment(jobRunMatch[1] ?? ""))); return; }
      if (method === "GET" && pathname === "/api/automation/runs") {
        requireSession(sessions, sessionToken);
        const jobId = url.searchParams.get("jobId")?.trim() || undefined;
        sendJson(response, 200, scheduler.listRuns(Number(url.searchParams.get("limit")) || 100, jobId));
        return;
      }

      if (method === "GET" && pathname === "/api/traffic-thresholds") {
        requireSession(sessions, sessionToken);
        sendJson(response, 200, { thresholds: trafficThresholds.list() });
        return;
      }
      if (method === "PUT" && pathname === "/api/traffic-thresholds") {
        requireSession(sessions, sessionToken);
        const body = await readJson(request);
        const connectionId = stringField(body, "connectionId").trim();
        if (!connectionId) throw new CoreError("connection_required", 400, "流量阈值需要 connectionId。");
        connections.get(connectionId);
        const bytesPerDay = parseTrafficThresholdInput(body.bytesPerDay);
        trafficThresholds.set(connectionId, bytesPerDay);
        sendJson(response, 200, { thresholds: trafficThresholds.list() });
        return;
      }

      if (method === "GET" && pathname === "/api/node-quality/history") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Node Quality 历史需要 connectionId。");
        connections.get(connectionId);
        const node = url.searchParams.get("node")?.trim() ?? "";
        sendJson(response, 200, queryNodeLatencyHistory(database, connectionId, node, Number(url.searchParams.get("limit")) || 100));
        return;
      }

      if (method === "GET" && pathname === "/api/settings/retention") { requireSession(sessions, sessionToken); sendJson(response, 200, retention.getSettings()); return; }
      if (method === "PATCH" && pathname === "/api/settings/retention") {
        requireSession(sessions, sessionToken);
        const body = await readJson(request);
        const settings = retention.updateSettings(body);
        retention.runNow(now());
        sendJson(response, 200, settings);
        return;
      }
      if (method === "DELETE" && pathname === "/api/settings/retention") {
        requireSession(sessions, sessionToken);
        const settings = retention.resetSettings();
        retention.runNow(now());
        sendJson(response, 200, settings);
        return;
      }

      if (method === "GET" && pathname === "/api/automation/backups/settings") { requireSession(sessions, sessionToken); sendJson(response, 200, requireBackups(backups).getBackupSettings()); return; }
      if (method === "PUT" && pathname === "/api/automation/backups/settings") { requireSession(sessions, sessionToken); const body = await readJson(request); sendJson(response, 200, requireBackups(backups).updateBackupSettings(body.maxBackups)); return; }
      const backupDownloadMatch = pathname.match(/^\/api\/automation\/backups\/([^/]+)\/download$/);
      if (method === "GET" && backupDownloadMatch) {
        requireSession(sessions, sessionToken);
        const download = requireBackups(backups).openDownload(decodedPathSegment(backupDownloadMatch[1] ?? ""));
        response.statusCode = 200;
        response.setHeader("Content-Type", "application/octet-stream");
        response.setHeader("Content-Disposition", `attachment; filename="${download.id}"`);
        response.setHeader("Content-Length", download.sizeBytes.toString());
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Cache-Control", "no-store");
        // Binary payload: never routed through sendJson. Once headers are out,
        // a mid-stream failure can only be signalled by destroying the socket.
        void pipeline(download.stream, response).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : "unknown error";
          console.error(`[core] backup download ${download.id} failed: ${message}`);
          response.destroy();
        });
        return;
      }

      if (method === "GET" && pathname === "/api/backups") { requireSession(sessions, sessionToken); sendJson(response, 200, requireBackups(backups).list()); return; }
      if (method === "POST" && pathname === "/api/backups") { requireSession(sessions, sessionToken); sendJson(response, 201, await requireBackups(backups).create("manual")); return; }
      if (method === "POST" && pathname === "/api/backups/validate") {
        requireSession(sessions, sessionToken);
        const body = await readJson(request);
        const id = stringField(body, "id").trim();
        if (!id) throw new CoreError("backup_id_required", 400, "备份校验需要 id。");
        sendJson(response, 200, await requireBackups(backups).validate(id));
        return;
      }
      if (method === "POST" && pathname === "/api/backups/restore") {
        requireSession(sessions, sessionToken);
        const body = await readJson(request);
        if (restoreInProgress) throw new CoreError("restore_in_progress", 409, "数据库恢复已在进行中。");
        restoreInProgress = true;
        const id = stringField(body, "id").trim();
        const expectedSha256 = stringField(body, "expectedSha256").trim().toLowerCase();
        if (!id) { restoreInProgress = false; throw new CoreError("backup_id_required", 400, "数据库恢复需要备份 id。"); }
        let prepared;
        try { prepared = await requireBackups(backups).prepareRestore(id, expectedSha256); }
        catch (error) { restoreInProgress = false; throw error; }
        sendJson(response, 202, prepared.result);

        response.once("finish", () => {
          server.once("close", () => {
            void prepared.apply()
              .then(() => {
                console.log(`[core] SQLite restore applied from ${prepared.result.backup.id}; restart required`);
                options.onRestartRequested?.(true);
              })
              .catch((error) => {
                const message = error instanceof Error ? error.message : "unknown restore error";
                console.error(`[core] SQLite restore failed after shutdown: ${message}`);
                options.onRestartRequested?.(false);
              });
          });
          try {
            quiesceRuntime();
            server.close();
            server.closeIdleConnections();
            const forceCloseTimer = setTimeout(() => server.closeAllConnections(), 5_000);
            forceCloseTimer.unref();
            server.once("close", () => clearTimeout(forceCloseTimer));
          } catch (error) {
            restoreInProgress = false;
            prepared.cancel();
            const message = error instanceof Error ? error.message : "unknown close error";
            console.error(`[core] unable to stop server for SQLite restore: ${message}`);
            options.onRestartRequested?.(false);
          }
        });
        return;
      }

      if (method === "GET" && pathname === "/api/analytics/traffic") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Traffic Analytics 需要 connectionId。");
        connections.get(connectionId);
        const range = trafficRange(url.searchParams.get("range"));
        sendJson(response, 200, { connectionId, range, points: trafficAnalytics.query(connectionId, range) });
        return;
      }
      if (method === "GET" && pathname === "/api/analytics/policy-traffic") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Policy Traffic Analytics 需要 connectionId。");
        connections.get(connectionId);
        const range = trafficRange(url.searchParams.get("range"));
        sendJson(response, 200, { connectionId, range, policies: policyTrafficAnalytics.query(connectionId, range), capability: runtimeAnalytics.queryCapability(connectionId) });
        return;
      }
      if (method === "GET" && pathname === "/api/analytics/dns") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "DNS Analytics 需要 connectionId。");
        connections.get(connectionId);
        const range = healthRange(url.searchParams.get("range"));
        sendJson(response, 200, { connectionId, range, points: healthAnalytics.queryDns(connectionId, range) });
        return;
      }
      if (method === "GET" && pathname === "/api/analytics/policy-health") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Policy Health Analytics 需要 connectionId。");
        connections.get(connectionId);
        const range = healthRange(url.searchParams.get("range"));
        sendJson(response, 200, { connectionId, range, nodes: healthAnalytics.queryPolicy(connectionId, range) });
        return;
      }
      if (method === "GET" && pathname === "/api/analytics/policy-health/status") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Node Quality Collector 状态需要 connectionId。");
        connections.get(connectionId);
        sendJson(response, 200, { connectionId, ...healthAnalytics.queryPolicyStatus(connectionId) });
        return;
      }
      if (method === "GET" && pathname === "/api/analytics/errors") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Error Analytics 需要 connectionId。");
        connections.get(connectionId);
        const range = healthRange(url.searchParams.get("range"));
        sendJson(response, 200, { connectionId, range, ...errorAnalytics.query(connectionId, range) });
        return;
      }
      if (method === "GET" && pathname === "/api/analytics/runtime") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Runtime Analytics 需要 connectionId。");
        connections.get(connectionId);
        const range = healthRange(url.searchParams.get("range"));
        sendJson(response, 200, { connectionId, range, points: runtimeAnalytics.query(connectionId, range), capability: runtimeAnalytics.queryCapability(connectionId) });
        return;
      }

      if (method === "GET" && pathname === "/api/events-history") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "Events History 需要 connectionId。");
        connections.get(connectionId);
        sendJson(response, 200, {
          connectionId,
          ...eventsHistory.query(connectionId, {
            level: url.searchParams.get("level"),
            q: url.searchParams.get("q"),
            limit: url.searchParams.get("limit"),
            cursor: url.searchParams.get("cursor"),
          }),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/profile-history") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "配置历史需要 connectionId。");
        connections.get(connectionId);
        sendJson(response, 200, profileHistory.list(connectionId, Number(url.searchParams.get("limit")) || 100));
        return;
      }
      if (method === "POST" && pathname === "/api/profile-history/capture") {
        const session = requireSession(sessions, sessionToken);
        const body = await readJson(request);
        const connectionId = stringField(body, "connectionId").trim();
        if (!connectionId) throw new CoreError("connection_required", 400, "配置快照需要 connectionId。");
        const result = await surge.request(connections.getCredentials(connectionId, session.vaultKey), "GET", "/v1/profiles/current?sensitive=0", null, {}, 10_000);
        if (result.statusCode < 200 || result.statusCode >= 300) throw new CoreError("profile_snapshot_http_error", 502, `配置读取返回 HTTP ${result.statusCode}。`);
        sendJson(response, 201, profileHistory.capture(connectionId, result.body, "manual"));
        return;
      }
      if (method === "GET" && pathname === "/api/profile-history/diff") {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        const from = url.searchParams.get("from")?.trim() ?? "";
        const to = url.searchParams.get("to")?.trim() ?? "";
        if (!connectionId || !from || !to) throw new CoreError("profile_diff_required", 400, "配置 Diff 需要 connectionId、from 与 to。");
        connections.get(connectionId);
        sendJson(response, 200, profileHistory.diff(connectionId, from, to));
        return;
      }
      const profileHistoryMatch = pathname.match(/^\/api\/profile-history\/([^/]+)$/);
      if (method === "GET" && profileHistoryMatch) {
        requireSession(sessions, sessionToken);
        const connectionId = url.searchParams.get("connectionId")?.trim() ?? "";
        if (!connectionId) throw new CoreError("connection_required", 400, "读取配置快照需要 connectionId。");
        connections.get(connectionId);
        sendJson(response, 200, profileHistory.get(connectionId, decodedPathSegment(profileHistoryMatch[1] ?? "")));
        return;
      }

      const mcpMatch = pathname.match(/^\/api\/connections\/([^/]+)\/mcp\/(inspect|call)$/);
      if (method === "POST" && mcpMatch) {
        const session = requireSession(sessions, sessionToken);
        const credentials = connections.getCredentials(decodedPathSegment(mcpMatch[1] ?? ""), session.vaultKey);
        const mcp = new McpService(surge);
        const body = await readJson(request);
        const result = mcpMatch[2] === "inspect" ? await mcp.inspect(credentials) : await mcp.call(credentials, stringField(body, "name"), body.arguments);
        sendJson(response, 200, result); return;
      }

      const proxyMatch = pathname.match(/^\/api\/surge\/([^/]+)(\/v1(?:\/.*)?)$/);
      // /v1/* bodies are consumed as JSON by the web client, so the upstream
      // Content-Type is never forwarded blindly: a hijacked device must not be
      // able to serve text/html or SVG (active content) on the console origin.
      // Only two explicit binary endpoints receive fixed safe types (magic-byte
      // verified for raster icons; DER attachment for MITM CA).
      if (proxyMatch) {
        const session = requireSession(sessions, sessionToken);
        const id = decodedPathSegment(proxyMatch[1] ?? "");
        const surgeRoutePath = proxyMatch[2] ?? "/v1";
        const apiPath = `${surgeRoutePath}${url.search}`;
        const body = method === "GET" || method === "HEAD" ? null : await readBuffer(request, MAX_PROXY_BODY_BYTES);
        const result = await surge.request(connections.getCredentials(id, session.vaultKey), method, apiPath, body && body.length > 0 ? body : null, { accept: typeof request.headers.accept === "string" ? request.headers.accept : undefined, contentType: typeof request.headers["content-type"] === "string" ? request.headers["content-type"] : undefined });
        response.statusCode = result.statusCode;
        if (result.statusCode >= 200 && result.statusCode < 300 && surgeRoutePath === "/v1/mitm/ca") {
          response.setHeader("Content-Type", "application/x-x509-ca-cert");
          response.setHeader("Content-Disposition", 'attachment; filename="surge-mitm-ca.cer"');
        } else if (result.statusCode >= 200 && result.statusCode < 300 && surgeRoutePath === "/v1/resources/devices-icon") {
          response.setHeader("Content-Type", detectSafeRasterMime(result.body));
        } else {
          response.setHeader("Content-Type", "application/json; charset=utf-8");
        }
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.end(result.body);
        return;
      }

      sendJson(response, 404, { error: { code: "not_found", message: "API endpoint not found." } });
    } catch (error) {
      // Once headers are out (or the response already ended) the error can no
      // longer be reported as JSON; destroying the socket is the only safe
      // signal left, and sendJson itself would throw ERR_HTTP_HEADERS_SENT.
      if (response.headersSent || response.writableEnded) { response.destroy(); return; }
      if (error instanceof CoreError) { sendJson(response, error.statusCode, { error: { code: error.code, message: error.message.trim() } }); return; }
      const message = error instanceof Error ? error.message : "unknown error"; console.error(`[core] ${method} ${pathname} failed: ${message}`); sendJson(response, 500, { error: { code: "internal_error", message: "Core 服务发生内部错误。" } });
    }
  };

  const server = createServer((request, response) => {
    // Last-resort guard: nothing may escape the request handler as an
    // unhandled rejection (Node 22 crashes Core on those). Any escape is
    // logged and the socket destroyed.
    handleRequest(request, response).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "unknown error";
      console.error(`[core] ${request.method} ${request.url} handler escaped: ${message}`);
      if (response.headersSent || response.writableEnded) { response.destroy(); return; }
      try { sendJson(response, 500, { error: { code: "internal_error", message: "Core 服务发生内部错误。" } }); }
      catch { response.destroy(); }
    });
  });

  server.on("close", closeRuntime);
  return { server, address(): AddressInfo | null { const address = server.address(); return address && typeof address !== "string" ? address : null; } };
}

/** Only allow safe raster image MIME types verified by magic bytes; never forward HTML or SVG. */
function detectSafeRasterMime(body: Buffer): string {
  if (body.length >= 8 && body[0] === 0x89 && body[1] === 0x50 && body[2] === 0x4e && body[3] === 0x47 && body[4] === 0x0d && body[5] === 0x0a && body[6] === 0x1a && body[7] === 0x0a) {
    return "image/png";
  }
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) {
    return "image/jpeg";
  }
  if (body.length >= 12 && body.subarray(0, 4).toString("ascii") === "RIFF" && body.subarray(8, 12).toString("ascii") === "WEBP") {
    return "image/webp";
  }
  return "application/octet-stream";
}
