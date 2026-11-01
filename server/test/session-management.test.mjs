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

function sessionCookie(response) {
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie);
  return setCookie.split(";", 1)[0];
}

async function listSessions(baseUrl, cookie) {
  const response = await fetch(`${baseUrl}/api/auth/sessions`, { headers: { cookie } });
  assert.equal(response.status, 200);
  return response.json();
}

test("session list exposes only public fields and never the secret token", async () => {
  const core = await startCore();
  try {
    const anonymous = await fetch(`${core.baseUrl}/api/auth/sessions`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, "session_required");

    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    assert.equal(setup.status, 201);
    const cookie1 = sessionCookie(setup);
    const token1 = cookie1.split("=")[1];

    const unlock = await fetch(`${core.baseUrl}/api/auth/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829" }),
    });
    assert.equal(unlock.status, 200);
    const cookie2 = sessionCookie(unlock);
    const token2 = cookie2.split("=")[1];

    const body = await listSessions(core.baseUrl, cookie1);
    assert.equal(body.sessions.length, 2);
    assert.equal(body.sessions.filter((session) => session.current).length, 1, "exactly one session is current");
    assert.ok(body.sessions.some((session) => session.current), "the requesting session is marked current");

    for (const session of body.sessions) {
      assert.deepEqual(Object.keys(session).sort(), ["createdAt", "current", "ip", "lastSeenAt", "sid"]);
      assert.match(session.sid, /^[a-f0-9]{16}$/);
      assert.equal(session.ip, "127.0.0.1");
      assert.ok(!Number.isNaN(Date.parse(session.createdAt)));
      assert.ok(!Number.isNaN(Date.parse(session.lastSeenAt)));
    }

    // The secret token must never appear anywhere in the payload.
    const serialized = JSON.stringify(body);
    assert.ok(!serialized.includes(token1));
    assert.ok(!serialized.includes(token2));
  } finally {
    await core.close();
  }
});

test("revoking a session invalidates it; unknown sids return 404; own revoke is allowed", async () => {
  const core = await startCore();
  try {
    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    const cookie1 = sessionCookie(setup);
    const unlock = async () => sessionCookie(await fetch(`${core.baseUrl}/api/auth/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829" }),
    }));
    const cookie2 = await unlock();
    const cookie3 = await unlock();

    // Identify cookie2's session through its own current marker.
    const fromSession2 = await listSessions(core.baseUrl, cookie2);
    const sid2 = fromSession2.sessions.find((session) => session.current).sid;
    assert.ok(sid2);

    const revoke = await fetch(`${core.baseUrl}/api/auth/sessions/${sid2}`, { method: "DELETE", headers: { cookie: cookie1 } });
    assert.equal(revoke.status, 200);
    assert.deepEqual(await revoke.json(), { ok: true });

    const revokedCheck = await fetch(`${core.baseUrl}/api/auth/state`, { headers: { cookie: cookie2 } });
    assert.equal((await revokedCheck.json()).authenticated, false);
    const revokedApi = await fetch(`${core.baseUrl}/api/auth/sessions`, { headers: { cookie: cookie2 } });
    assert.equal(revokedApi.status, 401);

    const remaining = await listSessions(core.baseUrl, cookie1);
    assert.equal(remaining.sessions.length, 2);

    const unknown = await fetch(`${core.baseUrl}/api/auth/sessions/deadbeefdeadbeef`, { method: "DELETE", headers: { cookie: cookie1 } });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error.code, "session_not_found");

    // Revoking the requesting session behaves like an immediate personal lockout.
    const current = (await listSessions(core.baseUrl, cookie1)).sessions.find((session) => session.current);
    const selfRevoke = await fetch(`${core.baseUrl}/api/auth/sessions/${current.sid}`, { method: "DELETE", headers: { cookie: cookie1 } });
    assert.equal(selfRevoke.status, 200);
    const cleared = selfRevoke.headers.get("set-cookie");
    assert.ok(cleared && /Max-Age=0/.test(cleared), "the dead session cookie is cleared");
    assert.equal((await (await fetch(`${core.baseUrl}/api/auth/state`, { headers: { cookie: cookie1 } })).json()).authenticated, false);
    // Other sessions are unaffected by a single-session revoke.
    assert.equal((await (await fetch(`${core.baseUrl}/api/auth/state`, { headers: { cookie: cookie3 } })).json()).authenticated, true);
  } finally {
    await core.close();
  }
});
