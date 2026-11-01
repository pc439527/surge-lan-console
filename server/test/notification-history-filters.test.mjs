import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";
import { AppDatabase } from "../dist/database.js";
import { EventBus } from "../dist/event-bus.js";
import { NotificationService } from "../dist/notification-service.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { SecretVault } from "../dist/secret-vault.js";

const KEY = Buffer.alloc(32, 7);
const DAY = 86_400_000;

function createService() {
  const db = new AppDatabase(":memory:");
  const runtime = new RuntimeVault();
  runtime.unlock(KEY);
  const service = new NotificationService(db, new SecretVault(db), runtime, new EventBus());
  return { db, service };
}

function seedHistory(db, id, eventType, status, ageMs) {
  db.execute(
    "INSERT INTO notification_history(id, channel_id, event_type, fingerprint, title, body, status, error_message, created_at) VALUES (?, NULL, ?, 'fp', 't', 'b', ?, NULL, ?)",
    id, eventType, status, new Date(Date.now() - ageMs).toISOString(),
  );
}

test("listHistory filters by status and event type with a clamped limit", () => {
  const h = createService();
  try {
    seedHistory(h.db, "h1", "event-error", "sent", 1 * DAY);
    seedHistory(h.db, "h2", "event-error", "sent", 40 * DAY);
    seedHistory(h.db, "h3", "device-offline", "error", 2 * DAY);
    seedHistory(h.db, "h4", "daily-digest", "suppressed", 3 * DAY);

    const all = h.service.listHistory();
    assert.equal(all.history.length, 4, "default limit 20 returns everything");
    assert.deepEqual(all.counts, { sent: 1, error: 1, suppressed: 1 }, "30-day counts exclude the 40-day row");

    const sentOnly = h.service.listHistory({ status: "sent" });
    assert.deepEqual(sentOnly.history.map((item) => item.id), ["h1", "h2"], "list filters ignore age; only the counts window is 30 days");
    assert.deepEqual(sentOnly.counts, { sent: 1, error: 1, suppressed: 1 }, "counts ignore the status filter");

    const errorEvents = h.service.listHistory({ eventType: "event-error" });
    assert.deepEqual(errorEvents.history.map((item) => item.id), ["h1", "h2"], "newest first");

    const combined = h.service.listHistory({ status: "sent", eventType: "event-error" });
    assert.deepEqual(combined.history.map((item) => item.id), ["h1", "h2"]);

    assert.equal(h.service.listHistory({ limit: 1 }).history.length, 1, "limit applied");
    assert.equal(h.service.listHistory({ limit: 0 }).history.length, 1, "limit clamped up to 1");
    assert.equal(h.service.listHistory({ limit: 100_000 }).history.length, 4, "limit clamped down to 200");
    assert.equal(h.service.listHistory({ status: "bogus" }).history.length, 4, "unknown status is ignored");
  } finally {
    h.service.close();
    h.db.close();
  }
});

test("history counts stay stable across filters via the API", async () => {
  const app = createCoreApp({
    databasePath: ":memory:",
    sessionIdleMs: 30 * 60_000,
    sessionAbsoluteMs: 12 * 60 * 60_000,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const baseUrl = `http://127.0.0.1:${app.address().port}`;
  try {
    const setup = await fetch(`${baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];

    const empty = await (await fetch(`${baseUrl}/api/notifications/history`, { headers: { cookie } })).json();
    assert.deepEqual(empty, { history: [], counts: { sent: 0, error: 0, suppressed: 0 } });

    const filtered = await fetch(`${baseUrl}/api/notifications/history?status=error&eventType=daily-digest&limit=999`, { headers: { cookie } });
    assert.equal(filtered.status, 200);
    assert.deepEqual(await filtered.json(), { history: [], counts: { sent: 0, error: 0, suppressed: 0 } });
  } finally {
    app.server.close();
    await once(app.server, "close");
  }
});
