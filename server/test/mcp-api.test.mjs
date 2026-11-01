import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";
import { SurgeTransport } from "../dist/surge-transport.js";
const fixture = JSON.parse(readFileSync(new URL("../../src/api/fixtures/surge-ios6-redacted.json", import.meta.url), "utf8"));
test("MCP routes require session, origin, registered connection and Vault credentials", async () => {
  const original = SurgeTransport.prototype.request;
  let calls = 0;
  SurgeTransport.prototype.request = async (credentials, method, path, body) => {
    assert.equal(credentials.apiKey, "test-mcp-key");
    assert.equal(method, "POST"); assert.equal(path, "/v1/mcp"); calls++;
    const rpc = JSON.parse(body.toString());
    return { statusCode: 200, contentType: "application/json", body: Buffer.from(JSON.stringify(rpc.method === "initialize" ? fixture.mcpInitialize : fixture.mcpTools)) };
  };
  const app = createCoreApp({ databasePath: ":memory:", sessionIdleMs: 60000, sessionAbsoluteMs: 60000 });
  app.server.listen(0, "127.0.0.1"); await once(app.server, "listening");
  const base = `http://127.0.0.1:${app.address().port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  try {
    assert.equal((await post("/api/connections/missing/mcp/inspect", {})).status, 401);
    const setup = await post("/api/auth/setup", { password: "4829", confirmPassword: "4829" });
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];
    const connection = await (await post("/api/connections", { name: "Test", protocol: "http", host: "192.168.1.2", port: 6171, platform: "ios", apiKey: "test-mcp-key" }, { cookie })).json();
    const route = `/api/connections/${connection.id}/mcp/inspect`;
    assert.equal((await post(route, {}, { cookie, origin: "https://evil.example" })).status, 403);
    assert.equal(calls, 0);
    const response = await post(route, {}, { cookie });
    assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
    const text = await response.text(); assert.ok(!text.includes("test-mcp-key")); assert.ok(!text.includes("instructions"));
    assert.equal(calls, 2);
    assert.equal((await post("/api/connections/missing/mcp/inspect", {}, { cookie })).status, 404);
    await post("/api/auth/lock", {}, { cookie });
    assert.equal((await post(route, {}, { cookie })).status, 401); assert.equal(calls, 2);
  } finally {
    SurgeTransport.prototype.request = original;
    app.server.close(); await once(app.server, "close");
  }
});
