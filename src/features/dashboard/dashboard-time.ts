import { formatMsTimestamp } from "@/lib/format";
import { normalizeEpoch } from "@/api/normalize";

/**
 * Dashboard recent-request time (Phase 16 P1, real-device review).
 * Surge returns startDate in Unix SECONDS on tvOS; feeding it straight into
 * new Date() treats seconds as milliseconds and lands in 1970 ("00:41:19").
 * normalizeEpoch handles seconds/ms; invalid/absent timestamps render "—".
 */
export function formatRecentRequestTime(raw: number): string {
  const ms = normalizeEpoch(raw);
  if (ms === undefined) return "—";
  return formatMsTimestamp(ms);
}
