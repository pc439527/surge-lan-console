import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";

async function startCore() {
  const app = createCoreApp({ databasePath: ":memory:", sessionIdleMs: 30 * 60_000, sessionAbsoluteMs: 12 * 60 * 60_000 });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const address = app.address();
  assert.ok(address);
  return { app, baseUrl: `http://127.0.0.1:${address.port}`, async close() { app.server.close(); await once(app.server, "close"); } };
}

function cookie(response) {
  const value = response.headers.get("set-cookie");
  assert.ok(value);
  return value.split(";", 1)[0];
}

test("policy traffic analytics requires session and accepts 30d range", async () => {
  const core = await startCore();
  try {
    const unauth = await fetch(`${core.baseUrl}/api/analytics/policy-traffic?connectionId=c1&range=24h`);
    assert.equal(unauth.status, 401);

    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    const session = cookie(setup);
    const create = await fetch(`${core.baseUrl}/api/connections`, {
      method: "POST", headers: { cookie: session, "content-type": "application/json" },
      body: JSON.stringify({ name: "Test", protocol: "http", host: "192.168.50.10", port: 6171, platform: "tvos", apiKey: "key" }),
    });
    const connection = await create.json();

    const response = await fetch(`${core.baseUrl}/api/analytics/policy-traffic?connectionId=${encodeURIComponent(connection.id)}&range=30d`, { headers: { cookie: session } });
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.connectionId, connection.id);
    assert.equal(payload.range, "30d");
    assert.deepEqual(payload.policies, []);
    // Phase 16 P2: the /v1/metrics capability rides this response so the page
    // can render "不支持 / N/A" instead of "暂无 Policy Traffic".
    assert.deepEqual(payload.capability, { endpoint: "/v1/metrics", status: "unknown", httpStatus: null, probedAt: null, retryAt: null });
  } finally {
    await core.close();
  }
});
