import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";
import { AppDatabase } from "../dist/database.js";
import { queryNodeLatencyHistory } from "../dist/node-quality-collector.js";

function sampleJson(name, key, reachable, latencyMs) {
  return JSON.stringify({
    version: 1,
    measuredAt: new Date().toISOString(),
    degraded: false,
    nodes: [
      { key, name, groups: ["Proxy"], reachable, latencyMs },
      { key: "line:other", name: "JP-01", groups: ["Proxy"], reachable: true, latencyMs: 80 },
    ],
  });
}

test("queryNodeLatencyHistory extracts the ASC series for one node by name or key", () => {
  const db = new AppDatabase(":memory:");
  try {
    db.execute(
      "INSERT INTO connections(id, name, protocol, host, port, secret_id, created_at, updated_at) VALUES ('conn-1', 'Apple TV', 'http', '192.168.50.10', 6171, NULL, ?, ?)",
      new Date().toISOString(), new Date().toISOString(),
    );
    const base = Date.now();
    for (let i = 0; i < 5; i++) {
      const reachable = i % 2 === 0;
      db.execute(
        "INSERT INTO collector_samples(id, connection_id, kind, value_json, sampled_at) VALUES (?, 'conn-1', 'node-quality', ?, ?)",
        `sample-${i}`,
        sampleJson("HK-01", "line:hk", reachable, reachable ? 40 + i : null),
        new Date(base + i * 1_000).toISOString(),
      );
    }

    const byName = queryNodeLatencyHistory(db, "conn-1", "HK-01", 100);
    assert.equal(byName.connectionId, "conn-1");
    assert.equal(byName.node, "HK-01");
    assert.equal(byName.points.length, 5);
    assert.equal(byName.points[0].latencyMs, 40, "oldest first");
    assert.equal(byName.points[1].latencyMs, null, "unreachable sample keeps latencyMs null");
    assert.equal(byName.points[4].latencyMs, 44, "newest last");
    assert.ok(byName.points.every((point, index) => index === 0 || point.sampledAt >= byName.points[index - 1].sampledAt));

    const byKey = queryNodeLatencyHistory(db, "conn-1", "line:hk", 100);
    assert.deepEqual(byKey.points, byName.points, "key lookup matches the same series");

    assert.deepEqual(queryNodeLatencyHistory(db, "conn-1", "Unknown", 100).points, [], "unknown node → empty points");
    assert.deepEqual(queryNodeLatencyHistory(db, "conn-1", "", 100).points, [], "absent node → empty points");
    assert.equal(queryNodeLatencyHistory(db, "conn-1", "HK-01", 5).points.length, 5, "limit clamped to available samples");
  } finally {
    db.close();
  }
});

test("node quality history API requires a session, 404s unknown connections and clamps limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "slc-nq-history-"));
  const databasePath = join(dir, "surge-console.db");
  const app = createCoreApp({
    databasePath,
    sessionIdleMs: 30 * 60_000,
    sessionAbsoluteMs: 12 * 60 * 60_000,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const baseUrl = `http://127.0.0.1:${app.address().port}`;
  try {
    const anonymous = await fetch(`${baseUrl}/api/node-quality/history?connectionId=x&node=y`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, "session_required");

    const setup = await fetch(`${baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];
    const connection = await (await fetch(`${baseUrl}/api/connections`, {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, apiKey: "k" }),
    })).json();

    const unknownConnection = await fetch(`${baseUrl}/api/node-quality/history?connectionId=conn-nope&node=HK-01`, { headers: { cookie } });
    assert.equal(unknownConnection.status, 404);
    assert.equal((await unknownConnection.json()).error.code, "connection_not_found");

    // Seed 15 samples from a second connection (WAL allows concurrent access).
    const seeder = new DatabaseSync(databasePath);
    seeder.exec("PRAGMA busy_timeout = 5000;");
    const base = Date.now();
    for (let i = 0; i < 15; i++) {
      const reachable = i % 3 !== 0;
      seeder.prepare("INSERT INTO collector_samples(id, connection_id, kind, value_json, sampled_at) VALUES (?, ?, 'node-quality', ?, ?)")
        .run(`sample-${i}`, connection.id, sampleJson("HK-01", "line:hk", reachable, reachable ? 30 + i : null), new Date(base + i * 1_000).toISOString());
    }
    seeder.close();

    const clamped = await (await fetch(`${baseUrl}/api/node-quality/history?connectionId=${connection.id}&node=HK-01&limit=5`, { headers: { cookie } })).json();
    assert.equal(clamped.points.length, 10, "limit 5 clamps up to the minimum of 10");
    assert.equal(clamped.points[0].latencyMs, 35, "the oldest of the ten newest samples (i=5) leads");
    assert.equal(clamped.points[clamped.points.length - 1].latencyMs, 44, "newest sample (i=14) is last");
    assert.ok(clamped.points.every((point, index) => index === 0 || point.sampledAt >= clamped.points[index - 1].sampledAt), "ASC order");

    const byKey = await (await fetch(`${baseUrl}/api/node-quality/history?connectionId=${connection.id}&node=line:hk`, { headers: { cookie } })).json();
    assert.equal(byKey.points.length, 15, "default limit (100) returns every sample, matched by key");

    const unknownNode = await (await fetch(`${baseUrl}/api/node-quality/history?connectionId=${connection.id}&node=Ghost`, { headers: { cookie } })).json();
    assert.deepEqual(unknownNode.points, [], "unknown node is a 200 with empty points");

    const noNode = await (await fetch(`${baseUrl}/api/node-quality/history?connectionId=${connection.id}`, { headers: { cookie } })).json();
    assert.deepEqual(noNode.points, []);
  } finally {
    app.server.close();
    await once(app.server, "close");
    rmSync(dir, { recursive: true, force: true });
  }
});
