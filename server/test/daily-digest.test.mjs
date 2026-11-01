import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { ConnectionService } from "../dist/connection-service.js";
import { SchedulerService } from "../dist/scheduler-service.js";
import { SecretVault } from "../dist/secret-vault.js";

const KEY = Buffer.alloc(32, 7);
// The scheduler reads the wall clock for its 24h windows, so seed relative to now.
const NOW = Date.now();

function iso(ageMs) { return new Date(NOW - ageMs).toISOString(); }

function seedConnection(db, name) {
  const connections = new ConnectionService(db, new SecretVault(db));
  return connections.create({ name, protocol: "http", host: "192.168.50.10", port: 6171, apiKey: "k" }, KEY);
}

function seedHourlyRollup(db, connectionId, bucketStartIso, uploadDelta, downloadDelta) {
  db.execute(`
    INSERT INTO traffic_rollups(
      connection_id, bucket_seconds, bucket_start, sample_count,
      avg_upload_rate, avg_download_rate, max_upload_rate, max_download_rate,
      upload_bytes_delta, download_bytes_delta, updated_at
    ) VALUES (?, 3600, ?, 1, 0, 0, 0, 0, ?, ?, ?)
  `, connectionId, bucketStartIso, uploadDelta, downloadDelta, new Date(NOW).toISOString());
}

function seedNodeQualitySample(db, connectionId, nodes) {
  db.execute(
    "INSERT INTO collector_samples(id, connection_id, kind, value_json, sampled_at) VALUES ('sample-nq', ?, 'node-quality', ?, ?)",
    connectionId,
    JSON.stringify({ version: 1, measuredAt: new Date(NOW).toISOString(), degraded: false, nodes }),
    new Date(NOW).toISOString(),
  );
}

test("daily digest body carries job, traffic, node and event numbers", async () => {
  const db = new AppDatabase(":memory:");
  const vault = new SecretVault(db);
  const connections = new ConnectionService(db, vault);
  const appleTv = seedConnection(db, "Apple TV");
  seedConnection(db, "Mac Studio");
  const runtime = { isUnlocked: () => true };
  const published = [];
  const scheduler = new SchedulerService(db, connections, {}, { publish: (event) => published.push(event) }, runtime);

  try {
    const hour = 3_600_000;
    // Apple TV: 100+200+300+400 = 1000 bytes within 24h; plus an out-of-window bucket.
    seedHourlyRollup(db, appleTv.id, iso(1 * hour), 100, 200);
    seedHourlyRollup(db, appleTv.id, iso(2 * hour), 300, 400);
    seedHourlyRollup(db, appleTv.id, iso(48 * hour), 555, 555);
    // Mac Studio has no rollups at all.

    seedNodeQualitySample(db, appleTv.id, [
      { key: "k1", name: "HK-01", groups: ["Proxy"], reachable: true, latencyMs: 42 },
      { key: "k2", name: "JP-02", groups: ["Proxy"], reachable: false, latencyMs: null },
    ]);

    // Job runs need a parent job row (FK) — reuse the digest job itself.
    const now = new Date(NOW).toISOString();
    db.execute(`
      INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at)
      VALUES ('job-digest', 'daily-digest', NULL, 1, 86400, '{}', ?, NULL, ?, ?)
    `, now, now, now);
    for (const [id, status] of [["run-1", "success"], ["run-2", "success"], ["run-3", "error"]]) {
      db.execute(
        "INSERT INTO job_runs(id, job_id, status, started_at, finished_at, duration_ms, message, created_at) VALUES (?, 'job-digest', ?, ?, ?, 10, NULL, ?)",
        id, status, iso(4 * hour), iso(4 * hour) , iso(4 * hour),
      );
    }
    // An error run older than 24h must not count.
    db.execute(
      "INSERT INTO job_runs(id, job_id, status, started_at, finished_at, duration_ms, message, created_at) VALUES ('run-old', 'job-digest', 'error', ?, ?, 10, NULL, ?)",
      iso(40 * hour), iso(40 * hour), iso(40 * hour),
    );

    const historyRows = [
      ["h1", "event-error", "sent", iso(2 * hour)],
      ["h2", "event-error", "sent", iso(3 * hour)],
      ["h3", "event-warning", "sent", iso(5 * hour)],
      ["h4", "event-error", "suppressed", iso(6 * hour)],
      ["h5", "event-error", "sent", iso(40 * hour)],
    ];
    for (const [id, eventType, status, createdAt] of historyRows) {
      db.execute(
        "INSERT INTO notification_history(id, channel_id, event_type, fingerprint, title, body, status, error_message, created_at) VALUES (?, NULL, ?, 'fp', 't', 'b', ?, NULL, ?)",
        id, eventType, status, createdAt,
      );
    }

    await scheduler.runNow("job-digest");

    const digest = published.find((event) => event.type === "daily-digest");
    assert.ok(digest, "digest published");
    const lines = digest.body.split("\n");
    assert.equal(lines[0], "过去 24 小时执行 3 个后台任务，失败 1 个。");
    assert.equal(lines[1], "流量：Apple TV 1000 B", "per-connection 24h traffic total, zero-traffic connections omitted");
    assert.equal(lines[2], "节点：1 个不可达（Apple TV 1 个）");
    assert.equal(lines[3], "事件：错误 2 条 · 警告 1 条", "only delivered error/warning events, within 24h");
    assert.equal(digest.severity, "warning");
  } finally {
    db.close();
  }
});

test("digest with no data keeps the job-count line only", async () => {
  const db = new AppDatabase(":memory:");
  const connections = new ConnectionService(db, new SecretVault(db));
  const published = [];
  const scheduler = new SchedulerService(db, connections, {}, { publish: (event) => published.push(event) }, { isUnlocked: () => true });
  try {
    const now = new Date(NOW).toISOString();
    db.execute(`
      INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at)
      VALUES ('job-digest', 'daily-digest', NULL, 1, 86400, '{}', ?, NULL, ?, ?)
    `, now, now, now);
    await scheduler.runNow("job-digest");
    const digest = published.find((event) => event.type === "daily-digest");
    assert.ok(digest);
    assert.deepEqual(digest.body.split("\n"), ["过去 24 小时执行 0 个后台任务，失败 0 个。"]);
    assert.equal(digest.severity, "info");
  } finally {
    db.close();
  }
});
