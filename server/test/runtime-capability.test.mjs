import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { SecretVault } from "../dist/secret-vault.js";
import { ConnectionService } from "../dist/connection-service.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { SchedulerService } from "../dist/scheduler-service.js";
import { RuntimeAnalyticsService } from "../dist/runtime-analytics.js";

const KEY = Buffer.alloc(32, 7);

function jsonResponse(statusCode, body, contentType = "application/json") {
  return { statusCode, contentType, body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)), latencyMs: 1 };
}

class FakeTransport {
  constructor(routes) {
    this.routes = new Map(routes.map(([method, path, payload]) => [method + " " + path, payload]));
    this.calls = [];
  }
  async request(credentials, method, apiPath) {
    this.calls.push({ method, apiPath });
    const route = this.routes.get(method + " " + apiPath);
    if (route === undefined) return jsonResponse(404, {});
    const payload = typeof route === "function" ? route() : route;
    return payload;
  }
}

const nowMs = () => Date.now();
// startTime 3h ago, real interface counters so trafficAnalytics.ingest succeeds.
const TRAFFIC_PAYLOAD = {
  startTime: Math.floor((nowMs() - 3 * 3600 * 1000) / 1000),
  interface: {
    "pdp_ip0": { in: 1000, out: 2000, inCurrentSpeed: 10, outCurrentSpeed: 20 },
  },
};
const METRICS_PROMETHEUS = [
  "surge_uptime_seconds 10000",
  "surge_memory_bytes 104857600",
  "surge_active_requests 12",
  "surge_policy_in_bytes_total{policy=\"Proxy\"} 1024",
  "surge_policy_out_bytes_total{policy=\"Proxy\"} 512",
].join("\n");

function setupCore({ metricsRoute }) {
  const database = new AppDatabase(":memory:");
  const vault = new SecretVault(database);
  const connections = new ConnectionService(database, vault);
  const connection = connections.create({
    name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, platform: "tvos", apiKey: "test-key",
  }, KEY);
  const runtimeVault = new RuntimeVault();
  runtimeVault.unlock(KEY);
  const routes = [
    ["GET", "/v1/traffic", jsonResponse(200, TRAFFIC_PAYLOAD)],
    ["GET", "/v1/metrics", metricsRoute],
  ];
  const transport = new FakeTransport(routes);
  const scheduler = new SchedulerService(database, connections, transport, { publish: () => undefined }, runtimeVault);
  scheduler.ensureDefaults(connection.id);
  return { database, connections, connection, runtimeVault, transport, scheduler };
}

function metricsJob(scheduler, connectionId) {
  const job = scheduler.listJobs().find((item) => item.type === "metrics" && item.connectionId === connectionId);
  assert.ok(job, "metrics scheduled job should exist");
  return job;
}

function latestCapabilitySample(database, connectionId) {
  return database.queryOne(
    "SELECT value_json, sampled_at FROM collector_samples WHERE connection_id = ? AND kind = 'runtime-capability' ORDER BY sampled_at DESC LIMIT 1",
    connectionId,
  );
}

function metricsCalls(transport) {
  return transport.calls.filter((call) => call.method === "GET" && call.apiPath === "/v1/metrics").length;
}

test("P2: /v1/metrics HTTP 404 → persisted unsupported capability (not a collector fault)", async () => {
  const core = setupCore({ metricsRoute: jsonResponse(404, {}) });
  try {
    const job = metricsJob(core.scheduler, core.connection.id);
    const run = await core.scheduler.runNow(job.id);
    assert.equal(run.status, "success");

    const sample = latestCapabilitySample(core.database, core.connection.id);
    assert.ok(sample, "runtime-capability sample must be persisted");
    const parsed = JSON.parse(sample.value_json);
    assert.equal(parsed.endpoint, "/v1/metrics");
    assert.equal(parsed.status, "unsupported");
    assert.equal(parsed.httpStatus, 404);
    assert.ok(parsed.probedAt);
    assert.ok(parsed.retryAt, "next capability retry time must be recorded");

    const analytics = new RuntimeAnalyticsService(core.database, nowMs);
    const capability = analytics.queryCapability(core.connection.id);
    assert.equal(capability.status, "unsupported");
    assert.equal(capability.httpStatus, 404);
    assert.ok(capability.probedAt);
    assert.ok(capability.retryAt);

    // Uptime still flows from the traffic.startTime fallback — a runtime-metrics
    // sample exists even though /v1/metrics is unsupported.
    const runtime = core.database.queryOne(
      "SELECT value_json FROM collector_samples WHERE connection_id = ? AND kind = 'runtime-metrics' ORDER BY sampled_at DESC LIMIT 1",
      core.connection.id,
    );
    assert.ok(runtime);
    const runtimeRow = JSON.parse(runtime.value_json);
    assert.equal(runtimeRow.source, "traffic");
    assert.equal(runtimeRow.memoryBytes, null);
    assert.ok(runtimeRow.uptimeSeconds > 0);
  } finally {
    core.database.close();
    KEY.fill(0);
  }
});

test("P2: 6h retry cache — /v1/metrics is NOT re-requested within the window, retried after expiry", async () => {
  const core = setupCore({ metricsRoute: jsonResponse(404, {}) });
  try {
    const job = metricsJob(core.scheduler, core.connection.id);
    await core.scheduler.runNow(job.id);
    assert.equal(metricsCalls(core.transport), 1);

    // Second run immediately afterwards: the traffic collector succeeds but the
    // known-unsupported /v1/metrics must not be probed again.
    core.scheduler.lastRuntimeSampleAt.delete(core.connection.id);
    const run2 = await core.scheduler.runNow(job.id);
    assert.equal(run2.status, "success");
    assert.equal(metricsCalls(core.transport), 1, "no re-probe inside the 6h retry window");

    // Simulate retry-window expiry. The in-memory cache AND the persisted
    // sample must both lose their retryAt, otherwise the re-seed would keep
    // suppressing the probe. The next run probes again.
    core.scheduler.runtimeUnsupportedUntil.delete(core.connection.id);
    core.database.execute(
      "DELETE FROM collector_samples WHERE connection_id = ? AND kind = 'runtime-capability'",
      core.connection.id,
    );
    core.scheduler.lastRuntimeSampleAt.delete(core.connection.id);
    const run3 = await core.scheduler.runNow(job.id);
    assert.equal(run3.status, "success");
    assert.equal(metricsCalls(core.transport), 2, "after the retry window /v1/metrics is probed again");
  } finally {
    core.database.close();
    KEY.fill(0);
  }
});

test("P2 review: Core restart re-seeds retryAt from the persisted capability sample", async () => {
  const core = setupCore({ metricsRoute: jsonResponse(404, {}) });
  try {
    const job = metricsJob(core.scheduler, core.connection.id);
    await core.scheduler.runNow(job.id);
    assert.equal(metricsCalls(core.transport), 1);

    // Simulate a Core restart: a NEW SchedulerService over the SAME database.
    // Its in-memory maps are empty; the persisted runtime-capability sample
    // must restore the 6h retryAt so /v1/metrics is NOT probed immediately.
    const restarted = new SchedulerService(
      core.database,
      core.connections,
      core.transport,
      { publish: () => undefined },
      core.runtimeVault,
    );
    restarted.ensureDefaults(core.connection.id);
    const jobAfterRestart = metricsJob(restarted, core.connection.id);
    const runAfter = await restarted.runNow(jobAfterRestart.id);
    assert.equal(runAfter.status, "success");
    assert.equal(metricsCalls(core.transport), 1, "restart must recover the retry window, not re-probe");

    // Clear both the in-memory cache and the persisted sample → probe again.
    restarted.runtimeUnsupportedUntil.delete(core.connection.id);
    core.database.execute(
      "DELETE FROM collector_samples WHERE connection_id = ? AND kind = 'runtime-capability'",
      core.connection.id,
    );
    restarted.lastRuntimeSampleAt.delete(core.connection.id);
    const runProbe = await restarted.runNow(jobAfterRestart.id);
    assert.equal(runProbe.status, "success");
    assert.equal(metricsCalls(core.transport), 2, "without a persisted retryAt the endpoint is probed again");
    restarted.stop();
  } finally {
    core.database.close();
    KEY.fill(0);
  }
});

test("P2: /v1/metrics 200 + parseable → supported capability, policy-traffic + runtime samples", async () => {
  const core = setupCore({ metricsRoute: jsonResponse(200, METRICS_PROMETHEUS, "text/plain") });
  try {
    const job = metricsJob(core.scheduler, core.connection.id);
    const run = await core.scheduler.runNow(job.id);
    assert.equal(run.status, "success");

    const capability = new RuntimeAnalyticsService(core.database, nowMs).queryCapability(core.connection.id);
    assert.equal(capability.status, "supported");
    assert.equal(capability.httpStatus, 200);
    assert.ok(capability.probedAt);

    const policyTraffic = core.database.queryOne(
      "SELECT value_json FROM collector_samples WHERE connection_id = ? AND kind = 'policy-traffic' ORDER BY sampled_at DESC LIMIT 1",
      core.connection.id,
    );
    assert.ok(policyTraffic, "policy-traffic sample must be stored from /v1/metrics");

    const runtime = core.database.queryOne(
      "SELECT value_json FROM collector_samples WHERE connection_id = ? AND kind = 'runtime-metrics' ORDER BY sampled_at DESC LIMIT 1",
      core.connection.id,
    );
    assert.ok(runtime);
    const runtimeRow = JSON.parse(runtime.value_json);
    assert.equal(runtimeRow.source, "metrics");
    assert.equal(runtimeRow.memoryBytes, 104857600);
    assert.equal(runtimeRow.activeRequests, 12);
  } finally {
    core.database.close();
    KEY.fill(0);
  }
});

test("P2: no probe yet → capability query falls back to unknown (never 'unsupported')", () => {
  const db = new AppDatabase(":memory:");
  try {
    const analytics = new RuntimeAnalyticsService(db, nowMs);
    const capability = analytics.queryCapability("conn-nope");
    assert.deepEqual(capability, { endpoint: "/v1/metrics", status: "unknown", httpStatus: null, probedAt: null, retryAt: null });
  } finally {
    db.close();
  }
});
