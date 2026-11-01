import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";

async function startCore() {
  const dir = mkdtempSync(path.join(tmpdir(), "slc-backup-dl-"));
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

test("backup download streams the exact backup file with attachment headers", async () => {
  const core = await startCore();
  try {
    const unauthenticated = await fetch(`${core.baseUrl}/api/automation/backups/x/download`);
    assert.equal(unauthenticated.status, 401);
    assert.equal((await unauthenticated.json()).error.code, "session_required");

    const cookie = await setupAndCookie(core.baseUrl);
    const created = await fetch(`${core.baseUrl}/api/backups`, { method: "POST", headers: { cookie } });
    assert.equal(created.status, 201);
    const backup = await created.json();

    const download = await fetch(`${core.baseUrl}/api/automation/backups/${backup.id}/download`, { headers: { cookie } });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-type"), "application/octet-stream");
    assert.equal(download.headers.get("content-disposition"), `attachment; filename="${backup.id}"`);
    assert.equal(download.headers.get("x-content-type-options"), "nosniff");
    assert.equal(download.headers.get("cache-control"), "no-store");

    const body = Buffer.from(await download.arrayBuffer());
    const onDisk = readFileSync(path.join(core.dir, "backups", backup.id));
    assert.equal(Number(download.headers.get("content-length")), onDisk.length);
    assert.ok(body.equals(onDisk), "downloaded bytes must equal the backup file on disk");
  } finally {
    await core.close();
  }
});

test("backup download rejects unknown ids and traversal attempts", async () => {
  const core = await startCore();
  try {
    const cookie = await setupAndCookie(core.baseUrl);

    const unknown = await fetch(
      `${core.baseUrl}/api/automation/backups/surge-console-20240101T000000Z-manual-00000000.db/download`,
      { headers: { cookie } },
    );
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error.code, "backup_not_found");

    const traversal = await fetch(
      `${core.baseUrl}/api/automation/backups/${encodeURIComponent("../surge-console.db")}/download`,
      { headers: { cookie } },
    );
    assert.equal(traversal.status, 400);
    assert.equal((await traversal.json()).error.code, "invalid_backup_id");

    const backslash = await fetch(
      `${core.baseUrl}/api/automation/backups/${encodeURIComponent("a\\b.db")}/download`,
      { headers: { cookie } },
    );
    assert.equal(backslash.status, 400);
    assert.equal((await backslash.json()).error.code, "invalid_backup_id");
  } finally {
    await core.close();
  }
});
