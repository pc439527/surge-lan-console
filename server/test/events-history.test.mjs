import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";
import { AppDatabase } from "../dist/database.js";
import { EventsHistoryService } from "../dist/events-history.js";

function addConnection(db, id) {
  const now = new Date().toISOString();
  db.execute(`
    INSERT INTO connections(id, name, protocol, host, port, platform, secret_id, created_at, updated_at)
    VALUES (?, 'Test', 'http', '192.168.50.2', 6171, NULL, NULL, ?, ?)
  `, id, now, now);
}

let sampleCounter = 0;

function seedEventsSample(db, connectionId, sampledAt, events, id = `sample-${String(sampleCounter).padStart(4, "0")}`) {
  sampleCounter += 1;
  db.execute(
    "INSERT INTO collector_samples(id, connection_id, kind, value_json, sampled_at) VALUES (?, ?, 'events', ?, ?)",
    id, connectionId, JSON.stringify({ events }), sampledAt,
  );
}

function event(identifier, type, content, date = "2026-08-20 09:59:00") {
  return { identifier, date, type, content };
}

test("events history lists newest samples first and derives levels", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    seedEventsSample(db, "conn-1", "2026-08-20T10:00:00.000Z", [
      event("", 0, "System booted", "2026-08-20 09:59:01"),
      event("rule-1", 1, "High memory usage detected", "2026-08-20 09:59:02"),
      event("rule-2", 2, "Download failed for https://example.com", "2026-08-20 09:59:03"),
    ]);
    seedEventsSample(db, "conn-1", "2026-08-20T11:00:00.000Z", [
      event("", 3, "Critical process crashed", "2026-08-20 10:58:00"),
      event("rule-3", 1, "HIGH memory usage again", "2026-08-20 10:59:00"),
    ]);

    const page = new EventsHistoryService(db).query("conn-1");
    assert.equal(page.nextCursor, null);
    assert.deepEqual(page.events, [
      { identifier: null, date: "2026-08-20 10:58:00", type: 3, level: "error", content: "Critical process crashed", sampledAt: "2026-08-20T11:00:00.000Z" },
      { identifier: "rule-3", date: "2026-08-20 10:59:00", type: 1, level: "warning", content: "HIGH memory usage again", sampledAt: "2026-08-20T11:00:00.000Z" },
      { identifier: null, date: "2026-08-20 09:59:01", type: 0, level: "info", content: "System booted", sampledAt: "2026-08-20T10:00:00.000Z" },
      { identifier: "rule-1", date: "2026-08-20 09:59:02", type: 1, level: "warning", content: "High memory usage detected", sampledAt: "2026-08-20T10:00:00.000Z" },
      { identifier: "rule-2", date: "2026-08-20 09:59:03", type: 2, level: "error", content: "Download failed for https://example.com", sampledAt: "2026-08-20T10:00:00.000Z" },
    ]);
  } finally {
    db.close();
  }
});

test("events history filters by level and content substring", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    seedEventsSample(db, "conn-1", "2026-08-20T10:00:00.000Z", [
      event("", 0, "System booted"),
      event("rule-1", 1, "High memory usage detected"),
      event("rule-2", 2, "Download failed for https://example.com"),
    ]);
    const service = new EventsHistoryService(db);

    const warnings = service.query("conn-1", { level: "warning" });
    assert.deepEqual(warnings.events.map((item) => item.content), ["High memory usage detected"]);
    assert.equal(warnings.nextCursor, null);

    const errors = service.query("conn-1", { level: "error" });
    assert.deepEqual(errors.events.map((item) => item.content), ["Download failed for https://example.com"]);

    const info = service.query("conn-1", { level: "info" });
    assert.deepEqual(info.events.map((item) => item.content), ["System booted"]);

    const search = service.query("conn-1", { q: "  MEMORY  " });
    assert.deepEqual(search.events.map((item) => item.content), ["High memory usage detected"]);

    const noMatch = service.query("conn-1", { q: "dns" });
    assert.deepEqual(noMatch.events, []);

    // The q filter caps the needle at 100 chars; a longer query still matches
    // through its 100-char prefix.
    const long = "y" + "x".repeat(120);
    seedEventsSample(db, "conn-1", "2026-08-20T12:00:00.000Z", [event("", 1, long)]);
    const capped = service.query("conn-1", { q: "x".repeat(150) });
    assert.equal(capped.events.length, 1);
    assert.equal(capped.events[0].content, long);
  } finally {
    db.close();
  }
});

test("events history pages with cursor without gaps or duplicates", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    const newestEvents = Array.from({ length: 10 }, (_, index) => event(`new-${index}`, 1, `newest event ${index}`, "2026-08-20 10:59:00"));
    const oldestEvents = [
      event("old-0", 1, "oldest event 0", "2026-08-20 09:59:00"),
      event("old-1", 2, "oldest event 1", "2026-08-20 09:59:01"),
      event("old-2", 0, "oldest event 2", "2026-08-20 09:59:02"),
    ];
    seedEventsSample(db, "conn-1", "2026-08-20T11:00:00.000Z", newestEvents);
    seedEventsSample(db, "conn-1", "2026-08-20T10:00:00.000Z", oldestEvents);
    const service = new EventsHistoryService(db);

    const page1 = service.query("conn-1", { limit: "10" });
    assert.deepEqual(page1.events.map((item) => item.identifier), newestEvents.map((item) => item.identifier));
    assert.ok(page1.nextCursor);

    const page2 = service.query("conn-1", { limit: "10", cursor: page1.nextCursor });
    assert.deepEqual(page2.events.map((item) => item.identifier), ["old-0", "old-1", "old-2"]);
    assert.equal(page2.nextCursor, null);
  } finally {
    db.close();
  }
});

test("events history resumes inside a partially emitted sample", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    const events = Array.from({ length: 12 }, (_, index) => event(`mid-${index}`, 1, `mid event ${index}`, "2026-08-20 09:59:00"));
    seedEventsSample(db, "conn-1", "2026-08-20T10:00:00.000Z", events);
    const service = new EventsHistoryService(db);

    const page1 = service.query("conn-1", { limit: "10" });
    assert.deepEqual(page1.events.map((item) => item.identifier), events.slice(0, 10).map((item) => item.identifier));
    assert.ok(page1.nextCursor);

    const page2 = service.query("conn-1", { limit: "10", cursor: page1.nextCursor });
    assert.deepEqual(page2.events.map((item) => item.identifier), ["mid-10", "mid-11"]);
    assert.equal(page2.nextCursor, null);

    // limit below the minimum clamps up to 10.
    const clamped = service.query("conn-1", { limit: "2" });
    assert.equal(clamped.events.length, 10);
    assert.ok(clamped.nextCursor);
  } finally {
    db.close();
  }
});

test("events history keeps sample insertion order for identical timestamps", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    seedEventsSample(db, "conn-1", "2026-08-20T10:00:00.000Z", [event("s-1", 1, "from s-1")], "s-1");
    seedEventsSample(db, "conn-1", "2026-08-20T10:00:00.000Z", [event("s-2", 1, "from s-2")], "s-2");
    const service = new EventsHistoryService(db);

    const page = service.query("conn-1", { limit: "10" });
    assert.deepEqual(page.events.map((item) => item.content), ["from s-2", "from s-1"]);

    const paged = service.query("conn-1", { limit: "10", cursor: Buffer.from(JSON.stringify({ t: "2026-08-20T10:00:00.000Z", id: "s-2", i: 0 })).toString("base64url") });
    assert.deepEqual(paged.events.map((item) => item.content), ["from s-1"]);
    assert.equal(paged.nextCursor, null);
  } finally {
    db.close();
  }
});

test("events history pagination continues across the sample scan bound", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    const base = Date.parse("2026-08-20T00:00:00.000Z");
    const total = 401;
    for (let index = 0; index < total; index += 1) {
      seedEventsSample(db, "conn-1", new Date(base + index * 1000).toISOString(), [
        event(`n-${index}`, 1, `bound event ${index}`),
      ]);
    }
    const service = new EventsHistoryService(db);

    const seen = [];
    let cursor;
    let pages = 0;
    while (pages < 10) {
      const page = service.query("conn-1", { limit: "200", cursor: cursor ?? null });
      seen.push(...page.events.map((item) => item.identifier));
      pages += 1;
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }

    assert.equal(seen.length, total);
    assert.deepEqual(seen, Array.from({ length: total }, (_, index) => `n-${total - 1 - index}`));
    assert.equal(new Set(seen).size, total, "pagination never repeats an event");
  } finally {
    db.close();
  }
});

test("events history skips corrupt rows and returns an empty page without data", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    const service = new EventsHistoryService(db);
    assert.deepEqual(service.query("conn-1"), { events: [], nextCursor: null });

    db.execute("INSERT INTO collector_samples(id, connection_id, kind, value_json, sampled_at) VALUES ('bad', 'conn-1', 'events', 'not-json', '2026-08-20T10:00:00.000Z')");
    seedEventsSample(db, "conn-1", "2026-08-20T11:00:00.000Z", [event("ok", 1, "healthy event")]);
    const page = service.query("conn-1");
    assert.deepEqual(page.events.map((item) => item.content), ["healthy event"]);
  } finally {
    db.close();
  }
});

test("events history rejects invalid cursors", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db, "conn-1");
    const service = new EventsHistoryService(db);
    for (const cursor of ["garbage", Buffer.from("[]", "utf8").toString("base64url"), Buffer.from(JSON.stringify({ t: "nope", id: "s", i: 0 }), "utf8").toString("base64url"), Buffer.from(JSON.stringify({ t: "2026-08-20T10:00:00.000Z", id: "", i: 0 }), "utf8").toString("base64url"), Buffer.from(JSON.stringify({ t: "2026-08-20T10:00:00.000Z", id: "s", i: -1 }), "utf8").toString("base64url")]) {
      assert.throws(() => service.query("conn-1", { cursor }), (error) => error?.code === "invalid_cursor");
    }
  } finally {
    db.close();
  }
});

async function startCore() {
  const dir = mkdtempSync(path.join(tmpdir(), "slc-events-history-"));
  const app = createCoreApp({
    databasePath: path.join(dir, "surge-console.db"),
    sessionIdleMs: 30 * 60_000,
    sessionAbsoluteMs: 12 * 60 * 60_000,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const address = app.address();
  assert.ok(address);
  return {
    app,
    dir,
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      app.server.close();
      await once(app.server, "close");
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function sessionCookie(response) {
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie);
  return setCookie.split(";", 1)[0];
}

test("events history API enforces session, registration and cursor validation", async () => {
  const core = await startCore();
  try {
    const unauthenticated = await fetch(`${core.baseUrl}/api/events-history?connectionId=c1`);
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error.code, "session_required");

    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    assert.equal(setup.status, 201);
    const cookie = sessionCookie(setup);

    const missingConnection = await fetch(`${core.baseUrl}/api/events-history`, { headers: { cookie } });
    assert.equal(missingConnection.status, 400);
    assert.equal((await missingConnection.json()).error.code, "connection_required");

    const unknownConnection = await fetch(`${core.baseUrl}/api/events-history?connectionId=nope`, { headers: { cookie } });
    assert.equal(unknownConnection.status, 404);
    assert.equal((await unknownConnection.json()).error.code, "connection_not_found");

    const create = await fetch(`${core.baseUrl}/api/connections`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Test Surge", protocol: "http", host: "192.168.50.10", port: 6171, platform: "tvos", apiKey: "test-key" }),
    });
    assert.equal(create.status, 201);
    const connection = await create.json();

    const invalidLevel = await fetch(`${core.baseUrl}/api/events-history?connectionId=${encodeURIComponent(connection.id)}&level=critical`, { headers: { cookie } });
    assert.equal(invalidLevel.status, 400);
    assert.equal((await invalidLevel.json()).error.code, "invalid_event_level");

    const invalidCursor = await fetch(`${core.baseUrl}/api/events-history?connectionId=${encodeURIComponent(connection.id)}&cursor=garbage`, { headers: { cookie } });
    assert.equal(invalidCursor.status, 400);
    assert.equal((await invalidCursor.json()).error.code, "invalid_cursor");

    const nowMs = Date.now();
    const newestAt = new Date(nowMs - 3_600_000).toISOString();
    const oldestAt = new Date(nowMs - 2 * 3_600_000).toISOString();
    const db = new AppDatabase(path.join(core.dir, "surge-console.db"));
    try {
      seedEventsSample(db, connection.id, oldestAt, [
        event("", 0, "System booted", "2026-08-20 09:59:01"),
        event("rule-1", 1, "High memory usage detected", "2026-08-20 09:59:02"),
      ]);
      seedEventsSample(db, connection.id, newestAt, [
        event("", 2, "Critical process crashed", "2026-08-20 10:58:00"),
      ]);
    } finally {
      db.close();
    }

    const list = await fetch(`${core.baseUrl}/api/events-history?connectionId=${encodeURIComponent(connection.id)}`, { headers: { cookie } });
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), {
      connectionId: connection.id,
      events: [
        { identifier: null, date: "2026-08-20 10:58:00", type: 2, level: "error", content: "Critical process crashed", sampledAt: newestAt },
        { identifier: null, date: "2026-08-20 09:59:01", type: 0, level: "info", content: "System booted", sampledAt: oldestAt },
        { identifier: "rule-1", date: "2026-08-20 09:59:02", type: 1, level: "warning", content: "High memory usage detected", sampledAt: oldestAt },
      ],
      nextCursor: null,
    });

    const filtered = await fetch(`${core.baseUrl}/api/events-history?connectionId=${encodeURIComponent(connection.id)}&level=warning&q=memory`, { headers: { cookie } });
    assert.equal(filtered.status, 200);
    const filteredPayload = await filtered.json();
    assert.equal(filteredPayload.events.length, 1);
    assert.equal(filteredPayload.events[0].identifier, "rule-1");
    assert.equal(filteredPayload.nextCursor, null);
  } finally {
    await core.close();
  }
});
