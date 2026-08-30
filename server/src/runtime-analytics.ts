import type { AppDatabase } from "./database.js";
import type { HealthRange } from "./health-analytics.js";

const HOUR_MS = 60 * 60 * 1000;
const RANGE_MS: Record<HealthRange, number> = { "24h": 24 * HOUR_MS, "7d": 7 * 24 * HOUR_MS };

interface SampleRow {
  value_json: string;
  sampled_at: string;
}

export interface RuntimeTrendPoint {
  sampledAt: string;
  source: "metrics" | "traffic";
  uptimeSeconds: number | null;
  memoryBytes: number | null;
  activeRequests: number | null;
  dnsCacheEntries: number | null;
  activeBans: number | null;
}

/**
 * Persisted /v1/metrics capability record (kind = "runtime-capability").
 * "unknown" is the pre-probe default; "unsupported" means the platform
 * returned HTTP 404/405/501 (a platform gap, NOT a Core/device fault);
 * "unparseable" means the endpoint exists but Surge drifted from the
 * Prometheus text contract. The UI renders "不支持 / N/A" from this instead
 * of implying the collector has not run yet, and Diagnostics shows the last
 * probe time, HTTP status and next capability retry time.
 */
export interface RuntimeCapabilityState {
  endpoint: "/v1/metrics";
  status: "supported" | "unsupported" | "unparseable" | "unknown";
  httpStatus: number | null;
  probedAt: string | null;
  retryAt: string | null;
}

export const UNKNOWN_RUNTIME_CAPABILITY: RuntimeCapabilityState = {
  endpoint: "/v1/metrics",
  status: "unknown",
  httpStatus: null,
  probedAt: null,
  retryAt: null,
};

export class RuntimeAnalyticsService {
  constructor(
    private readonly database: AppDatabase,
    private readonly now: () => number = () => Date.now(),
  ) {}

  query(connectionId: string, range: HealthRange): RuntimeTrendPoint[] {
    const since = new Date(this.now() - RANGE_MS[range]).toISOString();
    const rows = this.database.queryAll<SampleRow>(`
      SELECT value_json, sampled_at
      FROM collector_samples
      WHERE connection_id = ? AND kind = 'runtime-metrics' AND sampled_at >= ?
      ORDER BY sampled_at ASC
      LIMIT 2500
    `, connectionId, since);

    return rows.flatMap((row) => {
      const parsed = parseSample(row.value_json, row.sampled_at);
      return parsed ? [parsed] : [];
    });
  }

  /** Latest persisted /v1/metrics capability probe (falls back to "unknown"). */
  queryCapability(connectionId: string): RuntimeCapabilityState {
    const row = this.database.queryOne<SampleRow>(`
      SELECT value_json, sampled_at
      FROM collector_samples
      WHERE connection_id = ? AND kind = 'runtime-capability'
      ORDER BY sampled_at DESC
      LIMIT 1
    `, connectionId);
    if (!row) return { ...UNKNOWN_RUNTIME_CAPABILITY };
    try {
      const raw = JSON.parse(row.value_json) as unknown;
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...UNKNOWN_RUNTIME_CAPABILITY };
      const entry = raw as Record<string, unknown>;
      const status = entry.status === "supported" || entry.status === "unsupported" || entry.status === "unparseable"
        ? entry.status
        : "unknown";
      return {
        endpoint: "/v1/metrics",
        status,
        httpStatus: typeof entry.httpStatus === "number" && Number.isFinite(entry.httpStatus) ? entry.httpStatus : null,
        probedAt: typeof entry.probedAt === "string" ? entry.probedAt : null,
        retryAt: typeof entry.retryAt === "string" ? entry.retryAt : null,
      };
    } catch {
      return { ...UNKNOWN_RUNTIME_CAPABILITY };
    }
  }
}

function parseSample(valueJson: string, sampledAt: string): RuntimeTrendPoint | null {
  try {
    const raw = JSON.parse(valueJson) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const row = raw as Record<string, unknown>;
    const source = row.source === "metrics" ? "metrics" : "traffic";
    const point: RuntimeTrendPoint = {
      sampledAt,
      source,
      uptimeSeconds: finiteNonNegative(row.uptimeSeconds),
      memoryBytes: finiteNonNegative(row.memoryBytes),
      activeRequests: finiteNonNegative(row.activeRequests),
      dnsCacheEntries: finiteNonNegative(row.dnsCacheEntries),
      activeBans: finiteNonNegative(row.activeBans),
    };
    return point.uptimeSeconds === null && point.memoryBytes === null ? null : point;
  } catch {
    return null;
  }
}

function finiteNonNegative(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return value;
}
