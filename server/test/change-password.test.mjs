import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";
import { AuthService } from "../dist/auth-service.js";
import { AppDatabase } from "../dist/database.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { decryptSecret, encryptSecret } from "../dist/security.js";
import { SessionStore } from "../dist/session-store.js";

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

async function postJson(baseUrl, path, body, cookie) {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}

test("change-password verifies the current PIN and keeps existing sessions valid", async () => {
  const core = await startCore();
  try {
    const anonymous = await postJson(core.baseUrl, "/api/auth/change-password", { currentPassword: "4829", newPassword: "1357" });
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, "session_required");

    const setup = await postJson(core.baseUrl, "/api/auth/setup", { password: "4829", confirmPassword: "4829" });
    assert.equal(setup.status, 201);
    const cookie = sessionCookie(setup);

    // The new PIN follows the exact setup policy (4 digits).
    for (const newPassword of ["123", "12345", "abcd"]) {
      const weak = await postJson(core.baseUrl, "/api/auth/change-password", { currentPassword: "4829", newPassword }, cookie);
      assert.equal(weak.status, 400);
      assert.equal((await weak.json()).error.code, "pin_format");
    }

    // Wrong current PIN uses the same error code as unlock.
    const wrong = await postJson(core.baseUrl, "/api/auth/change-password", { currentPassword: "0000", newPassword: "1357" }, cookie);
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).error.code, "invalid_password");

    const change = await postJson(core.baseUrl, "/api/auth/change-password", { currentPassword: "4829", newPassword: "1357" }, cookie);
    assert.equal(change.status, 200);
    assert.deepEqual(await change.json(), { ok: true });

    // DEK unchanged: the pre-change session stays authenticated.
    const state = await fetch(`${core.baseUrl}/api/auth/state`, { headers: { cookie } });
    assert.equal((await state.json()).authenticated, true);

    // Verifier rotated: after lock the old PIN fails, the new PIN unlocks.
    const lock = await fetch(`${core.baseUrl}/api/auth/lock`, { method: "POST", headers: { cookie } });
    assert.equal(lock.status, 200);
    const oldUnlock = await postJson(core.baseUrl, "/api/auth/unlock", { password: "4829" });
    assert.equal(oldUnlock.status, 401);
    assert.equal((await oldUnlock.json()).error.code, "invalid_password");
    const newUnlock = await postJson(core.baseUrl, "/api/auth/unlock", { password: "1357" });
    assert.equal(newUnlock.status, 200);
  } finally {
    await core.close();
  }
});

test("a wrong current PIN consumes the shared unlock rate-limit budget", async () => {
  const core = await startCore();
  try {
    const setup = await postJson(core.baseUrl, "/api/auth/setup", { password: "4829", confirmPassword: "4829" });
    assert.equal(setup.status, 201);
    const cookie = sessionCookie(setup);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await postJson(core.baseUrl, "/api/auth/change-password", { currentPassword: "0000", newPassword: "1357" }, cookie);
      assert.equal(response.status, 401);
    }
    const blocked = await postJson(core.baseUrl, "/api/auth/change-password", { currentPassword: "0000", newPassword: "1357" }, cookie);
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).error.code, "too_many_attempts");
    assert.ok(blocked.headers.get("retry-after"));
  } finally {
    await core.close();
  }
});

test("the DEK survives a PIN change: secrets and the runtime lease stay valid", async () => {
  const database = new AppDatabase(":memory:");
  const sessions = new SessionStore(60_000, 60_000);
  const vault = new RuntimeVault();
  const auth = new AuthService(database, sessions, vault);
  try {
    const boot = await auth.setup("4829", "4829");
    const leaseKey = vault.getKey();
    const sealed = encryptSecret("bark://example/token-value", leaseKey);
    leaseKey.fill(0);

    await auth.changePassword("4829", "1357");

    // Runtime lease untouched; the pre-change ciphertext still decrypts.
    const afterKey = vault.getKey();
    assert.equal(decryptSecret(sealed, afterKey), "bark://example/token-value");
    afterKey.fill(0);

    // Pre-change session record still resolves (DEK unchanged).
    assert.ok(sessions.get(boot.token));

    // Verifier rotated: old PIN rejected after lock, new PIN unlocks.
    auth.lock();
    await assert.rejects(auth.unlock("4829"), (error) => error?.code === "invalid_password");
    assert.ok((await auth.unlock("1357")).token);

    // Restart simulation: the persisted salt/verifier/envelope accept the new PIN.
    const reopened = new AuthService(database, new SessionStore(60_000, 60_000), new RuntimeVault());
    assert.equal(reopened.isInitialized(), true);
    assert.ok((await reopened.unlock("1357")).token);
  } finally {
    auth.lock();
    database.close();
  }
});
