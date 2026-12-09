import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { McpService, parseMcpResponse } from "../dist/mcp-service.js";
const fixture = JSON.parse(readFileSync(new URL("../../src/api/fixtures/surge-ios6-redacted.json", import.meta.url), "utf8"));
const credentials = { connection: { protocol: "http", host: "192.168.1.2", port: 6171 }, apiKey: "test-only" };
function transport(handler) {
  const calls = [];
  return { calls, async request(c, method, path, body, headers) {
    assert.equal(c, credentials); assert.equal(method, "POST"); assert.equal(path, "/v1/mcp");
    const rpc = JSON.parse(body.toString()); calls.push(rpc);
    const result = handler(rpc, headers);
    return { statusCode: result.status ?? 200, contentType: "application/json", body: Buffer.from(typeof result.body === "string" ? result.body : JSON.stringify(result.body)) };
  } };
}
const success = (rpc) => ({ body: rpc.method === "initialize" ? fixture.mcpInitialize : rpc.method === "tools/list" ? fixture.mcpTools : { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "ok" }] } } });

test("discovers real iOS 6 tool contracts and only enables reviewed diagnostic names", async () => {
  const t = transport((rpc, headers) => {
    assert.equal(headers.accept, "application/json, text/event-stream");
    if (rpc.method !== "initialize") assert.equal(headers.mcpProtocolVersion, "2025-03-26");
    return success(rpc);
  });
  const overview = await new McpService(t).inspect(credentials);
  assert.equal(overview.protocol, "2025-03-26");
  assert.equal(overview.tools.find((x) => x.name === "get_status").callable, true);
  assert.equal(overview.tools.find((x) => x.name === "replace_profile_section").callable, false);
  assert.equal(overview.tools.find((x) => x.name === "set_capture_filter").callable, false);
  assert.ok(!JSON.stringify(overview).includes("test-only"));
});
test("runs a requested diagnostic only after fresh discovery", async () => {
  const t = transport(success);
  const result = await new McpService(t).call(credentials, "get_status", {});
  assert.equal(result.result.content[0].text, "ok");
  assert.deepEqual(t.calls.map((x) => x.method), ["initialize", "tools/list", "tools/call"]);
});
test("rejects unreviewed, destructive or missing readOnly hints without executing", async () => {
  const t = transport(success);
  await assert.rejects(() => new McpService(t).call(credentials, "evaluate_script", {}), { code: "mcp_tool_forbidden" });
  assert.equal(t.calls.length, 0);
  const changed = transport((rpc) => rpc.method === "tools/list" ? { body: { jsonrpc: "2.0", id: 1, result: { tools: [{ name: "get_status", inputSchema: {}, annotations: { readOnlyHint: false } }] } } } : success(rpc));
  await assert.rejects(() => new McpService(changed).call(credentials, "get_status", {}), { code: "mcp_tool_forbidden" });
  assert.ok(!changed.calls.some((x) => x.method === "tools/call"));
});
for (const [status, body, code] of [[404, {}, "mcp_unsupported"], [405, {}, "mcp_unsupported"], [403, { error: "The MCP endpoint is disabled. Set http-api-mcp = true in [General] to enable it." }, "mcp_disabled"], [403, { error: "MCP requires an active feature subscription (locked)." }, "mcp_subscription_locked"], [403, {}, "mcp_authentication"], [401, {}, "mcp_authentication"], [500, {}, "mcp_http_error"]]) {
  test(`MCP ${status} maps to ${code} without retrying or echoing the response`, async () => {
    const t = transport(() => ({ status, body }));
    await assert.rejects(() => new McpService(t).inspect(credentials), { code });
    assert.equal(t.calls.length, 1);
  });
}
test("supports SSE replies and rejects invalid IDs, malformed responses and JSON-RPC errors", () => {
  const reply = { jsonrpc: "2.0", id: 1, result: { tools: [] } };
  assert.deepEqual(parseMcpResponse(`event: message\r\ndata: ${JSON.stringify(reply)}\r\n\r\n`, 1), { tools: [] });
  for (const text of ["broken", JSON.stringify({ ...reply, id: 2 }), JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: "private detail" } })]) {
    assert.throws(() => parseMcpResponse(text, 1));
  }
});
test("does not report a tool-level error as success", async () => {
  const t = transport((rpc) => rpc.method === "tools/call" ? { body: { jsonrpc: "2.0", id: 1, result: { isError: true, content: [] } } } : success(rpc));
  await assert.rejects(() => new McpService(t).call(credentials, "get_status", {}), { code: "mcp_tool_error" });
});
test("rejects cyclic pagination", async () => {
  const t = transport((rpc) => rpc.method === "tools/list" ? { body: { jsonrpc: "2.0", id: 1, result: { tools: [], nextCursor: "same" } } } : success(rpc));
  await assert.rejects(() => new McpService(t).inspect(credentials), { code: "mcp_invalid_response" });
});

test("validates required arguments, rejects extra properties and never executes on invalid input", async () => {
  for (const args of [{}, { target: 42 }, { target: "example.com", port: 70000 }, { target: "example.com", secret: "bad" }]) {
    const t = transport(success);
    await assert.rejects(() => new McpService(t).call(credentials, "match_rule", args), { code: "mcp_invalid_arguments" });
    assert.ok(!t.calls.some((x) => x.method === "tools/call"));
  }
});
