import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { ConnectionService } from "../dist/connection-service.js";
import { EventBus } from "../dist/event-bus.js";
import { NotificationService } from "../dist/notification-service.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { SchedulerService } from "../dist/scheduler-service.js";
import { SecretVault } from "../dist/secret-vault.js";

const KEY = Buffer.alloc(32, 7);

// ── Rules backfill for event types added after a channel was created

test("channels from older versions get rules for new event types backfilled on init", () => {
  const db = new AppDatabase(":memory:");
  const runtime = new RuntimeVault();
  const bus = new EventBus();
  const now = new Date().toISOString();
  // A channel left by a pre-Wave-3 Core: bark-era rule rows only.
  db.execute(
    "INSERT INTO notification_channels(id, provider, name, enabled, secret_id, created_at, updated_at) VALUES ('ch-old', 'bark', 'Legacy', 1, NULL, ?, ?)",
    now, now,
  );
  db.execute(
    "INSERT INTO notification_rules(id, channel_id, event_type, enabled, cooldown_seconds, quiet_start, quiet_end, time_zone, created_at, updated_at) VALUES ('r-1', 'ch-old', 'device-offline', 1, 300, NULL, NULL, 'Asia/Shanghai', ?, ?)",
    now, now,
  );

  const service = new NotificationService(db, new SecretVault(db), runtime, bus);
  try {
    const types = service.listRules("ch-old").map((rule) => rule.eventType);
    for (const newType of ["profile-changed", "update-available", "traffic-threshold"]) {
      assert.ok(types.includes(newType), `${newType} rule backfilled`);
    }
    assert.equal(types.length, 20, "exactly one rule per event type (17 legacy + 3 new)");
    assert.equal(types.filter((type) => type === "device-offline").length, 1, "existing rules untouched");
  } finally {
    service.close();
    db.close();
  }
});

test("backfill is idempotent across repeated service construction", () => {
  const db = new AppDatabase(":memory:");
  const runtime = new RuntimeVault();
  const bus = new EventBus();
  const first = new NotificationService(db, new SecretVault(db), runtime, bus);
  first.saveChannel({ name: "Bark", endpoint: "http://192.0.2.10:9/device-key" }, KEY);
  first.close();
  const second = new NotificationService(db, new SecretVault(db), runtime, bus);
  try {
    const rules = second.listRules();
    assert.equal(rules.length, 20, "no duplicate rule rows after a second init");
  } finally {
    second.close();
    db.close();
  }
});

// ── profile-changed event source

function snapshotResponder(bodyProvider) {
  return {
    async request(_credentials, method, apiPath) {
      if (method === "GET" && apiPath === "/v1/profiles/current?sensitive=0") {
        return { statusCode: 200, body: Buffer.from(bodyProvider()), latencyMs: 1 };
      }
      return { statusCode: 404, body: Buffer.from("{}"), latencyMs: 1 };
    },
  };
}

async function createProfileHarness(database) {
  const vault = new SecretVault(database);
  const connections = new ConnectionService(database, vault);
  const connection = connections.create({ name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, apiKey: "k" }, KEY);
  const runtime = new RuntimeVault();
  runtime.unlock(KEY);
  const published = [];
  const bus = { publish: (event) => published.push(event) };
  return { database, connections, connection, runtime, published, bus };
}

test("profile-changed fires on content diff, not on first capture or identical re-capture", async () => {
  const db = new AppDatabase(":memory:");
  const h = await createProfileHarness(db);
  try {
    let profileText = "loglevel warning\n";
    const scheduler = new SchedulerService(db, h.connections, snapshotResponder(() => profileText), h.bus, h.runtime);
    scheduler.ensureDefaults(h.connection.id);
    const job = scheduler.listJobs().find((item) => item.type === "profile-snapshot" && item.connectionId === h.connection.id);
    assert.ok(job);

    await scheduler.runNow(job.id);
    assert.equal(h.published.filter((event) => event.type === "profile-changed").length, 0, "first-ever snapshot is the baseline");

    await scheduler.runNow(job.id);
    assert.equal(h.published.filter((event) => event.type === "profile-changed").length, 0, "identical hash is deduped silently");

    profileText = "loglevel warning\n# changed\n";
    await scheduler.runNow(job.id);
    const changes = h.published.filter((event) => event.type === "profile-changed");
    assert.equal(changes.length, 1);
    assert.equal(changes[0].fingerprint, `profile-change:${h.connection.id}`);
    assert.equal(changes[0].title, "配置已变更");
    assert.match(changes[0].body, /Apple TV/);
    assert.match(changes[0].body, /sha256 [0-9a-f]{12}/);
    assert.equal(changes[0].connectionId, h.connection.id);

    // Reverting to the previous content is also a change vs the latest snapshot.
    profileText = "loglevel warning\n";
    await scheduler.runNow(job.id);
    assert.equal(h.published.filter((event) => event.type === "profile-changed").length, 2, "revert notifies too");
  } finally {
    h.runtime.lock();
    db.close();
  }
});

// ── update-check scheduled job

function seedUpdateCheckJob(db) {
  const now = new Date().toISOString();
  db.execute(`
    INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at)
    VALUES ('job-update-check', 'update-check', NULL, 1, 86400, '{}', ?, NULL, ?, ?)
  `, now, now, now);
}

test("update-check is a daily enabled singleton job", () => {
  const db = new AppDatabase(":memory:");
  const scheduler = new SchedulerService(db, { list: () => [] }, {}, { publish: () => undefined }, { isUnlocked: () => false });
  try {
    scheduler.start();
    const jobs = scheduler.listJobs().filter((item) => item.type === "update-check");
    assert.equal(jobs.length, 1, "singleton job");
    assert.equal(jobs[0].enabled, true);
    assert.equal(jobs[0].intervalSeconds, 86_400);
    assert.equal(jobs[0].connectionId, null);
  } finally {
    scheduler.stop();
    db.close();
  }
});

test("update-check job notifies only on the transition into update-available", async () => {
  const db = new AppDatabase(":memory:");
  try {
    const statuses = ["unconfigured", "update-available", "update-available", "error", "unknown", "current", "update-available"];
    let index = 0;
    const fakeUpdateCheck = {
      async check() {
        return { status: statuses[index++], latest: { version: "9.9.9", commit: null, url: null } };
      },
    };
    const published = [];
    const scheduler = new SchedulerService(
      db, { list: () => [] }, {},
      { publish: (event) => published.push(event) },
      { isUnlocked: () => true },
      fakeUpdateCheck,
    );
    seedUpdateCheckJob(db);

    for (let i = 0; i < statuses.length; i++) {
      const run = await scheduler.runNow("job-update-check");
      assert.equal(run.status, "success", `run ${i} (${statuses[i - 1] ?? "start"}) succeeds`);
    }
    const notifications = published.filter((event) => event.type === "update-available");
    assert.equal(notifications.length, 2, "only the two transitions into update-available notify (unconfigured→available, current→available)");
    assert.ok(notifications.every((event) => event.fingerprint === "update-check:available"));
    assert.match(notifications[0].body, /9\.9\.9/);
    assert.match(notifications[1].body, /9\.9\.9/);
    assert.equal(db.getMeta("update-check.last-status.v1"), "update-available", "last status persisted for the next run");
  } finally {
    db.close();
  }
});

test("update-check job without an injected service records a run error", async () => {
  const db = new AppDatabase(":memory:");
  try {
    const scheduler = new SchedulerService(db, { list: () => [] }, {}, { publish: () => undefined }, { isUnlocked: () => true });
    seedUpdateCheckJob(db);
    await assert.rejects(
      scheduler.runNow("job-update-check"),
      (error) => error?.code === "job_failed" && /update_check_unavailable/.test(error.message),
    );
    const run = scheduler.listRuns(1)[0];
    assert.equal(run.status, "error");
    assert.match(run.message, /update_check_unavailable/);
  } finally {
    db.close();
  }
});
