import { CoreError } from "./errors.js";

export const DEFAULT_DNS_HEALTH_DOMAIN = "www.apple.com";
export const DNS_HIGH_LATENCY_MS = 500;

export interface DnsHealthConfig {
  domains: string[];
  thresholdMs: number;
}

export const DEFAULT_DNS_HEALTH_CONFIG: DnsHealthConfig = {
  domains: [DEFAULT_DNS_HEALTH_DOMAIN],
  thresholdMs: DNS_HIGH_LATENCY_MS,
};

const MAX_DNS_HEALTH_DOMAINS = 5;
const MIN_DNS_HEALTH_THRESHOLD_MS = 50;
const MAX_DNS_HEALTH_THRESHOLD_MS = 5000;

const DELAY_KEYS = ["delay", "latency", "timeCost", "time_cost", "duration", "ms"] as const;
const NESTED_KEYS = ["result", "data", "dns", "measurement"] as const;

/**
 * Normalize the response of POST /v1/test/dns_delay to milliseconds.
 * Surge builds have returned both seconds-like fractional values and explicit
 * millisecond values/strings, so keep parsing tolerant while only accepting
 * delay-related fields (never arbitrary numeric properties such as status/code).
 */
export function parseDnsDelayMs(body: Buffer | string): number {
  const text = Buffer.isBuffer(body) ? body.toString("utf8") : body;
  let payload: unknown = text.trim();
  if (!payload) throw parseError();

  try {
    payload = JSON.parse(String(payload)) as unknown;
  } catch {
    // Some builds/proxies may surface a plain scalar string. Parse it below.
  }

  const delay = findDelay(payload);
  if (delay === null) throw parseError();
  return delay;
}

/** Strict operator-input validation for the dns-health job config (PATCH). */
export function validateDnsHealthConfig(input: unknown): DnsHealthConfig {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw configError("DNS 健康检查配置必须是对象。");
  }
  const record = input as Record<string, unknown>;
  if (!Array.isArray(record.domains) || record.domains.length < 1 || record.domains.length > MAX_DNS_HEALTH_DOMAINS) {
    throw configError(`domains 需要 1–${MAX_DNS_HEALTH_DOMAINS} 个域名。`);
  }
  const domains: string[] = [];
  for (const value of record.domains) {
    if (typeof value !== "string" || !isSafeDomain(value)) {
      throw configError("domains 包含无效主机名（不允许协议、路径或空白字符）。");
    }
    domains.push(value);
  }
  const thresholdMs = record.thresholdMs;
  if (
    typeof thresholdMs !== "number" ||
    !Number.isInteger(thresholdMs) ||
    thresholdMs < MIN_DNS_HEALTH_THRESHOLD_MS ||
    thresholdMs > MAX_DNS_HEALTH_THRESHOLD_MS
  ) {
    throw configError(`thresholdMs 必须是 ${MIN_DNS_HEALTH_THRESHOLD_MS}–${MAX_DNS_HEALTH_THRESHOLD_MS} 之间的整数。`);
  }
  return { domains, thresholdMs };
}

/**
 * Defensive reader for the persisted dns-health job config: anything absent,
 * corrupt or out of bounds falls back to the built-in defaults so a bad
 * hand-edited row can never break the collector.
 */
export function dnsHealthConfigFromJob(configJson: string): DnsHealthConfig {
  try {
    const parsed = JSON.parse(configJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ...DEFAULT_DNS_HEALTH_CONFIG };
    const record = parsed as Record<string, unknown>;
    if (!Array.isArray(record.domains)) return { ...DEFAULT_DNS_HEALTH_CONFIG };
    const domains: string[] = [];
    for (const value of record.domains) {
      if (typeof value !== "string" || !isSafeDomain(value)) return { ...DEFAULT_DNS_HEALTH_CONFIG };
      domains.push(value);
    }
    if (domains.length < 1 || domains.length > MAX_DNS_HEALTH_DOMAINS) return { ...DEFAULT_DNS_HEALTH_CONFIG };
    const thresholdMs =
      typeof record.thresholdMs === "number" &&
      Number.isInteger(record.thresholdMs) &&
      record.thresholdMs >= MIN_DNS_HEALTH_THRESHOLD_MS &&
      record.thresholdMs <= MAX_DNS_HEALTH_THRESHOLD_MS
        ? record.thresholdMs
        : DEFAULT_DNS_HEALTH_CONFIG.thresholdMs;
    return { domains, thresholdMs };
  } catch {
    return { ...DEFAULT_DNS_HEALTH_CONFIG };
  }
}

function configError(message: string): CoreError {
  return new CoreError("invalid_job_config", 400, message);
}

function findDelay(value: unknown): number | null {
  const direct = scalarToMs(value);
  if (direct !== null) return direct;

  if (Array.isArray(value)) {
    for (const item of value) {
      const candidate = findDelay(item);
      if (candidate !== null) return candidate;
    }
    return null;
  }

  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;

  for (const key of DELAY_KEYS) {
    if (!(key in record)) continue;
    const candidate = scalarToMs(record[key]);
    if (candidate !== null) return candidate;
  }

  for (const key of NESTED_KEYS) {
    if (!(key in record)) continue;
    const candidate = findDelay(record[key]);
    if (candidate !== null) return candidate;
  }

  return null;
}

function scalarToMs(value: unknown): number | null {
  if (typeof value === "number") return normalizeNumericDelay(value);
  if (typeof value !== "string") return null;

  const text = value.trim().toLowerCase();
  if (!text) return null;

  const msMatch = text.match(/^(-?\d+(?:\.\d+)?)\s*ms(?:ec(?:ond)?s?)?$/i);
  if (msMatch) return normalizeExplicitMs(Number(msMatch[1]));

  const secondsMatch = text.match(/^(-?\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?$/i);
  if (secondsMatch) {
    const seconds = Number(secondsMatch[1]);
    return Number.isFinite(seconds) && seconds >= 0 ? roundMs(seconds * 1000) : null;
  }

  const numeric = Number(text);
  return normalizeNumericDelay(numeric);
}

function normalizeNumericDelay(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  // The existing Surge DNS UI already observes fractional (<1) values as
  // seconds. Preserve that compatibility, while integral/larger values are ms.
  return roundMs(value > 0 && value < 1 ? value * 1000 : value);
}

function normalizeExplicitMs(value: number): number | null {
  return Number.isFinite(value) && value >= 0 ? roundMs(value) : null;
}

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

function isSafeDomain(value: string): boolean {
  return value.length > 0 && value.length <= 253 && !/[\s/:\\]/.test(value) && /^[A-Za-z0-9._-]+$/.test(value);
}

function parseError(): CoreError {
  return new CoreError("dns_delay_parse_error", 502, "DNS Delay API 返回了无法识别的延迟结果。");
}
