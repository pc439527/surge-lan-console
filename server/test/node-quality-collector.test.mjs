import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { SecretVault } from "../dist/secret-vault.js";
import { ConnectionService } from "../dist/connection-service.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { SchedulerService } from "../dist/scheduler-service.js";
import { HealthAnalyticsService } from "../dist/health-analytics.js";
import {
  benchmarkTestDateMs,
  collectNodeQuality,
  mergePolicyQuality,
  parseBenchmarkResultsPayload,
  parseGroupTestPayload,
  parseNodeQualitySnapshot,
  parsePolicyGroupsPayload,
} from "../dist/node-quality-collector.js";

const NOW = Date.UTC(2026, 7, 25, 12, 0, 0);
const KEY = Buffer.alloc(32, 7);

function jsonResponse(body) {
  return { statusCode: 200, contentType: "application/json", body: Buffer.from(JSON.stringify(body)), latencyMs: 1 };
}

class FakeTransport {
  /** routes: Array<[method, path, payload | (calls, body) => payload]> */
  constructor(routes) {
    this.routes = new Map(routes.map(([method, path, payload]) => [method + " " + path, payload]));
    this.calls = [];
  }
  async request(credentials, method, apiPath, body) {
    const bodyText = body ? body.toString("utf8") : null;
    this.calls.push({ method, apiPath, body: bodyText });
    const route = this.routes.get(method + " " + apiPath);
    if (route === undefined) {
      // Not listed = endpoint unsupported (older Surge build).
      return { statusCode: 404, contentType: "application/json", body: Buffer.from("{}"), latencyMs: 1 };
    }
    const payload = typeof route === "function" ? route(this.calls.length, bodyText) : route;
    return jsonResponse(payload);
  }
}

function makeCredentials(connection) {
  return { connection, apiKey: "test-key" };
}

function setupCore({ routes }) {
  const database = new AppDatabase(":memory:");
  const vault = new SecretVault(database);
  const connections = new ConnectionService(database, vault);
  const connection = connections.create({
    name: "Apple TV",
    protocol: "http",
    host: "192.168.50.10",
    port: 6171,
    platform: "tvos",
    apiKey: "test-key",
  }, KEY);
  const runtimeVault = new RuntimeVault();
  runtimeVault.unlock(KEY);
  const transport = new FakeTransport(routes);
  const scheduler = new SchedulerService(database, connections, transport, { publish: () => undefined }, runtimeVault);
  scheduler.ensureDefaults(connection.id);
  return { database, connections, connection, runtimeVault, transport, scheduler };
}

function findNodeHealthJob(scheduler, connectionId) {
  const job = scheduler.listJobs().find((item) => item.type === "node-health" && item.connectionId === connectionId);
  assert.ok(job, "node-health scheduled job should exist");
  return job;
}

function latestRun(database, jobId) {
  return database.queryOne(
    "SELECT status, message, created_at FROM job_runs WHERE job_id = ? ORDER BY created_at DESC LIMIT 1"
    , jobId);
}

function latestNodeQualitySample(database, connectionId) {
  return database.queryOne(
    "SELECT value_json, sampled_at FROM collector_samples WHERE connection_id = ? AND kind = 'node-quality' ORDER BY sampled_at DESC LIMIT 1"
    , connectionId);
}

function insertSample(database, connectionId, value, ageMs) {
  database.execute(
    "INSERT INTO collector_samples(id, connection_id, kind, value_json, sampled_at) VALUES (?, ?, 'node-quality', ?, ?)"
    , "sample-" + Math.random().toString(36).slice(2), connectionId, JSON.stringify(value), new Date(NOW - ageMs).toISOString());
}

const GROUPS_FIXTURE = {
  Proxy: [
    { name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" },
    { name: "JP-01", typeDescription: "ss", isGroup: false, lineHash: "h-jp" },
  ],
  Streaming: [{ name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" }],
  Final: [{ name: "Auto", typeDescription: "select", isGroup: true, lineHash: "h-auto" }],
};

const BENCHMARK_FIXTURE = {
  "h-hk": { lastTestScoreInMS: 40, lastTestErrorMessage: null, lastTestDate: 1234, testing: 0 },
  "h-jp": { lastTestScoreInMS: 95, lastTestErrorMessage: null, lastTestDate: 1234, testing: 0 },
};

function groupTestResponder() {
  return (calls, body) => {
    const group = JSON.parse(body ?? "{}").group_name;
    if (group === "Proxy") return { available: ["HK-01", "JP-01"], time: 0.4 };
    if (group === "Streaming") return { available: ["HK-01"], time: 0.3 };
    if (group === "Final") return { available: ["Auto"], time: 0.2 };
    return { available: [] };
  };
}

test("Case 1: policy_groups + group test + benchmark_results → version=1 collector_samples → analytics P50/P95/availability", async () => {
  const core = setupCore({
    routes: [
      ["GET", "/v1/policy_groups", GROUPS_FIXTURE],
      ["POST", "/v1/policy_groups/test", groupTestResponder()],
      ["GET", "/v1/policies/benchmark_results", BENCHMARK_FIXTURE],
    ],
  });
  try {
    const job = findNodeHealthJob(core.scheduler, core.connection.id);
    const run = await core.scheduler.runNow(job.id);
    assert.equal(run.status, "success");
    // Final/Auto is a nested policy group (isGroup) and must not become a node.
    assert.equal(run.message, "2 nodes · 2 reachable · 2 latency samples");

    // Pipeline order: groups → sequential POSTs → one benchmark read at the end.
    const order = core.transport.calls.map((call) => call.method + " " + call.apiPath);
    assert.deepEqual(order.slice(0, 3), [
      "GET /v1/policy_groups",
      "POST /v1/policy_groups/test",
      "POST /v1/policy_groups/test",
    ]);
    assert.equal(order[order.length - 1], "GET /v1/policies/benchmark_results");
    assert.equal(order.filter((item) => item === "POST /v1/policy_groups/test").length, 3);
    assert.equal(order.filter((item) => item === "GET /v1/policies/benchmark_results").length, 1);

    // Stored contract is the versioned snapshot, not the raw Surge payload.
    const sample = latestNodeQualitySample(core.database, core.connection.id);
    assert.ok(sample);
    const snapshot = parseNodeQualitySnapshot(sample.value_json);
    assert.ok(snapshot, "collector_samples must hold a version=1 NodeQualitySnapshot");
    assert.equal(snapshot.degraded, false);
    assert.equal(snapshot.nodes.length, 2);
    const hk = snapshot.nodes.find((node) => node.name === "HK-01");
    assert.deepEqual(hk?.groups, ["Proxy", "Streaming"]);
    assert.equal(hk?.reachable, true);
    assert.equal(hk?.latencyMs, 40);
    const jp = snapshot.nodes.find((node) => node.name === "JP-01");
    assert.equal(jp?.latencyMs, 95);
    assert.ok(snapshot.nodes.every((node) => !node.key.includes("Auto")), "nested policy groups must not become nodes");

    // Second sampling event with different latencies → P50/P95 across history.
    insertSample(core.database, core.connection.id, {
      version: 1,
      measuredAt: new Date(NOW - 6 * 60 * 60 * 1000).toISOString(),
      degraded: false,
      nodes: [
        { key: "line:h-hk", name: "HK-01", groups: ["Proxy", "Streaming"], reachable: true, latencyMs: 60 },
        { key: "line:h-jp", name: "JP-01", groups: ["Proxy"], reachable: true, latencyMs: 120 },
      ],
    }, 6 * 60 * 60 * 1000);

    const analytics = new HealthAnalyticsService(core.database, () => NOW);
    const rows = analytics.queryPolicy(core.connection.id, "24h");
    const hkStat = rows.find((row) => row.name === "HK-01");
    const jpStat = rows.find((row) => row.name === "JP-01");
    assert.deepEqual(hkStat?.groups, ["Proxy", "Streaming"]);
    assert.equal(hkStat?.sampleCount, 2);
    assert.equal(hkStat?.reachableCount, 2);
    assert.equal(hkStat?.availabilityPercent, 100);
    assert.equal(hkStat?.p50Ms, 40);
    assert.equal(hkStat?.p95Ms, 60);
    assert.equal(hkStat?.lastLatencyMs, 40);
    assert.equal(jpStat?.p50Ms, 95);
    assert.equal(jpStat?.p95Ms, 120);
    assert.equal(jpStat?.availabilityPercent, 100);
  } finally {
    core.database.close();
  }
});

test("Case 2: benchmark_results unsupported → availability saved, latency null, degraded but usable", async () => {
  const core = setupCore({
    routes: [
      ["GET", "/v1/policy_groups", {
        Proxy: [{ name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" }],
        Streaming: [{ name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" }],
      }],
      ["POST", "/v1/policy_groups/test", () => ({ available: ["HK-01"] })],
      // /v1/policies/benchmark_results intentionally not routed → 404
    ],
  });
  try {
    const job = findNodeHealthJob(core.scheduler, core.connection.id);
    const run = await core.scheduler.runNow(job.id);
    assert.equal(run.status, "success");
    assert.match(run.message, /1 nodes · 1 reachable · 0 latency samples · degraded/);

    const sample = latestNodeQualitySample(core.database, core.connection.id);
    const snapshot = parseNodeQualitySnapshot(sample.value_json);
    assert.equal(snapshot?.degraded, true);
    assert.equal(snapshot?.nodes[0]?.reachable, true);
    assert.equal(snapshot?.nodes[0]?.latencyMs, null);
    assert.deepEqual(snapshot?.nodes[0]?.groups, ["Proxy", "Streaming"]);

    const analytics = new HealthAnalyticsService(core.database, () => NOW);
    const rows = analytics.queryPolicy(core.connection.id, "24h");
    const stat = rows.find((row) => row.name === "HK-01");
    assert.equal(stat?.sampleCount, 1);
    assert.equal(stat?.availabilityPercent, 100);
    assert.equal(stat?.p50Ms, null);
    assert.equal(stat?.lastLatencyMs, null);
  } finally {
    core.database.close();
  }
});

test("Case 3: HTTP 200 but no parseable node → job error with node_quality_empty_result", async () => {
  const core = setupCore({
    routes: [
      // HTTP 200, but the payload cannot produce any node.
      ["GET", "/v1/policy_groups", {}],
      ["POST", "/v1/policy_groups/test", () => ({ available: [] })],
      ["GET", "/v1/policies/benchmark_results", {}],
    ],
  });
  try {
    const job = findNodeHealthJob(core.scheduler, core.connection.id);
    await assert.rejects(
      () => core.scheduler.runNow(job.id),
      (error) => error?.code === "job_failed" && typeof error?.message === "string" && error.message.includes("node_quality_empty_result"),
    );
    const run = latestRun(core.database, job.id);
    assert.equal(run.status, "error");
    assert.match(run.message, /node_quality_empty_result/);
    assert.match(run.message, /groupCount=0/);
    assert.match(run.message, /policyCount=0/);
    assert.match(run.message, /parsedNodeCount=0/);
  } finally {
    core.database.close();
  }
});

test("Case 3b: groups exist but every entry is a nested policy group → empty_result", async () => {
  const core = setupCore({
    routes: [
      ["GET", "/v1/policy_groups", {
        Proxy: [{ name: "Auto", typeDescription: "select", isGroup: true, lineHash: "h-auto" }],
      }],
      ["POST", "/v1/policy_groups/test", () => ({ available: ["Auto"] })],
      ["GET", "/v1/policies/benchmark_results", {}],
    ],
  });
  try {
    const job = findNodeHealthJob(core.scheduler, core.connection.id);
    await assert.rejects(
      () => core.scheduler.runNow(job.id),
      (error) => error?.code === "job_failed" && String(error?.message).includes("node_quality_empty_result"),
    );
    const run = latestRun(core.database, job.id);
    assert.equal(run.status, "error");
    assert.match(run.message, /groupCount=1/);
    assert.match(run.message, /policyCount=0/);
    assert.match(run.message, /parsedNodeCount=0/);
  } finally {
    core.database.close();
  }
});

test("Case 4: same real node across multiple groups → one snapshot node, merged groups, one sample count", async () => {
  const connection = { id: "conn-x", name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, platform: "tvos", hasApiKey: true, createdAt: "", updatedAt: "" };
  const transport = new FakeTransport([
    ["GET", "/v1/policy_groups", {
      Proxy: [{ name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" }],
      Streaming: [{ name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" }],
    }],
    ["POST", "/v1/policy_groups/test", () => ({ available: ["HK-01"] })],
    ["GET", "/v1/policies/benchmark_results", { "h-hk": { lastTestScoreInMS: 52, lastTestErrorMessage: null } }],
  ]);
  const result = await collectNodeQuality(transport, makeCredentials(connection));
  try {
    assert.equal(result.snapshot.nodes.length, 1, "one real node across two groups must dedupe to a single entry");
    assert.equal(result.snapshot.nodes[0]?.name, "HK-01");
    assert.deepEqual(result.snapshot.nodes[0]?.groups, ["Proxy", "Streaming"]);
    assert.equal(result.snapshot.nodes[0]?.latencyMs, 52);
    assert.equal(result.snapshot.nodes[0]?.reachable, true);
    assert.equal(result.reachableCount, 1);
    assert.equal(result.latencySampleCount, 1);

    // One sampling event must count as sampleCount = 1 for the node.
    const database = new AppDatabase(":memory:");
    try {
      const now = new Date(Date.now()).toISOString();
      database.execute(
        "INSERT INTO connections(id, name, protocol, host, port, platform, secret_id, created_at, updated_at) VALUES ('c1', 'T', 'http', '192.168.50.10', 6171, 'tvos', NULL, ?, ?)"
        , now, now);
      insertSample(database, "c1", result.snapshot, 0);
      const analytics = new HealthAnalyticsService(database, () => NOW);
      const rows = analytics.queryPolicy("c1", "24h");
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.sampleCount, 1);
      assert.equal(rows[0]?.reachableCount, 1);
      assert.equal(rows[0]?.p50Ms, 52);
    } finally {
      database.close();
    }
  } finally {
    // nothing to close for the pure transport run
  }
});

test("Case 5: legacy collector_samples fixture still readable by HealthAnalytics", () => {
  const database = new AppDatabase(":memory:");
  try {
    const now = new Date(NOW).toISOString();
    database.execute(
      "INSERT INTO connections(id, name, protocol, host, port, platform, secret_id, created_at, updated_at) VALUES ('c1', 'T', 'http', '192.168.50.10', 6171, 'tvos', NULL, ?, ?)"
      , now, now);
    insertSample(database, "c1", {
      Proxy: {
        "HK-01": { ok: true, latency: 40 },
        "JP-01": { ok: false, latency: "Timeout" },
      },
      Streaming: {
        "HK-01": { ok: true, latency: 70 },
      },
    }, 6 * 60 * 60 * 1000);
    insertSample(database, "c1", {
      Proxy: {
        "HK-01": { ok: true, latency: 60 },
        "JP-01": { ok: true, latency: 100 },
      },
      Streaming: {
        "HK-01": { ok: true, latency: 80 },
      },
    }, 60 * 60 * 1000);

    const analytics = new HealthAnalyticsService(database, () => NOW);
    const rows = analytics.queryPolicy("c1", "24h");
    const hk = rows.find((row) => row.name === "HK-01");
    const jp = rows.find((row) => row.name === "JP-01");
    assert.deepEqual(hk?.groups, ["Proxy", "Streaming"]);
    assert.equal(hk?.sampleCount, 2);
    assert.equal(hk?.availabilityPercent, 100);
    // median([40,70]) = 55, median([60,80]) = 70 → [55, 70]
    assert.equal(hk?.p50Ms, 55);
    assert.equal(hk?.p95Ms, 70);
    assert.equal(jp?.sampleCount, 2);
    assert.equal(jp?.availabilityPercent, 50);
  } finally {
    database.close();
  }
});

test("collector status query reports last run, last sample and next run from existing tables", async () => {
  const core = setupCore({
    routes: [
      ["GET", "/v1/policy_groups", GROUPS_FIXTURE],
      ["POST", "/v1/policy_groups/test", groupTestResponder()],
      ["GET", "/v1/policies/benchmark_results", BENCHMARK_FIXTURE],
    ],
  });
  try {
    const job = findNodeHealthJob(core.scheduler, core.connection.id);
    await core.scheduler.runNow(job.id);
    const analytics = new HealthAnalyticsService(core.database, () => Date.now() + 10_000);
    const status = analytics.queryPolicyStatus(core.connection.id);
    assert.equal(status.lastRun?.status, "success");
    assert.equal(status.lastSample?.nodeCount, 2);
    assert.equal(status.lastSample?.reachableCount, 2);
    assert.equal(status.lastSample?.latencySampleCount, 2);
    assert.equal(status.lastSample?.degraded, false);
    assert.ok(status.nextRunAt);
  } finally {
    core.database.close();
  }
});

test("parser units: group test payloads, benchmark payloads and snapshot identity", () => {
  assert.deepEqual(parseGroupTestPayload(JSON.stringify({ available: ["A", "B"], time: 0.1 })), {
    A: { ok: true, latencyMs: null },
    B: { ok: true, latencyMs: null },
  });
  assert.deepEqual(parseGroupTestPayload(JSON.stringify({
    "HK-01": { receive: 44 },
    "JP-01": { ok: false },
  })), {
    "HK-01": { ok: true, latencyMs: 44 },
    "JP-01": { ok: false, latencyMs: null },
  });
  assert.deepEqual(parseGroupTestPayload(JSON.stringify({ results: [{ data: { "SG-01": { latency: "66" } } }] })), {
    "SG-01": { ok: true, latencyMs: 66 },
  });

  const benchmarks = parseBenchmarkResultsPayload(JSON.stringify({
    "h-a": { lastTestScoreInMS: 42, lastTestErrorMessage: null },
    "h-b": { lastTestScoreInMS: 0, lastTestErrorMessage: "timeout" },
  }));
  assert.equal(benchmarks?.["h-a"]?.scoreMs, 42);
  assert.equal(benchmarks?.["h-a"]?.hasError, false);
  assert.equal(benchmarks?.["h-b"]?.hasError, true);
  assert.equal(parseBenchmarkResultsPayload("[]"), null);
  assert.equal(parseBenchmarkResultsPayload("not-json"), null);

  const groups = parsePolicyGroupsPayload(JSON.stringify(GROUPS_FIXTURE));
  assert.equal(groups.length, 3);
  const finalGroup = groups.find((group) => group.name === "Final");
  assert.equal(finalGroup?.policies[0]?.isGroup, true);
  assert.equal(finalGroup?.policies[0]?.lineHash, "h-auto");

  assert.equal(parseNodeQualitySnapshot(JSON.stringify({ Proxy: { "HK-01": { ok: true } } })), null);
  const snapshot = parseNodeQualitySnapshot(JSON.stringify({
    version: 1,
    measuredAt: "2026-08-25T00:00:00.000Z",
    degraded: true,
    nodes: [{ key: "line:h-x", name: "X", groups: ["G"], reachable: false, latencyMs: null }],
  }));
  assert.equal(snapshot?.nodes[0]?.key, "line:h-x");
  assert.equal(snapshot?.degraded, true);
});

// ── Phase 16 P1: stale benchmark score / current-round semantics ───────────
// Same RAW fixture drives the web merge test (benchmark-service.test.ts) and
// this Core merge — both sides must output the SAME verdict per case.

const P1_NOW_MS = Date.UTC(2026, 8, 1, 0, 0, 0);
const P1_NOW_SEC = Math.floor(P1_NOW_MS / 1000);
const P1_STALE_SEC = P1_NOW_SEC - 2 * 3600;
// This round's active tests started 10s before the benchmark read.
const P1_ROUND_START_MS = P1_NOW_MS - 10_000;
// A manual test just 5 minutes BEFORE this round began: fresh-looking under a
// relative window, but NOT owned by this round (the review's regression case).
const P1_BEFORE_ROUND_SEC = Math.floor((P1_ROUND_START_MS - 5 * 60_000) / 1000);

const POLICY_HK = { name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" };
const P1_FIXTURE = {
  postAvailable: { ok: true, latencyMs: null },
  postUnavailable: { ok: false, latencyMs: null },
  noPost: undefined,
  benchmarkFresh: { scoreMs: 40, hasError: false, lastTestDateMs: P1_NOW_SEC * 1000 },
  benchmarkBeforeRound: { scoreMs: 40, hasError: false, lastTestDateMs: P1_BEFORE_ROUND_SEC * 1000 },
  benchmarkStale: { scoreMs: 40, hasError: false, lastTestDateMs: P1_STALE_SEC * 1000 },
  benchmarkNoDate: { scoreMs: 40, hasError: false, lastTestDateMs: null },
  benchmarkError: { scoreMs: 40, hasError: true, lastTestDateMs: P1_NOW_SEC * 1000 },
};

function p1Merge(postEntry, benchmarkEntry) {
  return mergePolicyQuality(POLICY_HK, postEntry, benchmarkEntry === undefined ? null : { "h-hk": benchmarkEntry }, P1_ROUND_START_MS, P1_NOW_MS);
}

test("P1: historical positive score + this round unavailable → unreachable", () => {
  assert.deepEqual(p1Merge(P1_FIXTURE.postUnavailable, P1_FIXTURE.benchmarkStale), { reachable: false, latencyMs: null });
  assert.deepEqual(p1Merge(P1_FIXTURE.postUnavailable, P1_FIXTURE.benchmarkNoDate), { reachable: false, latencyMs: null });
  assert.deepEqual(p1Merge(P1_FIXTURE.noPost, P1_FIXTURE.benchmarkStale), { reachable: false, latencyMs: null });
});

test("P1 review: manual test minutes before this round cannot be this round's evidence", () => {
  // lastTestDate 5 min BEFORE roundStartedAt — fresh under any relative window,
  // yet NOT produced by this round's POSTs. Must not imply reachability.
  assert.deepEqual(p1Merge(P1_FIXTURE.noPost, P1_FIXTURE.benchmarkBeforeRound), { reachable: false, latencyMs: null });
  assert.deepEqual(p1Merge(P1_FIXTURE.postUnavailable, P1_FIXTURE.benchmarkBeforeRound), { reachable: false, latencyMs: null });
});

test("P1: this round available + positive score → reachable with latency", () => {
  assert.deepEqual(p1Merge(P1_FIXTURE.postAvailable, P1_FIXTURE.benchmarkFresh), { reachable: true, latencyMs: 40 });
});

test("P1: this round available + no score → reachable but latency N/A", () => {
  assert.deepEqual(p1Merge(P1_FIXTURE.postAvailable, undefined), { reachable: true, latencyMs: null });
  assert.deepEqual(p1Merge(P1_FIXTURE.postAvailable, { scoreMs: null, hasError: false, lastTestDateMs: null }), { reachable: true, latencyMs: null });
});

test("P1: this round unavailable + error message → unreachable", () => {
  assert.deepEqual(p1Merge(P1_FIXTURE.postUnavailable, P1_FIXTURE.benchmarkError), { reachable: false, latencyMs: null });
  assert.deepEqual(p1Merge(P1_FIXTURE.noPost, P1_FIXTURE.benchmarkError), { reachable: false, latencyMs: null });
});

test("P1: this round available + benchmark error → reachable but latency N/A", () => {
  assert.deepEqual(p1Merge(P1_FIXTURE.postAvailable, P1_FIXTURE.benchmarkError), { reachable: true, latencyMs: null });
});

test("P1: lastTestDate currency — fresh score proves reachability, stale does not (POST without availability)", () => {
  assert.deepEqual(p1Merge(P1_FIXTURE.noPost, P1_FIXTURE.benchmarkFresh), { reachable: true, latencyMs: 40 });
  assert.deepEqual(p1Merge(P1_FIXTURE.noPost, P1_FIXTURE.benchmarkStale), { reachable: false, latencyMs: null });
});

test("P1: post per-policy latency always wins over any benchmark score", () => {
  const freshWithPostLatency = { ok: true, latencyMs: 12 };
  assert.deepEqual(p1Merge(freshWithPostLatency, P1_FIXTURE.benchmarkFresh), { reachable: true, latencyMs: 12 });
});

test("P1: raw benchmark_results fixture parses lastTestDate (seconds and ms) with web parity", () => {
  const raw = parseBenchmarkResultsPayload(JSON.stringify({
    "h-now": { lastTestScoreInMS: 40, lastTestErrorMessage: null, lastTestDate: P1_NOW_SEC },
    "h-ms": { lastTestScoreInMS: 41, lastTestErrorMessage: null, lastTestDate: P1_NOW_MS },
    "h-none": { lastTestScoreInMS: 42, lastTestErrorMessage: null },
  }));
  assert.equal(raw?.["h-now"]?.scoreMs, 40);
  assert.equal(raw?.["h-now"]?.lastTestDateMs, P1_NOW_MS);
  assert.equal(raw?.["h-ms"]?.lastTestDateMs, P1_NOW_MS);
  assert.equal(raw?.["h-none"]?.lastTestDateMs, null);
  assert.equal(benchmarkTestDateMs(P1_NOW_SEC), P1_NOW_MS);
  assert.equal(benchmarkTestDateMs(P1_NOW_MS), P1_NOW_MS);
  assert.equal(benchmarkTestDateMs("0"), null);
  assert.equal(benchmarkTestDateMs(undefined), null);
});

test("P1: pipeline regression — this round unreachable despite old positive benchmark score", async () => {
  // /v1/policies/benchmark_results holds a STALE positive score for h-hk
  // (lastTestDate 2h old), while this round's POST declares nothing available.
  // The snapshot must record the node as unreachable.
  const connection = { id: "conn-x", name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, platform: "tvos", hasApiKey: true, createdAt: "", updatedAt: "" };
  const transport = new FakeTransport([
    ["GET", "/v1/policy_groups", {
      Proxy: [{ name: "HK-01", typeDescription: "ss", isGroup: false, lineHash: "h-hk" }],
    }],
    ["POST", "/v1/policy_groups/test", () => ({ available: [] })],
    ["GET", "/v1/policies/benchmark_results", { "h-hk": { lastTestScoreInMS: 40, lastTestErrorMessage: null, lastTestDate: P1_STALE_SEC, testing: 0 } }],
  ]);
  const result = await collectNodeQuality(transport, makeCredentials(connection));
  try {
    assert.equal(result.snapshot.nodes.length, 1);
    assert.equal(result.snapshot.nodes[0]?.name, "HK-01");
    assert.equal(result.snapshot.nodes[0]?.reachable, false, "stale benchmark score must not override this round's unavailable POST");
    assert.equal(result.snapshot.nodes[0]?.latencyMs, null);
    assert.equal(result.reachableCount, 0);
  } finally {
    // nothing to close for the pure transport run
  }
});
