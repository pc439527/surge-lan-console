import assert from "node:assert/strict";
import { test } from "node:test";
import { SurgeTransport, isPrivateLanAddress } from "../dist/surge-transport.js";

test("Surge LAN target policy rejects public and cloud metadata addresses", () => {
  assert.equal(isPrivateLanAddress("192.168.50.10"), true);
  assert.equal(isPrivateLanAddress("10.0.0.1"), true);
  assert.equal(isPrivateLanAddress("100.64.0.1"), true);
  assert.equal(isPrivateLanAddress("169.254.1.2"), true);
  assert.equal(isPrivateLanAddress("169.254.169.254"), false);
  assert.equal(isPrivateLanAddress("192.0.2.10"), false);
  assert.equal(isPrivateLanAddress("8.8.8.8"), false);
  assert.equal(isPrivateLanAddress("fc00::1"), true);
  assert.equal(isPrivateLanAddress("fe80::1"), true);
  assert.equal(isPrivateLanAddress("::1"), false);
});

function credentials(host) {
  return {
    connection: { id: "conn-1", name: "Conn", protocol: "http", host, port: 6171, platform: null, hasApiKey: true, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" },
    apiKey: "key",
  };
}

test("surge transport rejects non-/v1 paths and encoded traversal before contacting a device", async () => {
  const transport = new SurgeTransport();
  for (const path of [
    "/v2/outbound",
    "/v1/../admin",
    "/v1/a%2Fb",
    "/v1/a%2fb",
    "/v1/%5cwindows",
    "/v1/%2e%2e/etc/passwd",
    "/v1/%252e%252e/etc/passwd",
    "/v1/bad%zz",
  ]) {
    await assert.rejects(
      transport.request(credentials("192.0.2.10"), "GET", path),
      (error) => error?.code === "invalid_surge_path",
      `expected invalid_surge_path for ${path}`,
    );
  }
});

test("surge transport lets encoded query parameters through to target validation", async () => {
  const transport = new SurgeTransport();
  // %2F inside the query must NOT be rejected by path validation: the request
  // proceeds to LAN resolution, which fails for the public TEST-NET host.
  await assert.rejects(
    transport.request(credentials("192.0.2.10"), "GET", "/v1/outbound?group=A%2FB"),
    (error) => error?.code === "target_not_lan",
  );
});
