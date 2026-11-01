import assert from "node:assert/strict";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";

// fetch() pins the Host header to the URL, so these tests use raw http.request
// to control the Host header a DNS-rebinding attack would send.
function rawGet(url, host) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, { headers: { host } }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

async function startCore(options = {}) {
  const app = createCoreApp({
    databasePath: ":memory:",
    sessionIdleMs: 30 * 60_000,
    sessionAbsoluteMs: 12 * 60 * 60_000,
    ...options,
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

test("SLC_ALLOWED_HOST allowlist rejects mismatched Host headers with 403", async () => {
  const core = await startCore({ allowedHosts: ["console.local"] });
  try {
    const rejected = await rawGet(`${core.baseUrl}/api/health`, "attacker.example");
    assert.equal(rejected.status, 403);
    assert.equal(JSON.parse(rejected.body).error.code, "host_not_allowed");

    const allowed = await rawGet(`${core.baseUrl}/api/health`, "console.local");
    assert.equal(allowed.status, 200);
    assert.equal(JSON.parse(allowed.body).database, "ok");

    const caseInsensitive = await rawGet(`${core.baseUrl}/api/health`, "Console.LOCAL");
    assert.equal(caseInsensitive.status, 200);
  } finally {
    await core.close();
  }
});

test("without SLC_ALLOWED_HOST any Host header is accepted (default behavior unchanged)", async () => {
  const core = await startCore();
  try {
    const response = await rawGet(`${core.baseUrl}/api/health`, "anything.example");
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).database, "ok");
  } finally {
    await core.close();
  }
});
