import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import os from "node:os";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";

const PASSWORD = "4829";
const VAULT_KEY = "vault-surge-key-123";
const FORGED_KEY = "forged-browser-key";

const LAN_IP = privateLanIp();
const SKIP_NO_LAN = LAN_IP === null ? "no private LAN IPv4 available for the fake device" : false;

// The fake device must live on an address the transport's LAN policy accepts
// (loopback is rejected), so bind it to a real private LAN IPv4 of this host.
function privateLanIp() {
  for (const interfaces of Object.values(os.networkInterfaces())) {
    for (const entry of interfaces ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      const [a, b] = entry.address.split(".").map(Number);
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return entry.address;
    }
  }
  return null;
}

function makeFakeSurge() {
  const seen = [];
  const server = createHttpServer((request, response) => {
    request.resume();
    request.on("end", () => {
      seen.push({
        method: request.method,
        url: request.url,
        xKey: typeof request.headers["x-key"] === "string" ? request.headers["x-key"] : null,
        rawHeaders: JSON.stringify(request.headers),
      });
      if (request.url === "/v1/huge") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(Buffer.alloc(9 * 1024 * 1024, 0x61));
        return;
      }
      if (request.url === "/v1/evil-html") {
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end("<html>hijacked</html>");
        return;
      }
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true, url: request.url, method: request.method }));
    });
  });
  return { server, seen };
}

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

async function setupAndRegister(core, host, port, apiKey) {
  const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: PASSWORD, confirmPassword: PASSWORD }),
  });
  assert.equal(setup.status, 201);
  const cookie = setup.headers.get("set-cookie").split(";", 1)[0];
  const created = await fetch(`${core.baseUrl}/api/connections`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name: "Fake Surge", protocol: "http", host, port, platform: "ios", apiKey }),
  });
  assert.equal(created.status, 201);
  return { cookie, connection: await created.json() };
}

test("surge proxy route requires a session, a registered connection and a /v1 path", async () => {
  const core = await startCore();
  try {
    const anonymous = await fetch(`${core.baseUrl}/api/surge/whatever/v1/outbound`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, "session_required");

    const { cookie } = await setupAndRegister(core, "192.168.50.10", 6171, VAULT_KEY);

    const missing = await fetch(`${core.baseUrl}/api/surge/missing/v1/outbound`, { headers: { cookie } });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, "connection_not_found");

    // The route only mounts /v1/*; anything else is a plain 404.
    const outsideV1 = await fetch(`${core.baseUrl}/api/surge/missing/v2/outbound`, { headers: { cookie } });
    assert.equal(outsideV1.status, 404);
    assert.equal((await outsideV1.json()).error.code, "not_found");
  } finally {
    await core.close();
  }
});

test("surge proxy route refuses targets outside the LAN ranges (fail closed)", async () => {
  const core = await startCore();
  try {
    const { cookie, connection } = await setupAndRegister(core, "192.0.2.10", 6171, VAULT_KEY);
    const response = await fetch(`${core.baseUrl}/api/surge/${connection.id}/v1/outbound`, { headers: { cookie } });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "target_not_lan");
  } finally {
    await core.close();
  }
});

test("surge proxy forwards to the registered device with the vault X-Key, ignoring the browser header", { skip: SKIP_NO_LAN }, async () => {
  const ip = LAN_IP;
  const fake = makeFakeSurge();
  fake.server.listen(0, ip);
  await once(fake.server, "listening");
  const devicePort = fake.server.address().port;
  const core = await startCore();
  try {
    const { cookie, connection } = await setupAndRegister(core, ip, devicePort, VAULT_KEY);
    const response = await fetch(`${core.baseUrl}/api/surge/${connection.id}/v1/outbound`, {
      headers: { cookie, "x-key": FORGED_KEY },
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), JSON.stringify({ ok: true, url: "/v1/outbound", method: "GET" }));
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");

    assert.equal(fake.seen.length, 1);
    assert.equal(fake.seen[0].xKey, VAULT_KEY, "device must receive the decrypted vault key");
    assert.equal(fake.seen[0].rawHeaders.includes(FORGED_KEY), false, "forged browser X-Key must never reach the device");
  } finally {
    await core.close();
    await new Promise((resolve) => fake.server.close(() => resolve()));
  }
});

test("surge proxy forces application/json even when the device serves HTML", { skip: SKIP_NO_LAN }, async () => {
  const ip = LAN_IP;
  const fake = makeFakeSurge();
  fake.server.listen(0, ip);
  await once(fake.server, "listening");
  const devicePort = fake.server.address().port;
  const core = await startCore();
  try {
    const { cookie, connection } = await setupAndRegister(core, ip, devicePort, VAULT_KEY);
    const response = await fetch(`${core.baseUrl}/api/surge/${connection.id}/v1/evil-html`, { headers: { cookie } });
    assert.equal(response.status, 200);
    // Body passes through, but the console-origin Content-Type is forced.
    assert.equal(await response.text(), "<html>hijacked</html>");
    assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  } finally {
    await core.close();
    await new Promise((resolve) => fake.server.close(() => resolve()));
  }
});

test("surge proxy rejects encoded traversal paths and still forwards encoded query params", { skip: SKIP_NO_LAN }, async () => {
  const ip = LAN_IP;
  const fake = makeFakeSurge();
  fake.server.listen(0, ip);
  await once(fake.server, "listening");
  const devicePort = fake.server.address().port;
  const core = await startCore();
  try {
    const { cookie, connection } = await setupAndRegister(core, ip, devicePort, VAULT_KEY);
    const base = `${core.baseUrl}/api/surge/${connection.id}`;

    for (const path of ["/v1/a%2Fb", "/v1/%252e%252e/etc", "/v1/a%5cb"]) {
      const rejected = await fetch(base + path, { headers: { cookie } });
      assert.equal(rejected.status, 400, path);
      assert.equal((await rejected.json()).error.code, "invalid_surge_path", path);
    }
    // Single-encoded dot-dot is folded by URL parsing before the route ever
    // matches, so it cannot be proxied either (fail closed as a plain 404).
    const normalized = await fetch(`${base}/v1/%2e%2e/etc`, { headers: { cookie } });
    assert.equal(normalized.status, 404);
    assert.equal(fake.seen.length, 0, "rejected paths must never reach the device");

    const forwarded = await fetch(`${base}/v1/policy?group=A%2FB`, { headers: { cookie } });
    assert.equal(forwarded.status, 200);
    assert.equal(fake.seen.length, 1);
    assert.equal(fake.seen[0].url, "/v1/policy?group=A%2FB");
  } finally {
    await core.close();
    await new Promise((resolve) => fake.server.close(() => resolve()));
  }
});

test("oversized device responses fail closed with response_too_large", { skip: SKIP_NO_LAN }, async () => {
  const ip = LAN_IP;
  const fake = makeFakeSurge();
  fake.server.listen(0, ip);
  await once(fake.server, "listening");
  const devicePort = fake.server.address().port;
  const core = await startCore();
  try {
    const { cookie, connection } = await setupAndRegister(core, ip, devicePort, VAULT_KEY);
    const response = await fetch(`${core.baseUrl}/api/surge/${connection.id}/v1/huge`, { headers: { cookie } });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error.code, "response_too_large");
  } finally {
    await core.close();
    await new Promise((resolve) => fake.server.close(() => resolve()));
  }
});
