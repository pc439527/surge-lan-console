import type { AppDatabase } from "./database.js";
import type { ConsoleEvent, EventBus } from "./event-bus.js";
import { CoreError } from "./errors.js";
import { formatBytes } from "./bytes.js";

const SETTINGS_KEY = "traffic-threshold.settings.v1";
const ONE_DAY_MS = 86_400_000;
/** 1 PB cap: anything larger can never be a legitimate daily threshold. */
export const MAX_BYTES_PER_DAY = 1_125_899_906_842_624;

export interface TrafficThreshold {
  connectionId: string;
  bytesPerDay: number;
}

export function parseTrafficThresholdInput(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > MAX_BYTES_PER_DAY) {
    throw new CoreError("invalid_traffic_threshold", 400, "bytesPerDay 必须为正整数且不超过 1 PB。");
  }
  return value;
}

/**
 * Per-connection daily traffic thresholds stored as one app_meta JSON blob.
 * Evaluation runs inside the metrics job after a successful ingest: both the
 * over-threshold alert and the below-threshold recovery are published every
 * tick with the same fingerprint, and the notification state machine collapses
 * them into exactly one alert plus one recovery per crossing.
 */
export class TrafficThresholdService {
  constructor(
    private readonly database: AppDatabase,
    private readonly events: EventBus,
    private readonly now: () => number = () => Date.now(),
  ) {}

  list(): TrafficThreshold[] {
    return Object.entries(this.readSettings())
      .map(([connectionId, bytesPerDay]) => ({ connectionId, bytesPerDay }))
      .sort((a, b) => a.connectionId.localeCompare(b.connectionId));
  }

  set(connectionId: string, bytesPerDay: number | null): void {
    const settings = this.readSettings();
    if (bytesPerDay === null) delete settings[connectionId];
    else settings[connectionId] = bytesPerDay;
    if (Object.keys(settings).length === 0) {
      this.database.deleteMeta(SETTINGS_KEY);
      return;
    }
    this.database.setMeta(SETTINGS_KEY, JSON.stringify(settings));
  }

  evaluate(connectionId: string, connectionName: string): void {
    const threshold = this.readSettings()[connectionId];
    if (threshold === undefined) return;
    const total = this.last24hTotalBytes(connectionId);
    const event: ConsoleEvent = total >= threshold
      ? {
          type: "traffic-threshold",
          fingerprint: `traffic-threshold:${connectionId}`,
          title: "日流量超过阈值",
          body: `${connectionName} 过去 24 小时流量 ${formatBytes(total)}，已达阈值 ${formatBytes(threshold)}。`,
          severity: "warning",
          connectionId,
        }
      : {
          type: "traffic-threshold",
          fingerprint: `traffic-threshold:${connectionId}`,
          title: "日流量恢复至阈值以下",
          body: `${connectionName} 过去 24 小时流量 ${formatBytes(total)}，已低于阈值 ${formatBytes(threshold)}。`,
          severity: "info",
          recovery: true,
          connectionId,
        };
    this.events.publish(event);
  }

  /** Last-24h up+down total from the hourly rollup deltas (AGENTS.md: reuse collector_samples chain). */
  private last24hTotalBytes(connectionId: string): number {
    const since = new Date(this.now() - ONE_DAY_MS).toISOString();
    const row = this.database.queryOne<{ total: number | null }>(`
      SELECT COALESCE(SUM(upload_bytes_delta + download_bytes_delta), 0) AS total
      FROM traffic_rollups
      WHERE connection_id = ? AND bucket_seconds = 3600 AND bucket_start >= ?
    `, connectionId, since);
    return row?.total ?? 0;
  }

  private readSettings(): Record<string, number> {
    const raw = this.database.getMeta(SETTINGS_KEY);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const settings: Record<string, number> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "number" && Number.isInteger(value) && value > 0) settings[key] = value;
      }
      return settings;
    } catch {
      return {};
    }
  }
}
