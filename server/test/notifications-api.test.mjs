import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";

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

test("notification routes require a session and validate channel/rule payloads", async () => {
  const core = await startCore();
  try {
    const channels = await fetch(`${core.baseUrl}/api/notifications/channels`);
    assert.equal(channels.status, 401);
    assert.equal((await channels.json()).error.code, "session_required");

    const history = await fetch(`${core.baseUrl}/api/notifications/history`);
    assert.equal(history.status, 401);
    assert.equal((await history.json()).error.code, "session_required");

    const rules = await fetch(`${core.baseUrl}/api/notifications/rules`);
    assert.equal(rules.status, 401);
    assert.equal((await rules.json()).error.code, "session_required");

    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];
    const post = (path, body) => fetch(`${core.baseUrl}${path}`, {
      method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body),
    });

    const emptyName = await post("/api/notifications/channels", { name: "", endpoint: "http://192.0.2.10:9/device-key" });
    assert.equal(emptyName.status, 400);
    const emptyNameBody = await emptyName.json();
    assert.equal(emptyNameBody.error.code, "invalid_channel");
    assert.ok(emptyNameBody.error.message.length > 0);

    const badEndpoint = await post("/api/notifications/channels", { name: "Bark", endpoint: "not-a-url" });
    assert.equal(badEndpoint.status, 400);
    assert.equal((await badEndpoint.json()).error.code, "invalid_bark_endpoint");

    const created = await post("/api/notifications/channels", { name: "Bark", endpoint: "http://192.0.2.10:9/device-key" });
    assert.equal(created.status, 201);
    const channel = await created.json();
    assert.equal(channel.configured, true);
    assert.equal(channel.provider, "bark");

    const ruleList = await (await fetch(`${core.baseUrl}/api/notifications/rules`, { headers: { cookie } })).json();
    assert.ok(Array.isArray(ruleList) && ruleList.length > 0);

    const badRule = await fetch(`${core.baseUrl}/api/notifications/rules/${ruleList[0].id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ cooldownSeconds: -5 }),
    });
    assert.equal(badRule.status, 400);
    assert.equal((await badRule.json()).error.code, "invalid_rule");

    const historyList = await (await fetch(`${core.baseUrl}/api/notifications/history`, { headers: { cookie } })).json();
    assert.deepEqual(historyList, { history: [], counts: { sent: 0, error: 0, suppressed: 0 } });
  } finally {
    await core.close();
  }
});
