import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";
import { AppDatabase } from "../dist/database.js";
import { ConnectionService } from "../dist/connection-service.js";
import { MAX_BYTES_PER_DAY, parseTrafficThresholdInput, TrafficThresholdService } from "../dist/traffic-threshold.js";
import { SecretVault } from "../dist/secret-vault.js";

const KEY = Buffer.alloc(32, 7);
const NOW = Date.UTC(2026, 7, 25, 12, 0, 0);

// ── Input validation

test("traffic threshold input must be a positive integer within 1 PB", () => {
  assert.equal(parseTrafficThresholdInput(null), null);
  assert.equal(parseTrafficThresholdInput(undefined), null);
  assert.equal(parseTrafficThresholdInput(1024), 1024);
  assert.equal(parseTrafficThresholdInput(MAX_BYTES_PER_DAY), MAX_BYTES_PER_DAY);
  assert.throws(() => parseTrafficThresholdInput(0), /invalid_traffic_threshold|正整数/);
  assert.throws(() => parseTrafficThresholdInput(-5), (error) => error.code === "invalid_traffic_threshold");
  assert.throws(() => parseTrafficThresholdInput(1.5), (error) => error.code === "invalid_traffic_threshold");
  assert.throws(() => parseTrafficThresholdInput(MAX_BYTES_PER_DAY + 1), (error) => error.code === "invalid_traffic_threshold");
  assert.throws(() => parseTrafficThresholdInput("1024"), (error) => error.code === "invalid_traffic_threshold");
});

// ── Settings store

function createStore() {
  const db = new AppDatabase(":memory:");
  const vault = new SecretVault(db);
  const connections = new ConnectionService(db, vault);
  const connection = connections.create({ name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, apiKey: "k" }, KEY);
  const published = [];
  const thresholds = new TrafficThresholdService(db, { publish: (event) => published.push(event) }, () => NOW);
  return { db, connections, connection, thresholds, published };
}

test("threshold settings persist per connection and clear on null", () => {
  const h = createStore();
  try {
    assert.deepEqual(h.thresholds.list(), []);
    h.thresholds.set(h.connection.id, 500 * 1024 * 1024);
    assert.deepEqual(h.thresholds.list(), [{ connectionId: h.connection.id, bytesPerDay: 500 * 1024 * 1024 }]);
    h.thresholds.set(h.connection.id, null);
    assert.deepEqual(h.thresholds.list(), []);
  } finally {
    h.db.close();
  }
});

// ── Evaluation against hourly rollups

function seedHourlyRollup(db, connectionId, bucketStartIso, uploadDelta, downloadDelta) {
  db.execute(`
    INSERT INTO traffic_rollups(
      connection_id, bucket_seconds, bucket_start, sample_count,
      avg_upload_rate, avg_download_rate, max_upload_rate, max_download_rate,
      upload_bytes_delta, download_bytes_delta, updated_at
    ) VALUES (?, 3600, ?, 1, 0, 0, 0, 0, ?, ?, ?)
  `, connectionId, bucketStartIso, uploadDelta, downloadDelta, new Date(NOW).toISOString());
}

test("evaluate publishes one stateful alert above the threshold and recovery below it", () => {
  const h = createStore();
  try {
    const hour = 3_600_000;
    seedHourlyRollup(h.db, h.connection.id, new Date(NOW - 1 * hour).toISOString(), 300, 400);
    seedHourlyRollup(h.db, h.connection.id, new Date(NOW - 2 * hour).toISOString(), 300, 400);
    // Outside the 24h window — must not count.
    seedHourlyRollup(h.db, h.connection.id, new Date(NOW - 48 * hour).toISOString(), 999, 999);
    h.thresholds.set(h.connection.id, 2048);

    // 1400 bytes total < 2048 → recovery-style publish (no Active yet → engine drops it).
    h.thresholds.evaluate(h.connection.id, "Apple TV");
    assert.equal(h.published.length, 1);
    assert.equal(h.published[0].type, "traffic-threshold");
    assert.equal(h.published[0].recovery, true);
    assert.equal(h.published[0].fingerprint, `traffic-threshold:${h.connection.id}`);

    // 1 KB more inside the window → 2424 >= 2048 → alert.
    seedHourlyRollup(h.db, h.connection.id, new Date(NOW - 3 * hour).toISOString(), 600, 424);
    h.thresholds.evaluate(h.connection.id, "Apple TV");
    assert.equal(h.published.length, 2);
    assert.equal(h.published[1].severity, "warning");
    assert.equal(h.published[1].recovery, undefined);
    assert.match(h.published[1].body, /2\.4 KB/);
    assert.match(h.published[1].body, /2\.0 KB/);
  } finally {
    h.db.close();
  }
});

test("evaluate is a no-op for connections without a threshold", () => {
  const h = createStore();
  try {
    seedHourlyRollup(h.db, h.connection.id, new Date(NOW - 3_600_000).toISOString(), 999, 999);
    h.thresholds.evaluate(h.connection.id, "Apple TV");
    assert.equal(h.published.length, 0);
  } finally {
    h.db.close();
  }
});

// ── API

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

test("traffic threshold API validates payload and scopes per connection", async () => {
  const core = await startCore();
  try {
    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];
    const connection = await (await fetch(`${core.baseUrl}/api/connections`, {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, apiKey: "k" }),
    })).json();
    const put = (body) => fetch(`${core.baseUrl}/api/traffic-thresholds`, {
      method: "PUT", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });

    const anonymous = await fetch(`${core.baseUrl}/api/traffic-thresholds`);
    assert.equal(anonymous.status, 401);

    const empty = await (await fetch(`${core.baseUrl}/api/traffic-thresholds`, { headers: { cookie } })).json();
    assert.deepEqual(empty, { thresholds: [] });

    const created = await put({ connectionId: connection.id, bytesPerDay: 1024 ** 3 });
    assert.equal(created.status, 200);
    assert.deepEqual(await created.json(), { thresholds: [{ connectionId: connection.id, bytesPerDay: 1024 ** 3 }] });

    const missingConnection = await put({ bytesPerDay: 100 });
    assert.equal(missingConnection.status, 400);
    assert.equal((await missingConnection.json()).error.code, "connection_required");

    const unknown = await put({ connectionId: "conn-nope", bytesPerDay: 100 });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error.code, "connection_not_found");

    for (const invalid of [0, -1, 1.5, MAX_BYTES_PER_DAY + 1, "big"]) {
      const rejected = await put({ connectionId: connection.id, bytesPerDay: invalid });
      assert.equal(rejected.status, 400, `bytesPerDay ${invalid} rejected`);
      assert.equal((await rejected.json()).error.code, "invalid_traffic_threshold");
    }

    const cleared = await put({ connectionId: connection.id, bytesPerDay: null });
    assert.equal(cleared.status, 200);
    assert.deepEqual(await cleared.json(), { thresholds: [] });
  } finally {
    await core.close();
  }
});
