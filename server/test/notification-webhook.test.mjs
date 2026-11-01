import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { AppDatabase, MIGRATIONS } from "../dist/database.js";
import { EventBus } from "../dist/event-bus.js";
import { createCoreApp } from "../dist/app.js";
import { NotificationService, webhookRequestInit } from "../dist/notification-service.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { SecretVault } from "../dist/secret-vault.js";

// ── Migration v8: rebuild notification_channels with provider ('bark','webhook')

function buildV7Database() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;");
  for (const migration of MIGRATIONS.filter((item) => item.version <= 7)) {
    db.exec(migration.sql);
    db.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)")
      .run(migration.version, new Date().toISOString());
  }
  return db;
}

test("migration v8 rebuilds notification_channels for webhook without losing rows", () => {
  const db = buildV7Database();
  const now = new Date().toISOString();
  db.prepare("INSERT INTO secrets(id, kind, ciphertext, iv, auth_tag, created_at, updated_at) VALUES ('s1', 'bark-endpoint', 'c', 'i', 'a', ?, ?)").run(now, now);
  db.prepare("INSERT INTO notification_channels(id, provider, name, enabled, secret_id, created_at, updated_at) VALUES ('ch1', 'bark', 'Bark', 1, 's1', ?, ?)").run(now, now);
  for (let i = 0; i < 5; i++) {
    db.prepare("INSERT INTO notification_rules(id, channel_id, event_type, enabled, cooldown_seconds, time_zone, created_at, updated_at) VALUES (?, 'ch1', ?, 1, 300, 'Asia/Shanghai', ?, ?)")
      .run(`r${i}`, `type-${i}`, now, now);
  }
  db.prepare("INSERT INTO notification_history(id, channel_id, event_type, fingerprint, title, body, status, created_at) VALUES ('h1', 'ch1', 'device-offline', 'fp', 't', 'b', 'sent', ?)").run(now);
  db.prepare("INSERT INTO event_states(channel_id, fingerprint, active, updated_at) VALUES ('ch1', 'device:ch1', 1, ?)").run(now);

  const migration = MIGRATIONS.find((item) => item.version === 8);
  assert.ok(migration, "v8 migration exists");
  db.exec("BEGIN IMMEDIATE;");
  db.exec(migration.sql);
  db.exec("COMMIT;");

  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), [], "no dangling foreign keys after rebuild");
  assert.deepEqual(
    JSON.parse(JSON.stringify(db.prepare("SELECT id, provider, name, enabled, secret_id FROM notification_channels").all())),
    [{ id: "ch1", provider: "bark", name: "Bark", enabled: 1, secret_id: "s1" }],
    "channel rows preserved verbatim",
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM notification_rules WHERE channel_id = 'ch1'").get().c, 5, "rules preserved");
  assert.deepEqual(
    JSON.parse(JSON.stringify(db.prepare("SELECT id, channel_id, status FROM notification_history").all())),
    [{ id: "h1", channel_id: "ch1", status: "sent" }],
    "history preserved with channel link intact",
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(db.prepare("SELECT channel_id, fingerprint, active FROM event_states").all())),
    [{ channel_id: "ch1", fingerprint: "device:ch1", active: 1 }],
    "event states preserved",
  );

  assert.throws(() => {
    db.prepare("INSERT INTO notification_channels(id, provider, name, enabled, created_at, updated_at) VALUES ('bad', 'email', 'E', 1, ?, ?)").run(now, now);
  }, /CHECK constraint/, "old provider values are rejected by the widened CHECK");
  db.prepare("INSERT INTO notification_channels(id, provider, name, enabled, created_at, updated_at) VALUES ('ch2', 'webhook', 'W', 1, ?, ?)").run(now, now);

  // The rebuilt table still enforces child ON DELETE actions.
  db.prepare("DELETE FROM notification_channels WHERE id = 'ch1'").run();
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM notification_rules").get().c, 0, "rules cascade still works");
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM event_states").get().c, 0, "event states cascade still works");
  assert.deepEqual(
    JSON.parse(JSON.stringify(db.prepare("SELECT id, channel_id FROM notification_history").all())),
    [{ id: "h1", channel_id: null }], "history SET NULL still works",
  );
  db.close();
});

test("v8 effect: a fresh database accepts bark and webhook and rejects other providers", () => {
  const db = new AppDatabase(":memory:");
  const now = new Date().toISOString();
  db.execute("INSERT INTO notification_channels(id, provider, name, enabled, created_at, updated_at) VALUES ('b1', 'bark', 'Bark', 1, ?, ?)", now, now);
  db.execute("INSERT INTO notification_channels(id, provider, name, enabled, created_at, updated_at) VALUES ('w1', 'webhook', 'Webhook', 1, ?, ?)", now, now);
  assert.throws(() => {
    db.execute("INSERT INTO notification_channels(id, provider, name, enabled, created_at, updated_at) VALUES ('e1', 'email', 'E', 1, ?, ?)", now, now);
  }, /CHECK constraint/);
  db.close();
});

// ── Webhook request contract

test("webhookRequestInit posts the JSON payload with Bearer token only when configured", () => {
  const payload = { event: "device-offline", title: "t", body: "b", fingerprint: "f", occurredAt: "2026-01-01T00:00:00.000Z" };
  const withoutToken = webhookRequestInit("http://192.0.2.10:8080/hook?src=slc", null, payload);
  assert.equal(withoutToken.protocol, "http:");
  assert.equal(withoutToken.hostname, "192.0.2.10");
  assert.equal(withoutToken.port, "8080");
  assert.equal(withoutToken.path, "/hook?src=slc");
  assert.equal(withoutToken.headers["Content-Type"], "application/json");
  assert.equal(withoutToken.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(withoutToken.body.toString("utf8")), payload);

  const withToken = webhookRequestInit("https://hooks.example.internal/surge", "secret-token-value", payload);
  assert.equal(withToken.protocol, "https:");
  assert.equal(withToken.servername, "hooks.example.internal");
  assert.equal(withToken.headers.Authorization, "Bearer secret-token-value");
  assert.deepEqual(JSON.parse(withToken.body.toString("utf8")), payload);
});

// ── Provider dispatch

function createDispatchHarness() {
  const db = new AppDatabase(":memory:");
  const vault = new SecretVault(db);
  const runtime = new RuntimeVault();
  const bus = new EventBus();
  const key = Buffer.alloc(32, 7);
  runtime.unlock(key);
  const service = new NotificationService(db, vault, runtime, bus);
  const barkCalls = [];
  const webhookCalls = [];
  const originalBark = NotificationService.prototype.sendBark;
  const originalWebhook = NotificationService.prototype.sendWebhook;
  NotificationService.prototype.sendBark = async function (endpoint, title, body) { barkCalls.push({ endpoint, title, body }); };
  NotificationService.prototype.sendWebhook = async function (endpoint, token, payload) { webhookCalls.push({ endpoint, token, payload }); };
  return {
    db, vault, runtime, bus, service, key, barkCalls, webhookCalls,
    close() {
      NotificationService.prototype.sendBark = originalBark;
      NotificationService.prototype.sendWebhook = originalWebhook;
      service.close();
      runtime.lock();
      key.fill(0);
      db.close();
    },
  };
}

async function flush() { await sleep(30); }

test("webhook channel dispatch posts the event payload with the vault token", async () => {
  const h = createDispatchHarness();
  try {
    const channel = h.service.saveChannel({
      name: "Hooks", provider: "webhook", endpoint: "http://192.0.2.10:8080/hook", token: "tok-123",
    }, h.key);
    h.bus.publish({
      type: "device-offline",
      fingerprint: `device:${channel.id}`,
      title: "offline",
      body: "device down",
      severity: "error",
      connectionId: "conn-1",
    });
    await flush();

    assert.equal(h.webhookCalls.length, 1, "webhook provider received the event");
    assert.equal(h.barkCalls.length, 0, "bark path untouched");
    const call = h.webhookCalls[0];
    assert.equal(call.endpoint, "http://192.0.2.10:8080/hook");
    assert.equal(call.token, "tok-123");
    assert.deepEqual(
      { ...call.payload, occurredAt: "<iso>" },
      { event: "device-offline", title: "offline", body: "device down", fingerprint: `device:${channel.id}`, occurredAt: "<iso>" },
    );
    assert.match(call.payload.occurredAt, /^\d{4}-\d{2}-\d{2}T/);

    const history = h.db.queryAll("SELECT status, title, body, error_message FROM notification_history WHERE channel_id = ?", channel.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].status, "sent");
    const state = h.db.queryOne("SELECT active FROM event_states WHERE channel_id = ? AND fingerprint = ?", channel.id, `device:${channel.id}`);
    assert.equal(state.active, 1, "stateful condition marked Active after webhook delivery");

    // Repeat while Active is suppressed by the state machine — provider-agnostic.
    h.bus.publish({ type: "device-offline", fingerprint: `device:${channel.id}`, title: "offline", body: "again", severity: "error" });
    await flush();
    assert.equal(h.webhookCalls.length, 1, "Active condition does not re-notify via webhook");
  } finally {
    h.close();
  }
});

test("bark channels keep routing through sendBark after the provider refactor", async () => {
  const h = createDispatchHarness();
  try {
    h.service.saveChannel({ name: "Bark", endpoint: "http://192.0.2.10:9/device-key" }, h.key);
    h.bus.publish({ type: "device-offline", fingerprint: "device:x", title: "offline", body: "down", severity: "error" });
    await flush();
    assert.equal(h.barkCalls.length, 1);
    assert.equal(h.webhookCalls.length, 0);
  } finally {
    h.close();
  }
});

test("webhook testChannel uses the stored token and records the test delivery", async () => {
  const h = createDispatchHarness();
  try {
    const channel = h.service.saveChannel({
      name: "Hooks", provider: "webhook", endpoint: "http://192.0.2.10:8080/hook", token: "tok-abc",
    }, h.key);
    await h.service.testChannel(channel.id, h.key);
    assert.equal(h.webhookCalls.length, 1);
    assert.equal(h.webhookCalls[0].token, "tok-abc");
    assert.equal(h.webhookCalls[0].payload.event, "test");
    assert.equal(h.webhookCalls[0].payload.body, "Webhook 通知测试成功");
    const history = h.db.queryOne("SELECT status, body FROM notification_history WHERE channel_id = ?", channel.id);
    assert.equal(history.status, "sent");
  } finally {
    h.close();
  }
});

test("saving an empty token clears it and later dispatches carry no token", async () => {
  const h = createDispatchHarness();
  try {
    const channel = h.service.saveChannel({
      name: "Hooks", provider: "webhook", endpoint: "http://192.0.2.10:8080/hook", token: "tok-123",
    }, h.key);
    h.service.saveChannel({ id: channel.id, name: "Hooks", token: "" }, h.key);
    h.bus.publish({ type: "device-offline", fingerprint: "device:x", title: "offline", body: "down", severity: "error" });
    await flush();
    assert.equal(h.webhookCalls.length, 1);
    assert.equal(h.webhookCalls[0].token, null, "cleared token must not be sent");
  } finally {
    h.close();
  }
});

// ── Channel API for webhook

async function startCore() {
  const app = createCoreApp({
    databasePath: ":memory:",
    sessionIdleMs: 30 * 60_000,
    sessionAbsoluteMs: 12 * 60 * 60_000,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const address = app.address();
  assert.ok(address);
  return {
    app,
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      app.server.close();
      await once(app.server, "close");
    },
  };
}

test("webhook channel API validates the endpoint and never echoes the token", async () => {
  const core = await startCore();
  try {
    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];
    const post = (path, body) => fetch(`${core.baseUrl}${path}`, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });

    const missing = await post("/api/notifications/channels", { name: "W", provider: "webhook" });
    assert.equal(missing.status, 400);
    assert.equal((await missing.json()).error.code, "webhook_endpoint_required");

    const badUrl = await post("/api/notifications/channels", { name: "W", provider: "webhook", endpoint: "not-a-url" });
    assert.equal(badUrl.status, 400);
    assert.equal((await badUrl.json()).error.code, "invalid_webhook_endpoint");

    const loopback = await post("/api/notifications/channels", { name: "W", provider: "webhook", endpoint: "http://127.0.0.1:9000/hook" });
    assert.equal(loopback.status, 400);
    assert.equal((await loopback.json()).error.code, "invalid_webhook_endpoint");

    const created = await post("/api/notifications/channels", {
      name: "Hooks", provider: "webhook", endpoint: "http://192.0.2.10:8080/hook", token: "tok-secret",
    });
    assert.equal(created.status, 201);
    const channel = await created.json();
    assert.equal(channel.provider, "webhook");
    assert.equal(channel.configured, true);
    assert.ok(!JSON.stringify(channel).includes("tok-secret"), "token must never be echoed");

    // Backward compat: no provider field still creates a bark channel.
    const legacy = await post("/api/notifications/channels", { name: "Bark", endpoint: "http://192.0.2.10:9/device-key" });
    assert.equal(legacy.status, 201);
    assert.equal((await legacy.json()).provider, "bark");

    const patch = await fetch(`${core.baseUrl}/api/notifications/channels/${channel.id}`, {
      method: "PATCH", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ token: "tok-updated" }),
    });
    assert.equal(patch.status, 200);
    assert.ok(!JSON.stringify(await patch.json()).includes("tok-updated"));

    const rules = await (await fetch(`${core.baseUrl}/api/notifications/rules?channelId=${channel.id}`, { headers: { cookie } })).json();
    const types = rules.map((rule) => rule.eventType);
    for (const newType of ["profile-changed", "update-available", "traffic-threshold"]) {
      assert.ok(types.includes(newType), `new channel gets a ${newType} rule`);
    }
  } finally {
    await core.close();
  }
});
