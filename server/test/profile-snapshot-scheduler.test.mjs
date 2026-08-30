import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { SchedulerService } from "../dist/scheduler-service.js";

function seedConnection(db, id = "conn-snapshot") {
  const now = new Date().toISOString();
  db.execute(`
    INSERT INTO connections(id, name, protocol, host, port, platform, secret_id, created_at, updated_at)
    VALUES (?, 'Snapshot Test', 'http', '192.168.50.10', 6171, 'tvos', NULL, ?, ?)
  `, id, now, now);
}

test("scheduler creates an enabled six-hour masked profile snapshot job", () => {
  const db = new AppDatabase(":memory:");
  seedConnection(db);
  const scheduler = new SchedulerService(
    db,
    { list: () => [{ id: "conn-snapshot" }] },
    {},
    { publish: () => undefined },
    { isUnlocked: () => false },
  );

  try {
    scheduler.start();
    const job = scheduler.listJobs().find((item) => item.type === "profile-snapshot");
    assert.ok(job);
    assert.equal(job.connectionId, "conn-snapshot");
    assert.equal(job.enabled, true);
    assert.equal(job.intervalSeconds, 21_600);
  } finally {
    scheduler.stop();
    db.close();
  }
});


test("listRuns(limit, jobId) filters per-job run history (Phase 16 P2)", () => {
  const db = new AppDatabase(":memory:");
  seedConnection(db);
  const now = new Date().toISOString();
  db.execute(
    "INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at) VALUES ('job-a', 'profile-reload', 'conn-snapshot', 0, 21600, '{}', ?, NULL, ?, ?)",
    now, now, now,
  );
  db.execute(
    "INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at) VALUES ('job-b', 'daily-digest', NULL, 0, 86400, '{}', ?, NULL, ?, ?)",
    now, now, now,
  );
  const scheduler = new SchedulerService(
    db,
    { list: () => [{ id: "conn-snapshot" }] },
    {},
    { publish: () => undefined },
    { isUnlocked: () => false },
  );
  try {
    const stamp = (id, status) => db.execute(
      `INSERT INTO job_runs(id, job_id, status, started_at, finished_at, duration_ms, message, created_at) VALUES (?, ?, ?, ?, ?, 100, NULL, ?)`,
      `run-${id}-${status}`, id, status, now, now, now,
    );
    stamp("job-a", "success");
    stamp("job-a", "error");
    stamp("job-b", "success");

    const forA = scheduler.listRuns(5, "job-a");
    assert.equal(forA.length, 2);
    assert.ok(forA.every((run) => run.jobId === "job-a"));

    const all = scheduler.listRuns(10);
    assert.equal(all.length, 3, "without jobId the global history is returned unchanged");
  } finally {
    db.close();
  }
});
