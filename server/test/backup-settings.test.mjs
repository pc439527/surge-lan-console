import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";

async function startCore() {
  const dir = mkdtempSync(path.join(tmpdir(), "slc-backup-set-"));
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

async function setupAndCookie(baseUrl) {
  const setup = await fetch(`${baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
  });
  assert.equal(setup.status, 201);
  return sessionCookie(setup);
}

test("backup settings default to 30 and reject out-of-bounds values", async () => {
  const core = await startCore();
  try {
    const unauthenticated = await fetch(`${core.baseUrl}/api/automation/backups/settings`);
    assert.equal(unauthenticated.status, 401);

    const cookie = await setupAndCookie(core.baseUrl);

    const defaults = await fetch(`${core.baseUrl}/api/automation/backups/settings`, { headers: { cookie } });
    assert.equal(defaults.status, 200);
    assert.deepEqual(await defaults.json(), { maxBackups: 30 });

    for (const maxBackups of [2, 101, 2.5, "5", null]) {
      const rejected = await fetch(`${core.baseUrl}/api/automation/backups/settings`, {
        method: "PUT",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ maxBackups }),
      });
      assert.equal(rejected.status, 400, `maxBackups=${String(maxBackups)} must be rejected`);
      assert.equal((await rejected.json()).error.code, "invalid_backup_settings");
    }

    const updated = await fetch(`${core.baseUrl}/api/automation/backups/settings`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ maxBackups: 3 }),
    });
    assert.equal(updated.status, 200);
    assert.deepEqual(await updated.json(), { maxBackups: 3 });

    const reread = await fetch(`${core.baseUrl}/api/automation/backups/settings`, { headers: { cookie } });
    assert.deepEqual(await reread.json(), { maxBackups: 3 });
  } finally {
    await core.close();
  }
});

test("the configured max backup count prunes the oldest backups on create", async () => {
  const core = await startCore();
  try {
    const cookie = await setupAndCookie(core.baseUrl);
    const put = await fetch(`${core.baseUrl}/api/automation/backups/settings`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ maxBackups: 3 }),
    });
    assert.equal(put.status, 200);

    const ids = [];
    for (let i = 0; i < 4; i += 1) {
      const created = await fetch(`${core.baseUrl}/api/backups`, { method: "POST", headers: { cookie } });
      assert.equal(created.status, 201);
      ids.push((await created.json()).id);
    }

    const list = await (await fetch(`${core.baseUrl}/api/backups`, { headers: { cookie } })).json();
    assert.equal(list.length, 3, "only maxBackups files survive");
    assert.ok(list.some((backup) => backup.id === ids[3]), "the newest backup is kept");
    assert.ok(!list.some((backup) => backup.id === ids[0]), "the oldest backup is pruned");
  } finally {
    await core.close();
  }
});
