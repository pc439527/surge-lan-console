import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionService } from "../dist/connection-service.js";
import { AppDatabase } from "../dist/database.js";
import { SchedulerService } from "../dist/scheduler-service.js";
import { SecretVault } from "../dist/secret-vault.js";

function harness(db, vaultKey, responseBody) {
  const connections = new ConnectionService(db, new SecretVault(db));
  const connection = connections.create(
    { name: "Collector", protocol: "http", host: "192.168.50.10", port: 6171, platform: "ios", apiKey: "k" },
    vaultKey,
  );
  const scheduler = new SchedulerService(
    db,
    connections,
    { request: async () => ({ statusCode: 200, contentType: "application/json", body: responseBody, latencyMs: 1 }) },
    { publish: () => undefined },
    { isUnlocked: () => true, getKey: () => Buffer.from(vaultKey) },
  );
  scheduler.ensureDefaults(connection.id);
  return { connection, scheduler };
}

async function runMetricsJob(scheduler, connectionId) {
  const job = scheduler.listJobs().find((item) => item.type === "metrics" && item.connectionId === connectionId);
  assert.ok(job);
  return scheduler.runNow(job.id);
}

test("an oversized collector sample degrades to valid JSON instead of a mid-token slice", async () => {
  const db = new AppDatabase(":memory:");
  const vaultKey = Buffer.alloc(32, 9);
  try {
    // Valid JSON overall (the traffic analytics ingest must succeed), but its
    // 2,000,000-char prefix cuts inside the long string token.
    const padding = "a".repeat(2_050_000);
    const body = Buffer.from(JSON.stringify({ interface: { en0: { note: padding } } }));
    assert.ok(body.length > 2_000_000);
    const { connection, scheduler } = harness(db, vaultKey, body);

    const run = await runMetricsJob(scheduler, connection.id);
    assert.equal(run.status, "success");

    const rows = db.queryAll("SELECT kind, value_json FROM collector_samples WHERE connection_id = ?", connection.id);
    const metrics = rows.find((row) => row.kind === "metrics");
    assert.ok(metrics);
    assert.equal(metrics.value_json, '{"truncated":true}');
    for (const row of rows) assert.doesNotThrow(() => JSON.parse(row.value_json));
  } finally {
    db.close();
  }
});

test("collector samples within the size cap are stored verbatim", async () => {
  const db = new AppDatabase(":memory:");
  const vaultKey = Buffer.alloc(32, 9);
  try {
    const body = Buffer.from(JSON.stringify({ interface: { en0: { outCurrentSpeed: 12.5 } } }));
    const { connection, scheduler } = harness(db, vaultKey, body);

    const run = await runMetricsJob(scheduler, connection.id);
    assert.equal(run.status, "success");

    const metrics = db.queryOne("SELECT value_json FROM collector_samples WHERE connection_id = ? AND kind = 'metrics'", connection.id);
    assert.ok(metrics);
    assert.equal(metrics.value_json, body.toString("utf8"));
  } finally {
    db.close();
  }
});
