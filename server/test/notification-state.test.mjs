import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { CoreError } from "../dist/errors.js";
import { EventBus } from "../dist/event-bus.js";
import { isForbiddenNotificationAddress, NotificationService } from "../dist/notification-service.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { SecretVault } from "../dist/secret-vault.js";

function hhmm(totalMinutes) {
  const value = (totalMinutes + 1440) % 1440;
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

test("Bark target validation rejects local and link-local addresses", () => {
  assert.equal(isForbiddenNotificationAddress("127.0.0.1"), true);
  assert.equal(isForbiddenNotificationAddress("169.254.169.254"), true);
  assert.equal(isForbiddenNotificationAddress("::1"), true);
  assert.equal(isForbiddenNotificationAddress("fe80::1"), true);
  assert.equal(isForbiddenNotificationAddress("192.168.50.10"), false);
  assert.equal(isForbiddenNotificationAddress("192.0.2.10"), false);
});

test("quiet-hour failure does not create a standalone recovery notification", async () => {
  const db = new AppDatabase(":memory:");
  const vault = new SecretVault(db);
  const runtime = new RuntimeVault();
  const bus = new EventBus();
  const key = Buffer.alloc(32, 7);
  runtime.unlock(key);
  const service = new NotificationService(db, vault, runtime, bus);

  try {
    const channel = service.saveChannel({ name: "Bark", endpoint: "http://192.0.2.10:9/device-key" }, key);
    const rule = db.queryOne(
      "SELECT id FROM notification_rules WHERE channel_id = ? AND event_type = 'device-offline'",
      channel.id,
    );
    assert.ok(rule?.id);

    const now = new Date();
    const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
    service.updateRule(rule.id, {
      quietStart: hhmm(minute - 1),
      quietEnd: hhmm(minute + 2),
      timeZone: "UTC",
    });

    bus.publish({
      type: "device-offline",
      fingerprint: "device:test",
      title: "offline",
      body: "offline",
      severity: "error",
    });
    await sleep(25);

    const stateAfterFailure = db.queryOne(
      "SELECT active FROM event_states WHERE channel_id = ? AND fingerprint = ?",
      channel.id,
      "device:test",
    );
    assert.equal(stateAfterFailure, null, "quiet-hour failure must not mark the event as notified-active");

    bus.publish({
      type: "device-recovery",
      fingerprint: "device:test",
      title: "recovered",
      body: "recovered",
      severity: "info",
      recovery: true,
    });
    await sleep(25);

    const history = db.queryAll(
      "SELECT event_type, status, error_message FROM notification_history WHERE channel_id = ? ORDER BY created_at",
      channel.id,
    );
    assert.equal(history.length, 1);
    assert.equal(history[0].event_type, "device-offline");
    assert.equal(history[0].status, "suppressed");
    assert.equal(history[0].error_message, "quiet-hours");
  } finally {
    service.close();
    runtime.lock();
    key.fill(0);
    db.close();
  }
});


// ── Phase 16 P0: Notification state machine ────────────────────────────────
// Stateful conditions send exactly once per condition (first failure + one
// recovery); repeats while Active stay suppressed even after cooldown expiry;
// stateless occurrences are cooldown-throttled and never touch the Active
// state; provider failures never establish Active.

function createStateMachineHarness() {
  const db = new AppDatabase(":memory:");
  const vault = new SecretVault(db);
  const runtime = new RuntimeVault();
  const bus = new EventBus();
  const key = Buffer.alloc(32, 7);
  runtime.unlock(key);
  const service = new NotificationService(db, vault, runtime, bus);
  const channel = service.saveChannel({ name: "Bark", endpoint: "http://192.0.2.10:9/device-key" }, key);
  const sent = [];
  const originalSend = NotificationService.prototype.sendBark;
  NotificationService.prototype.sendBark = async function (endpoint, title) { sent.push({ title: title ?? null }); };
  return {
    db, runtime, bus, service, channel, sent, key,
    close() {
      NotificationService.prototype.sendBark = originalSend;
      service.close();
      runtime.lock();
      key.fill(0);
      db.close();
    },
  };
}

async function flush() { await sleep(30); }

test("P0: same fingerprint published 3 failures sends exactly once, no repeat after cooldown expiry", async () => {
  const h = createStateMachineHarness();
  try {
    const rule = h.db.queryOne("SELECT id, cooldown_seconds FROM notification_rules WHERE channel_id = ? AND event_type = 'device-offline'", h.channel.id);
    // 1-second cooldown: proves "超过 cooldown 后继续 failure，仍不发送".
    h.service.updateRule(rule.id, { cooldownSeconds: 1 });
    const publish = () => h.bus.publish({ type: "device-offline", fingerprint: "device:test", title: "offline", body: "offline body", severity: "error" });

    publish();
    await flush();
    await sleep(1100); // exceed the cooldown window
    publish();
    await flush();
    publish();
    await flush();

    const rows = h.db.queryAll("SELECT event_type, status, error_message FROM notification_history WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "device:test");
    assert.equal(rows.length, 1, "only the first failure may be delivered");
    assert.equal(rows[0].status, "sent");
    assert.equal(h.sent.length, 1);

    const state = h.db.queryOne("SELECT active FROM event_states WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "device:test");
    assert.equal(state?.active, 1, "delivered condition stays Active");
  } finally {
    h.close();
  }
});

test("P0: failure → recovery sends each exactly once and recovery clears Active", async () => {
  const h = createStateMachineHarness();
  try {
    h.bus.publish({ type: "device-offline", fingerprint: "device:test", title: "offline", body: "offline body", severity: "error" });
    await flush();
    h.bus.publish({ type: "device-recovery", fingerprint: "device:test", title: "recovered", body: "recovered body", severity: "info", recovery: true });
    await flush();

    const rows = h.db.queryAll("SELECT event_type, status FROM notification_history WHERE channel_id = ? AND fingerprint = ? ORDER BY created_at", h.channel.id, "device:test");
    assert.equal(rows.length, 2);
    assert.equal(rows[0].event_type, "device-offline");
    assert.equal(rows[1].event_type, "device-recovery");
    assert.ok(rows.every((row) => row.status === "sent"));
    assert.equal(h.sent.length, 2);

    const state = h.db.queryOne("SELECT active FROM event_states WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "device:test");
    assert.equal(state?.active, 0, "recovery clears Active so a later failure may notify again");
  } finally {
    h.close();
  }
});

test("P0: failure → recovery → failure allows the second failure (new condition)", async () => {
  const h = createStateMachineHarness();
  try {
    const send = (type, extra = {}) => h.bus.publish({ type, fingerprint: "device:test", title: type, body: type, severity: "error", ...extra });
    send("device-offline");
    await flush();
    send("device-recovery", { severity: "info", recovery: true });
    await flush();
    send("device-offline");
    await flush();

    assert.equal(h.sent.length, 3, "second failure after recovery is a new condition and must notify");
    assert.deepEqual(h.sent.map((item) => item.title), ["device-offline", "device-recovery", "device-offline"]);
  } finally {
    h.close();
  }
});

test("P0: provider failure never establishes Active, so its recovery is not sent", async () => {
  const h = createStateMachineHarness();
  try {
    const original = NotificationService.prototype.sendBark;
    NotificationService.prototype.sendBark = async () => { throw new Error("bark down"); };
    try {
      h.bus.publish({ type: "device-offline", fingerprint: "device:test", title: "offline", body: "offline body", severity: "error" });
      await flush();
    } finally {
      NotificationService.prototype.sendBark = original;
    }

    const errorRows = h.db.queryAll("SELECT event_type, status FROM notification_history WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "device:test");
    assert.equal(errorRows.length, 1);
    assert.equal(errorRows[0].status, "error");

    const state = h.db.queryOne("SELECT active FROM event_states WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "device:test");
    assert.equal(state, null, "failed delivery must not establish Active");

    // Recovery arrives later — must be dropped, no orphan recovery.
    h.bus.publish({ type: "device-recovery", fingerprint: "device:test", title: "recovered", body: "recovered body", severity: "info", recovery: true });
    await flush();
    assert.equal(h.db.queryAll("SELECT * FROM notification_history WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "device:test").length, 1);
  } finally {
    h.close();
  }
});

test("P0: different fingerprints are independent (no cross-suppression)", async () => {
  const h = createStateMachineHarness();
  try {
    h.bus.publish({ type: "device-offline", fingerprint: "device:a", title: "a", body: "a", severity: "error" });
    await flush();
    h.bus.publish({ type: "device-offline", fingerprint: "device:b", title: "b", body: "b", severity: "error" });
    await flush();
    assert.equal(h.sent.length, 2, "a second node's failure is a separate condition");
    assert.deepEqual(h.sent.map((item) => item.title), ["a", "b"]);
  } finally {
    h.close();
  }
});

test("P0: auth failure pair recovers via heartbeat success and can re-notify after re-break", async () => {
  const h = createStateMachineHarness();
  try {
    h.bus.publish({ type: "surge-authentication-error", fingerprint: "auth:test", title: "auth failed", body: "bad key", severity: "error" });
    await flush();
    assert.equal(h.sent.length, 1);

    // Simulate the scheduler's heartbeat-success publish (recovery flag on the
    // same event type, so existing channel rules work unchanged).
    h.bus.publish({ type: "surge-authentication-error", fingerprint: "auth:test", title: "Surge API 认证恢复", body: "key ok", severity: "info", recovery: true });
    await flush();
    assert.equal(h.sent.length, 2);
    assert.equal(h.sent[1]?.title, "Surge API 认证恢复");

    const state = h.db.queryOne("SELECT active FROM event_states WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "auth:test");
    assert.equal(state?.active, 0);

    // Key breaks again — a new condition, so it sends again.
    h.bus.publish({ type: "surge-authentication-error", fingerprint: "auth:test", title: "auth failed again", body: "bad key again", severity: "error" });
    await flush();
    assert.equal(h.sent.length, 3);
  } finally {
    h.close();
  }
});

test("P0: stateless occurrences are not gated by Active and can repeat under reasonable rules", async () => {
  const h = createStateMachineHarness();
  try {
    const rule = h.db.queryOne("SELECT id FROM notification_rules WHERE channel_id = ? AND event_type = 'profile-reload-success'", h.channel.id);
    h.service.updateRule(rule.id, { cooldownSeconds: 0 });
    h.bus.publish({ type: "profile-reload-success", fingerprint: "profile:test", title: "reload ok", body: "reload ok", severity: "info" });
    await flush();
    h.bus.publish({ type: "profile-reload-success", fingerprint: "profile:test", title: "reload ok", body: "reload ok", severity: "info" });
    await flush();

    assert.equal(h.sent.length, 2, "stateless occurrences repeat unless cooldown throttles them");
    const state = h.db.queryOne("SELECT active FROM event_states WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "profile:test");
    assert.equal(state?.active, 0, "Active state must never be set by a stateless event");
  } finally {
    h.close();
  }
});

test("P0: stateless cooldown still throttles repeated occurrences", async () => {
  const h = createStateMachineHarness();
  try {
    const rule = h.db.queryOne("SELECT id FROM notification_rules WHERE channel_id = ? AND event_type = 'event-warning'", h.channel.id);
    h.service.updateRule(rule.id, { cooldownSeconds: 3600 });
    h.bus.publish({ type: "event-warning", fingerprint: "event-warning:test:dup", title: "warn", body: "warn", severity: "warning" });
    await flush();
    h.bus.publish({ type: "event-warning", fingerprint: "event-warning:test:dup", title: "warn", body: "warn", severity: "warning" });
    await flush();

    assert.equal(h.sent.length, 1, "stateless events keep their cooldown throttle");
    const rows = h.db.queryAll("SELECT status, error_message FROM notification_history WHERE channel_id = ? AND fingerprint = ?", h.channel.id, "event-warning:test:dup");
    assert.equal(rows[1]?.status, "suppressed");
    assert.equal(rows[1]?.error_message, "cooldown");
  } finally {
    h.close();
  }
});

// ── Dispatch resilience: async listener failures must never crash Core ──────

test("a rejected async dispatch does not escape publish() and is logged generically", async () => {
  const db = new AppDatabase(":memory:");
  const vault = new SecretVault(db);
  const runtime = new RuntimeVault();
  const bus = new EventBus();
  const key = Buffer.alloc(32, 7);
  runtime.unlock(key);
  const service = new NotificationService(db, vault, runtime, bus);
  const originalConsoleError = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args.join(" ")); };
  try {
    // Simulate the DB disappearing (post-restore shutdown) while the listener
    // is subscribed: handleEvent rejects, but publish() must stay synchronous
    // and the rejection must be contained.
    db.close();
    assert.doesNotThrow(() => bus.publish({
      type: "device-offline",
      fingerprint: "device:closed-db",
      title: "offline",
      body: "offline body",
      severity: "error",
    }));
    await sleep(30);
    assert.ok(
      logged.some((line) => line.includes("notification dispatch failed")),
      "a generic failure must be logged without leaking event payload",
    );
  } finally {
    console.error = originalConsoleError;
    service.close();
    runtime.lock();
    key.fill(0);
  }
});

test("vault-locked dispatch degrades to a recorded failed delivery instead of a crash", async () => {
  const db = new AppDatabase(":memory:");
  const vault = new SecretVault(db);
  const bus = new EventBus();
  const key = Buffer.alloc(32, 7);
  // Lock lands between the isUnlocked() check and getKey(): dispatch must
  // record an error row, not escape as an unhandled rejection.
  const lockedVault = {
    isUnlocked: () => true,
    getKey: () => { throw new CoreError("vault_locked", 423, "本地数据保险库已锁定，请先解锁控制台。"); },
  };
  const service = new NotificationService(db, vault, lockedVault, bus);
  try {
    const channel = service.saveChannel({ name: "Bark", endpoint: "http://192.0.2.10:9/device-key" }, key);
    assert.doesNotThrow(() => bus.publish({
      type: "device-offline",
      fingerprint: "device:test",
      title: "offline",
      body: "offline body",
      severity: "error",
    }));
    await sleep(30);
    const rows = db.queryAll(
      "SELECT status, error_message FROM notification_history WHERE channel_id = ?",
      channel.id,
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "error");
    assert.match(rows[0].error_message, /保险库/);
  } finally {
    service.close();
    key.fill(0);
    db.close();
  }
});
