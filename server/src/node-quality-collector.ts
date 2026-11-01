import type { AppDatabase } from "./database.js";
import type { ConnectionCredentials } from "./connection-service.js";
import { CoreError } from "./errors.js";
import type { SurgeTransport } from "./surge-transport.js";

/**
 * Node Quality Collector (Phase 16 correctness fix).
 *
 * The old scheduler path only read GET /v1/policy_groups/test_results, which is
 * either unsupported or silently empty on many Surge builds — the Node Quality
 * history then showed "暂无历史节点质量" forever. This collector mirrors the
 * unified web benchmark pipeline (see src/domain/benchmark/benchmark-service.ts):
 *
 *   1. GET  /v1/policy_groups                       — every testable policy group
 *   2. POST /v1/policy_groups/test × N (sequential) — never flood the device
 *   3. GET  /v1/policies/benchmark_results  (once)  — after ALL tests finished
 *   4. lineHash-aligned merge of lastTestScoreInMS per policy
 *   5. Dedupe the same real node across groups; merge group memberships
 *
 * Output is the versioned collector contract stored into collector_samples
 * (kind = "node-quality", value_json = NodeQualitySnapshotV1). The raw Surge
 * response is never treated as the long-term analytics contract.
 *
 * Degradation: when /v1/policies/benchmark_results is unsupported (pre
 * 4.2.4 builds), policies the POST explicitly declared available stay
 * reachable with latencyMs = null; the run still succeeds but reports
 * degraded so diagnostics / job messages can tell the user why latency is
 * missing. Empty results are never silently recorded as success.
 */

export interface NodeQualitySample {
  key: string;
  name: string;
  groups: string[];
  reachable: boolean;
  latencyMs: number | null;
}

/** Versioned collector contract — see AGENTS.md phase 15 analytics reuse rules. */
export interface NodeQualitySnapshotV1 {
  version: 1;
  measuredAt: string;
  degraded: boolean;
  nodes: NodeQualitySample[];
}

export interface NodeQualityCollectorResult {
  snapshot: NodeQualitySnapshotV1;
  groupCount: number;
  policyCount: number;
  degraded: boolean;
  reachableCount: number;
  latencySampleCount: number;
}

export type NodeQualityTransport = Pick<SurgeTransport, "request">;

interface PolicyMeta {
  name: string;
  typeDescription: string;
  isGroup: boolean;
  lineHash: string | null;
}

interface ParsedGroup {
  name: string;
  policies: PolicyMeta[];
}

interface GroupTestEntry {
  ok: boolean;
  latencyMs: number | null;
}

interface BenchmarkEntry {
  scoreMs: number | null;
  hasError: boolean;
  /** lastTestDate normalized to epoch ms (null when absent/unknown). */
  lastTestDateMs: number | null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? null;
  const left = sorted[middle - 1];
  const right = sorted[middle];
  return left === undefined || right === undefined ? null : (left + right) / 2;
}

function normalizeName(value: string): string {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

function parseJsonObject(body: Buffer | string, errorCode: string): Record<string, unknown> {
  let payload: unknown;
  try {
    payload = JSON.parse(typeof body === "string" ? body : body.toString("utf8")) as unknown;
  } catch {
    throw new CoreError(errorCode, 502, "Surge 响应不是有效 JSON。");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new CoreError(errorCode, 502, "Surge 响应结构无法识别。");
  }
  return payload as Record<string, unknown>;
}

/** Parse GET /v1/policy_groups → { [groupName]: Policy[] }. */
export function parsePolicyGroupsPayload(body: Buffer | string): ParsedGroup[] {
  const payload = parseJsonObject(body, "node_quality_groups_parse_error");
  const groups: ParsedGroup[] = [];
  for (const [name, rawPolicies] of Object.entries(payload)) {
    if (!name.trim() || !Array.isArray(rawPolicies)) continue;
    const policies: PolicyMeta[] = [];
    for (const raw of rawPolicies) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const policy = raw as Record<string, unknown>;
      const policyName = typeof policy.name === "string" ? policy.name.trim() : "";
      if (!policyName) continue;
      policies.push({
        name: policyName,
        typeDescription: typeof policy.typeDescription === "string" ? policy.typeDescription : "",
        isGroup: policy.isGroup === true,
        lineHash: typeof policy.lineHash === "string" && policy.lineHash.trim() ? policy.lineHash.trim() : null,
      });
    }
    groups.push({ name: name.trim(), policies });
  }
  return groups;
}

function latencyMsOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return Math.round(value);
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return Math.round(parsed);
  }
  return null;
}

/**
 * Parse POST /v1/policy_groups/test response. Documented contract is
 * { "available": [...], "time": ... } with no latency; some builds also
 * return per-policy receive/latency metrics (possibly wrapped in
 * results[0].data) — mirror the web normalizer's tolerance.
 */
export function parseGroupTestPayload(body: Buffer | string): Record<string, GroupTestEntry> {
  let payload: unknown;
  try {
    payload = JSON.parse(typeof body === "string" ? body : body.toString("utf8")) as unknown;
  } catch {
    throw new CoreError("node_quality_test_parse_error", 502, "Surge 测速响应不是有效 JSON。");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new CoreError("node_quality_test_parse_error", 502, "Surge 测速响应结构无法识别。");
  }
  const root = payload as Record<string, unknown>;
  const declaredAvailable = Array.isArray(root.available)
    ? root.available.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : [];
  const results: Record<string, GroupTestEntry> = {};
  for (const name of declaredAvailable) results[name] = { ok: true, latencyMs: null };

  const wrapped = Array.isArray(root.results) && root.results[0] &&
    typeof root.results[0] === "object" && !Array.isArray(root.results[0])
    ? ((root.results[0] as Record<string, unknown>).data)
    : undefined;
  const metrics = wrapped && typeof wrapped === "object" && !Array.isArray(wrapped)
    ? (wrapped as Record<string, unknown>)
    : root;

  for (const [name, value] of Object.entries(metrics)) {
    if (["winner", "time", "results", "available"].includes(name)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const metric = value as Record<string, unknown>;
    const latencyMs = latencyMsOf(metric.receive ?? metric.latency);
    const normalizedOk = typeof metric.ok === "boolean" ? metric.ok : undefined;
    results[name] = {
      ok: normalizedOk ?? latencyMs !== null,
      latencyMs: latencyMs ?? null,
    };
  }
  return results;
}

/**
 * Parse GET /v1/policies/benchmark_results → lineHash → {lastTestScoreInMS}.
 * Returns null when the body is not the expected object shape, so callers can
 * treat unparseable/unsupported responses as degradation.
 */
export function parseBenchmarkResultsPayload(body: Buffer | string): Record<string, BenchmarkEntry> | null {
  let payload: unknown;
  try {
    payload = JSON.parse(typeof body === "string" ? body : body.toString("utf8")) as unknown;
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const out: Record<string, BenchmarkEntry> = {};
  for (const [lineHash, raw] of Object.entries(payload as Record<string, unknown>)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const score = entry.lastTestScoreInMS;
    const scoreMs = typeof score === "number" && Number.isFinite(score) ? score : null;
    const errorText = entry.lastTestErrorMessage;
    out[lineHash] = {
      scoreMs,
      hasError: typeof errorText === "string" && errorText.trim().length > 0,
      lastTestDateMs: benchmarkTestDateMs(entry.lastTestDate),
    };
  }
  return out;
}

/**
 * Normalize a Surge benchmark lastTestDate (epoch seconds OR epoch ms) to
 * epoch ms. Shared semantics with the web merge — both sides must agree on
 * when a score belongs to the current test window.
 */
export function benchmarkTestDateMs(value: unknown): number | null {
  let parsed: number | null = null;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) parsed = value;
  else if (typeof value === "string" && value.trim()) {
    const candidate = Number(value);
    if (Number.isFinite(candidate) && candidate > 0) parsed = candidate;
  }
  if (parsed === null) return null;
  return parsed < 1_000_000_000_000 ? parsed * 1000 : parsed;
}

/**
 * Benchmark "本轮归属" proof (Phase 16 P1, review round).
 * A relative 15-minute window cannot prove ownership: a manual test 5 minutes
 * BEFORE this round leaves a fresh-looking score that this round's POST did
 * not produce. Instead the score must be anchored to the moment THIS round
 * started its active POSTs: lastTestDate must be >= roundStartedAt (with a
 * small clock tolerance) and not beyond now + tolerance (device clock skew).
 * benchmark_results is a LAST-result store — without this anchor a historical
 * score would keep overriding nodes this round did not reach.
 */
export const BENCHMARK_CLOCK_TOLERANCE_MS = 2 * 60_000;

function benchmarkOwnedByRound(
  benchmark: BenchmarkEntry | undefined,
  roundStartedAtMs: number,
  nowMs: number,
): boolean {
  const dateMs = benchmark?.lastTestDateMs;
  if (dateMs === null || dateMs === undefined) return false;
  if (!Number.isFinite(dateMs)) return false;
  return dateMs >= roundStartedAtMs - BENCHMARK_CLOCK_TOLERANCE_MS
    && dateMs <= nowMs + BENCHMARK_CLOCK_TOLERANCE_MS;
}

/** Stable identity of a real node across policy groups — mirrors the web dedupe. */
function nodeKey(policy: PolicyMeta): string {
  if (policy.lineHash) return `line:${policy.lineHash}`;
  return `fallback:${normalizeName(policy.name)}:${normalizeName(policy.typeDescription)}`;
}

/**
 * Per-policy merge — semantic twin of mergePolicyBenchmark on the web.
 * Phase 16 P1 (+ review round): a historical benchmark_results score must
 * never fake the CURRENT round's reachability:
 *   1. POST per-policy latency wins when the POST carried receive/latency.
 *   2. POST explicitly declared the node reachable THIS round → adopt the
 *      benchmark score only when the benchmark entry is error-free; with an
 *      error message (a failed older test) the node stays reachable but
 *      reports latency N/A.
 *   3. POST did NOT declare the node reachable → the benchmark score may only
 *      imply reachability when lastTestDate is PROVABLY OWNED BY THIS ROUND
 *      (>= roundStartedAt with clock tolerance, <= now + tolerance) AND the
 *      entry is error-free. A manual test minutes before this collection must
 *      not count as this round's evidence.
 *   4. POST-declared reachable without any score → reachable, latency N/A.
 *   5. Otherwise → unreachable.
 */
export function mergePolicyQuality(
  policy: PolicyMeta,
  postEntry: GroupTestEntry | undefined,
  benchmarks: Record<string, BenchmarkEntry> | null,
  roundStartedAtMs: number,
  nowMs = roundStartedAtMs,
): { reachable: boolean; latencyMs: number | null } {
  const declaredReachable = postEntry?.ok === true;
  const postLatency = postEntry?.latencyMs ?? null;
  if (postLatency !== null) return { reachable: true, latencyMs: postLatency };

  const benchmark = policy.lineHash ? benchmarks?.[policy.lineHash] : undefined;
  const score = benchmark?.scoreMs;
  const scorePositive = typeof score === "number" && Number.isFinite(score) && score > 0;
  const hasError = benchmark?.hasError === true;

  if (declaredReachable) {
    if (scorePositive && !hasError) return { reachable: true, latencyMs: Math.round(score) };
    return { reachable: true, latencyMs: null };
  }

  if (scorePositive && !hasError && benchmarkOwnedByRound(benchmark, roundStartedAtMs, nowMs)) {
    return { reachable: true, latencyMs: Math.round(score) };
  }
  return { reachable: false, latencyMs: null };
}

/**
 * Run the full active Node Quality benchmark pass for one Surge device.
 * Sequential POSTs (never parallel — Surge must not be flooded), one
 * benchmark_results read afterwards, lineHash-aligned merge, node dedupe.
 */
export async function collectNodeQuality(
  transport: NodeQualityTransport,
  credentials: ConnectionCredentials,
): Promise<NodeQualityCollectorResult> {
  // 1) GET /v1/policy_groups — real metadata (lineHash / typeDescription).
  const groupsResult = await transport.request(credentials, "GET", "/v1/policy_groups", null, {}, 10_000);
  if (groupsResult.statusCode < 200 || groupsResult.statusCode >= 300) {
    throw new CoreError("node_quality_http_error", 502, `策略组 API 返回 HTTP ${groupsResult.statusCode}。`);
  }
  const groups = parsePolicyGroupsPayload(groupsResult.body);
  const groupCount = groups.length;
  const policyCount = groups.reduce((count, group) => count + group.policies.filter((p) => !p.isGroup).length, 0);

  // 2) POST /v1/policy_groups/test — sequential, one by one.
  //     Anchor the round BEFORE the first POST: a benchmark score belongs to
  //     this round only when its lastTestDate is >= this instant (with a small
  //     clock tolerance). Manual tests run minutes before collection must not
  //     be mistaken for this round's evidence.
  const roundStartedAt = Date.now();
  const postByGroup = new Map<string, Record<string, GroupTestEntry>>();
  for (const group of groups) {
    const requestBody = Buffer.from(JSON.stringify({ group_name: group.name }));
    const result = await transport.request(
      credentials,
      "POST",
      "/v1/policy_groups/test",
      requestBody,
      { contentType: "application/json" },
      15_000,
    );
    if (result.statusCode < 200 || result.statusCode >= 300) {
      throw new CoreError("node_quality_test_http_error", 502, `策略组 ${group.name} 测速 API 返回 HTTP ${result.statusCode}。`);
    }
    postByGroup.set(group.name, parseGroupTestPayload(result.body));
  }

  // 3) ONE GET /v1/policies/benchmark_results after all tests finished.
  let benchmarks: Record<string, BenchmarkEntry> | null = null;
  let degraded = false;
  try {
    const result = await transport.request(credentials, "GET", "/v1/policies/benchmark_results", null, {}, 10_000);
    if (result.statusCode < 200 || result.statusCode >= 300) {
      degraded = true; // unsupported on older builds — availability data still stands
    } else {
      benchmarks = parseBenchmarkResultsPayload(result.body);
      if (benchmarks === null) degraded = true;
    }
  } catch {
    degraded = true;
  }

  // 4+5) lineHash merge, then dedupe the same real node across groups.
  const buckets = new Map<string, { name: string; groups: string[]; reachable: boolean; latencies: number[] }>();
  for (const group of groups) {
    const post = postByGroup.get(group.name) ?? {};
    for (const policy of group.policies) {
      if (policy.isGroup) continue; // nested policy groups are not real transport nodes
      const quality = mergePolicyQuality(policy, post[policy.name], benchmarks, roundStartedAt);
      const key = nodeKey(policy);
      const bucket = buckets.get(key) ?? { name: policy.name, groups: [], reachable: false, latencies: [] };
      bucket.groups.push(group.name);
      if (quality.reachable) bucket.reachable = true;
      if (quality.latencyMs !== null) bucket.latencies.push(quality.latencyMs);
      buckets.set(key, bucket);
    }
  }

  const nodes: NodeQualitySample[] = [...buckets.entries()].map(([key, bucket]) => ({
    key,
    name: bucket.name,
    groups: [...new Set(bucket.groups)].sort((a, b) => a.localeCompare(b)),
    reachable: bucket.reachable,
    latencyMs: median(bucket.latencies),
  }));

  const parsedNodeCount = nodes.length;
  if (parsedNodeCount === 0) {
    // HTTP 200 with zero usable nodes is a data failure, never a success.
    throw new CoreError(
      "node_quality_empty_result",
      502,
      `Node Quality 采样未产生任何节点：groupCount=${groupCount}, policyCount=${policyCount}, parsedNodeCount=${parsedNodeCount}。`,
    );
  }

  const snapshot: NodeQualitySnapshotV1 = {
    version: 1,
    measuredAt: new Date().toISOString(),
    degraded,
    nodes,
  };
  return {
    snapshot,
    groupCount,
    policyCount,
    degraded,
    reachableCount: nodes.filter((node) => node.reachable).length,
    latencySampleCount: nodes.filter((node) => node.latencyMs !== null).length,
  };
}

/** Parse a stored version=1 NodeQualitySnapshot; null when not in that shape. */
export function parseNodeQualitySnapshot(
  valueJson: string,
): { nodes: NodeQualitySample[]; degraded: boolean; measuredAt: string | null } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(valueJson) as unknown;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const root = parsed as Record<string, unknown>;
  if (root.version !== 1 || !Array.isArray(root.nodes)) return null;
  const nodes: NodeQualitySample[] = [];
  for (const raw of root.nodes) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const entry = raw as Record<string, unknown>;
    const key = typeof entry.key === "string" && entry.key ? entry.key : null;
    const name = typeof entry.name === "string" && entry.name ? entry.name : null;
    if (!key || !name) continue;
    nodes.push({
      key,
      name,
      groups: Array.isArray(entry.groups) ? entry.groups.filter((group): group is string => typeof group === "string") : [],
      reachable: entry.reachable === true,
      latencyMs: typeof entry.latencyMs === "number" && Number.isFinite(entry.latencyMs) && entry.latencyMs >= 0 ? entry.latencyMs : null,
    });
  }
  return {
    nodes,
    degraded: root.degraded === true,
    measuredAt: typeof root.measuredAt === "string" ? root.measuredAt : null,
  };
}

export interface NodeLatencyPoint {
  sampledAt: string;
  latencyMs: number | null;
}

export interface NodeLatencyHistory {
  connectionId: string;
  node: string;
  points: NodeLatencyPoint[];
}

/**
 * Latency series for one node, extracted from kind='node-quality' samples.
 * The node may be addressed by its stable key or display name; an unknown or
 * absent node yields empty points (200), not an error. The most recent N
 * samples are returned oldest → newest.
 */
export function queryNodeLatencyHistory(database: AppDatabase, connectionId: string, node: string, limit: number): NodeLatencyHistory {
  const safeLimit = Math.max(10, Math.min(500, Math.floor(limit) || 100));
  const rows = database.queryAll<{ value_json: string; sampled_at: string }>(`
    SELECT value_json, sampled_at FROM collector_samples
    WHERE connection_id = ? AND kind = 'node-quality'
    ORDER BY sampled_at DESC, id DESC LIMIT ?
  `, connectionId, safeLimit);
  const points: NodeLatencyPoint[] = [];
  for (const row of rows) {
    const snapshot = parseNodeQualitySnapshot(row.value_json);
    if (!snapshot) continue;
    const entry = snapshot.nodes.find((candidate) => candidate.key === node || candidate.name === node);
    if (entry) points.push({ sampledAt: row.sampled_at, latencyMs: entry.latencyMs });
  }
  points.reverse();
  return { connectionId, node, points };
}