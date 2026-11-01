import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { SchedulerService } from "../dist/scheduler-service.js";

function seedDigestJob(db, nextRunAt, intervalSeconds = 3600) {
  const now = new Date().toISOString();
  db.execute(`
    INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at)
    VALUES ('job-digest', 'daily-digest', NULL, 1, ?, '{}', ?, NULL, ?, ?)
  `, intervalSeconds, nextRunAt, now, now);
}

function harness({ unlocked = true } = {}) {
  const db = new AppDatabase(":memory:");
  const scheduler = new SchedulerService(
    db,
    { list: () => [] },
    {},
    { publish: () => undefined },
    { isUnlocked: () => unlocked },
  );
  return { db, scheduler };
}

test("manual runNow keeps the planned next_run_at when the schedule is still in the future", async () => {
  const { db, scheduler } = harness();
  try {
    const planned = new Date(Date.now() + 30 * 60_000).toISOString();
    seedDigestJob(db, planned);
    const run = await scheduler.runNow("job-digest");
    assert.equal(run.status, "success");
    const job = scheduler.listJobs().find((item) => item.id === "job-digest");
    assert.equal(job.nextRunAt, planned, "a manual run must not postpone the automatic schedule");
    assert.ok(job.lastRunAt, "the manual run is still recorded as the last run");
  } finally {
    db.close();
  }
});

test("manual runNow with an already-elapsed schedule pushes the next run one interval out", async () => {
  const { db, scheduler } = harness();
  try {
    seedDigestJob(db, new Date(Date.now() - 5 * 60_000).toISOString());
    const run = await scheduler.runNow("job-digest");
    const job = scheduler.listJobs().find((item) => item.id === "job-digest");
    const next = Date.parse(job.nextRunAt);
    const finished = Date.parse(run.finishedAt);
    assert.ok(next >= finished, "the elapsed schedule must not trigger an immediate re-run");
    assert.ok(next <= finished + 3600 * 1000 + 1_000, "the push is exactly one interval");
  } finally {
    db.close();
  }
});

test("runNow refuses to execute while the vault is locked (423 vault_locked)", async () => {
  const { db, scheduler } = harness({ unlocked: false });
  try {
    seedDigestJob(db, new Date().toISOString());
    await assert.rejects(
      scheduler.runNow("job-digest"),
      (error) => error?.code === "vault_locked" && error?.statusCode === 423,
    );
    assert.equal(scheduler.listRuns(10).length, 0, "no run record is written for a locked dispatch");
  } finally {
    db.close();
  }
});
