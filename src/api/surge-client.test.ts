import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { classifyError, isMixedContentBlocked, SurgeClient, type SurgeConnectionConfig } from "./surge-client";
import { SurgeError } from "./errors";

const CONFIG: SurgeConnectionConfig = {
  protocol: "http",
  host: "192.168.50.10",
  port: 6171,
  apiKey: "test-key",
  timeoutMs: 1000,
  proxyBaseUrl: "http://console.local:8080/api/surge/conn-1",
};

describe("SurgeClient", () => {
  let mock: MockAdapter;
  let client: SurgeClient;

  beforeEach(() => {
    // The client creates its own axios instance internally; create a fresh mock
    // attached to the default adapter used by axios.create (we use the shared
    // adapter registry by stubbing through the same module).
    mock = new MockAdapter(axios);
    client = new SurgeClient(CONFIG);
  });

  afterEach(() => mock.reset());

  it("includes and deduplicates external nodes without a version gate", async () => {
    mock.onGet("/v1/policies").reply(200, {
      "policy-groups": ["Proxy", "Proxy"], proxies: ["Local", "External", "External"],
      futureField: true,
    });
    expect(await client.getPolicies()).toEqual({ "policy-groups": ["Proxy"], proxies: ["Local", "External"] });
    expect(mock.history.get[0].params).toEqual({ include_external: true });
  });

  it.each([400, 404, 405, 422])("falls back on explicit parameter rejection (%s) and retries after upgrade", async (status) => {
    let now = 1000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const payload = { "policy-groups": ["Proxy"], proxies: ["Local"] };
    mock.onGet("/v1/policies").reply((request) => request.params?.include_external ? [status, {}] : [200, payload]);
    try {
      expect(await client.getPolicies()).toEqual(payload);
      expect(await client.getPolicies()).toEqual(payload);
      expect(mock.history.get).toHaveLength(3);
      expect(mock.history.get[2].params).toBeUndefined();
      now += 30_001;
      await client.getPolicies();
      expect(mock.history.get[3].params).toEqual({ include_external: true });
    } finally { clock.mockRestore(); }
  });

  it.each([401, 403, 408, 500])("does not hide authentication or transient failures (%s)", async (status) => {
    mock.onGet("/v1/policies").reply(status, {});
    await expect(client.getPolicies()).rejects.toBeInstanceOf(SurgeError);
    expect(mock.history.get).toHaveLength(1);
  });

  it("does not cache a failed legacy read or share fallback state between devices", async () => {
    mock.onGet("/v1/policies").reply(404, {});
    await expect(client.getPolicies()).rejects.toMatchObject({ kind: "unsupported" });
    const payload = { "policy-groups": [], proxies: [] };
    mock.onGet("/v1/policies").reply(200, payload);
    await client.getPolicies();
    await new SurgeClient({ ...CONFIG, host: "192.168.50.11" }).getPolicies();
    expect(mock.history.get.slice(2).every((request) => request.params?.include_external === true)).toBe(true);
  });

  it("isolates a confirmed legacy fallback from a second connection", async () => {
    const payload = { "policy-groups": [], proxies: ["Local"] };
    mock.onGet("/v1/policies").reply((request) => request.params?.include_external ? [400, {}] : [200, payload]);
    await client.getPolicies();
    mock.onGet("/v1/policies").reply(200, payload);
    await new SurgeClient({ ...CONFIG, host: "192.168.50.11" }).getPolicies();
    await client.getPolicies();
    expect(mock.history.get[2].params).toEqual({ include_external: true });
    expect(mock.history.get[3].params).toBeUndefined();
  });

  it("rejects unknown policy payloads without falling back to an empty list", async () => {
    mock.onGet("/v1/policies").reply(200, { unexpected: [] });
    await expect(client.getPolicies()).rejects.toMatchObject({ kind: "parse-error" });
    expect(mock.history.get).toHaveLength(1);
  });

  it("sends X-Key header", async () => {
    mock.onGet("/v1/outbound").reply(200, { mode: "rule" });
    await client.getOutboundMode();
    const req = mock.history.get[0];
    expect(req.headers?.["X-Key"]).toBe("test-key");
  });

  it("reads outbound mode", async () => {
    mock.onGet("/v1/outbound").reply(200, { mode: "proxy" });
    expect(await client.getOutboundMode()).toBe("proxy");
  });

  it("sets outbound mode", async () => {
    mock.onPost("/v1/outbound").reply(200, {});
    await client.setOutboundMode("direct");
    expect(JSON.parse(mock.history.post[0].data)).toEqual({ mode: "direct" });
  });

  it("reads the global fallback policy", async () => {
    mock.onGet("/v1/outbound/global").reply(200, { policy: "DIRECT" });
    expect(await client.getGlobalOutboundPolicy()).toBe("DIRECT");
  });

  it("rejects unknown /v1/outbound/global payloads instead of defaulting", async () => {
    mock.onGet("/v1/outbound/global").reply(200, { unexpected: true });
    await expect(client.getGlobalOutboundPolicy()).rejects.toMatchObject({ kind: "parse-error" });
  });

  it("maps /v1/outbound/global 404 to unsupported", async () => {
    mock.onGet("/v1/outbound/global").reply(404, {});
    await expect(client.getGlobalOutboundPolicy()).rejects.toMatchObject({ kind: "unsupported" });
  });

  it("maps 401 to authentication error", async () => {
    mock.onGet("/v1/outbound").reply(401, {});
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "authentication" });
  });

  it("maps network failure to connection error", async () => {
    mock.onGet("/v1/outbound").networkError();
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "connection" });
  });

  it("maps timeout to timeout error", async () => {
    mock.onGet("/v1/outbound").timeout();
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "timeout" });
  });

  it("maps 404 to unsupported feature error", async () => {
    mock.onGet("/v1/outbound").reply(404, {});
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "unsupported" });
  });

  it("maps 405 to unsupported, 408 to timeout, 5xx to server-error (T05)", async () => {
    mock.onGet("/v1/outbound").reply(405, {});
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "unsupported" });

    mock.onGet("/v1/outbound").reply(408, {});
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "timeout" });

    mock.onGet("/v1/outbound").reply(502, {});
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "server-error" });
  });

  it("getEvents normalizes drifted event rows (T03)", async () => {
    mock.onGet("/v1/events").reply(200, {
      events: [
        { identifier: "a", date: 1700000000, type: "2", content: "boom" },
        { identifier: "b", date: "2024-01-01T00:00:00.000Z", type: "1", content: "warn" },
      ],
    });
    const list = await client.getEvents();
    expect(list.events).toHaveLength(2);
    expect(list.events[0]).toMatchObject({ type: 2, date: new Date(1700000000 * 1000).toISOString() });
    expect(list.events[1].type).toBe(1);
  });

  it("getRules maps field-drift aliases (T02)", async () => {
    mock.onGet("/v1/rules").reply(200, [
      { rule_type: "DOMAIN", rule: "x.com", policy_name: "DIRECT" },
    ]);
    const rules = await client.getRules();
    expect(rules[0]).toMatchObject({ type: "DOMAIN", content: "x.com", policy: "DIRECT" });
  });

  it("testConnection reports reachable+authenticated on success", async () => {
    mock.onGet("/v1/outbound").reply(200, { policy: "rule" });
    const result = await client.testConnection();
    expect(result.reachable).toBe(true);
    expect(result.authenticated).toBe(true);
    expect(typeof result.latencyMs).toBe("number");
  });

  it("testConnection distinguishes reachable-but-unauthenticated", async () => {
    mock.onGet("/v1/outbound").reply(401, {});
    const result = await client.testConnection();
    expect(result.reachable).toBe(true);
    expect(result.authenticated).toBe(false);
    expect(result.error?.kind).toBe("authentication");
  });

  it.each([
    [404, "unsupported"],
    [408, "timeout"],
    [502, "server-error"],
  ] as const)(
    "testConnection treats an HTTP %i response as reachable (%s)",
    async (status, kind) => {
      mock.onGet("/v1/outbound").reply(status, {});

      const result = await client.testConnection();

      expect(result.reachable).toBe(true);
      expect(result.authenticated).toBe(false);
      expect(typeof result.latencyMs).toBe("number");
      expect(result.error?.kind).toBe(kind);
    },
  );

  it("testConnection reports unreachable on network failure", async () => {
    mock.onGet("/v1/outbound").networkError();
    const result = await client.testConnection();
    expect(result.reachable).toBe(false);
    expect(result.authenticated).toBe(false);
    expect(result.latencyMs).toBeNull();
    expect(result.error?.kind).toBe("connection");
  });

  it("fetching policy groups", async () => {
    mock.onGet("/v1/policy_groups").reply(200, {
      Proxy: [{ name: "HK 01", typeDescription: "ss" }],
    });
    const groups = await client.getPolicyGroups();
    expect(Object.keys(groups)).toContain("Proxy");
  });

  it("selecting a policy posts the right payload", async () => {
    mock.onPost("/v1/policy_groups/select").reply(200, {});
    await client.selectPolicy("Proxy", "HK 02");
    expect(JSON.parse(mock.history.post[0].data)).toEqual({ group_name: "Proxy", policy: "HK 02" });
  });

  it("normalizes policy test receive timings from the POST response", async () => {
    mock.onPost("/v1/policy_groups/test").reply(200, {
      "HK 01": { tcp: 12, receive: 48.4 },
      "HK 02": { tcp: 15 },
    });
    await expect(client.testPolicyGroup("Proxy")).resolves.toEqual({
      available: ["HK 01"],
      results: {
        "HK 01": { ok: true, latency: 48 },
        "HK 02": { ok: false, latency: "Timeout" },
      },
    });
  });

  it("keeps available-only nodes reachable without inventing latency", async () => {
    mock.onPost("/v1/policy_groups/test").reply(200, { available: ["HK 01", "HK 02"] });
    await expect(client.testPolicyGroup("Proxy")).resolves.toEqual({
      available: ["HK 01", "HK 02"],
      results: {
        "HK 01": { ok: true, latency: null },
        "HK 02": { ok: true, latency: null },
      },
    });
  });

  it("normalizes wrapped URL-test results and winner", async () => {
    mock.onPost("/v1/policy_groups/test").reply(200, {
      winner: "HK 02",
      results: [{ data: { "HK 02": { receive: 35 } } }],
    });
    await expect(client.testPolicyGroup("Proxy")).resolves.toEqual({
      available: ["HK 02"],
      results: { "HK 02": { ok: true, latency: 35 } },
      winner: "HK 02",
    });
  });

  it("flushes DNS cache", async () => {
    mock.onPost("/v1/dns/flush").reply(200, {});
    await client.flushDns();
    expect(mock.history.post[0].url).toBe("/v1/dns/flush");
  });

  it("profile fetch passes sensitive=0 by default", async () => {
    mock.onGet("/v1/profiles/current").reply(200, { name: "Profile.conf", profile: "[General]" });
    await client.getCurrentProfile();
    expect(mock.history.get[0].params).toEqual({ sensitive: 0 });
  });
});

describe("SurgeClient proxy contract (Phase 12+)", () => {
  let mock: MockAdapter;

  beforeEach(() => {
    mock = new MockAdapter(axios);
  });

  afterEach(() => mock.reset());

  it("targets the Core proxy origin, never the device host:port", async () => {
    const proxyClient = new SurgeClient({
      ...CONFIG,
      proxyBaseUrl: "https://console.example.ts.net:8080/api/surge/conn-1",
    });
    mock.onGet("/v1/outbound").reply(200, { mode: "rule" });
    await proxyClient.getOutboundMode();
    const req = mock.history.get[0];
    expect(req.baseURL).toBe("https://console.example.ts.net:8080/api/surge/conn-1");
    expect(req.url).toBe("/v1/outbound");
    // Placeholder key only — the real X-Key is injected by Core server-side.
    expect(req.headers?.["X-Key"]).toBe("test-key");
  });

  it("never emits X-Surge-Target or routes to the raw device address", async () => {
    mock.onGet("/v1/outbound").reply(200, { mode: "rule" });
    await new SurgeClient(CONFIG).getOutboundMode();
    const req = mock.history.get[0];
    // Device selection lives in Core's SQLite registry + the /api/surge/:id
    // URL path; the browser never declares a target (nginx removed the map).
    expect(req.headers?.["X-Surge-Target"]).toBeUndefined();
    expect(req.baseURL).toBe(CONFIG.proxyBaseUrl);
    expect(req.baseURL).not.toContain("192.168.50.10");
  });

  it("refuses to build without a Core proxy base URL (fail closed)", () => {
    const directConfig = { ...CONFIG, proxyBaseUrl: undefined } as unknown as SurgeConnectionConfig;
    expect(() => new SurgeClient(directConfig)).toThrow(/proxyBaseUrl/);
  });
});

describe("SurgeClient strict response validation (unknown shape must THROW)", () => {
  let mock: MockAdapter;
  let client: SurgeClient;

  beforeEach(() => {
    mock = new MockAdapter(axios);
    client = new SurgeClient(CONFIG);
  });

  afterEach(() => mock.reset());

  it("getOutboundMode throws parse-error on a missing or unknown mode (no silent rule fallback)", async () => {
    mock.onGet("/v1/outbound").reply(200, { policy: "rule" });
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "parse-error" });

    mock.onGet("/v1/outbound").reply(200, { mode: "turbo" });
    await expect(client.getOutboundMode()).rejects.toMatchObject({ kind: "parse-error" });
  });

  it("getPolicyGroups throws parse-error on a malformed group map", async () => {
    mock.onGet("/v1/policy_groups").reply(200, { Proxy: "not-an-array" });
    await expect(client.getPolicyGroups()).rejects.toMatchObject({ kind: "parse-error" });

    mock.onGet("/v1/policy_groups").reply(200, { Proxy: [{ typeDescription: "ss" }] });
    await expect(client.getPolicyGroups()).rejects.toMatchObject({ kind: "parse-error" });
  });

  it("getDnsCache throws parse-error when neither dnsCache nor local is present", async () => {
    mock.onGet("/v1/dns").reply(200, { unexpected: true });
    await expect(client.getDnsCache()).rejects.toMatchObject({ kind: "parse-error" });
  });

  it("getModules throws parse-error when enabled is not a string array", async () => {
    mock.onGet("/v1/modules").reply(200, { enabled: "all" });
    await expect(client.getModules()).rejects.toMatchObject({ kind: "parse-error" });
  });

  it("getScripts throws parse-error when scripts is missing", async () => {
    mock.onGet("/v1/scripting").reply(200, { unexpected: [] });
    await expect(client.getScripts()).rejects.toMatchObject({ kind: "parse-error" });
  });

  it("still accepts platform-drifted valid payloads (optional fields default)", async () => {
    mock.onGet("/v1/policy_groups").reply(200, { Proxy: [{ name: "HK 01" }] });
    await expect(client.getPolicyGroups()).resolves.toEqual({
      Proxy: [{ name: "HK 01", typeDescription: "" }],
    });

    mock.onGet("/v1/modules").reply(200, { enabled: ["m1"] });
    await expect(client.getModules()).resolves.toEqual({ enabled: ["m1"], available: [] });

    mock.onGet("/v1/scripting").reply(200, { scripts: [{ name: "s1" }] });
    await expect(client.getScripts()).resolves.toEqual({
      scripts: [{ name: "s1", type: "", path: "" }],
    });
  });

  it("getGeoIp models the documented fields and passes the rest through", async () => {
    mock.onGet("/v1/geoip").reply(200, {
      country: "美国", iso: "US", region: "California", city: "San Jose", isp: "Cloudflare",
      asOrganization: "AS13335", unknownFutureField: { nested: true },
    });
    const info = await client.getGeoIp("203.0.113.7");
    expect(info.country).toBe("美国");
    expect(info.iso).toBe("US");
    expect(info.city).toBe("San Jose");
    expect(info.isp).toBe("Cloudflare");
    expect((info as Record<string, unknown>).asOrganization).toBe("AS13335");
    expect(mock.history.get[0].params).toEqual({ ip: "203.0.113.7" });
  });

  it("getGeoIp still parses when only some documented fields exist", async () => {
    mock.onGet("/v1/geoip").reply(200, { country: "中国" });
    expect(await client.getGeoIp("203.0.113.7")).toMatchObject({ country: "中国" });
  });

  it("getGeoIp throws parse-error for non-object payloads (never silent defaults)", async () => {
    mock.onGet("/v1/geoip").reply(200, "unexpected-string");
    await expect(client.getGeoIp("203.0.113.7")).rejects.toMatchObject({ kind: "parse-error" });
    mock.onGet("/v1/geoip").reply(200, [1, 2, 3]);
    await expect(client.getGeoIp("203.0.113.7")).rejects.toMatchObject({ kind: "parse-error" });
  });

  it("getGeoIp maps HTTP 404 to unsupported", async () => {
    mock.onGet("/v1/geoip").reply(404, {});
    await expect(client.getGeoIp("203.0.113.7")).rejects.toMatchObject({ kind: "unsupported" });
  });
});

describe("classifyError", () => {
  it("classifies plain error as api", () => {
    const err = classifyError(new Error("boom"));
    expect(err).toBeInstanceOf(SurgeError);
    expect(err.kind).toBe("api");
  });

  it("detects mixed content: HTTPS page + HTTP target (pure helper)", () => {
    expect(isMixedContentBlocked("http://192.168.50.10:6171", "https:")).toBe(true);
    expect(isMixedContentBlocked("http://192.168.50.10:6171", "http:")).toBe(false);
    expect(isMixedContentBlocked(undefined, "https:")).toBe(false);
    expect(isMixedContentBlocked("https://192.168.50.10:6171", "https:")).toBe(false);
  });

  it("keeps connection error for HTTP page + HTTP target", () => {
    const ax = {
      isAxiosError: true,
      code: "ERR_NETWORK",
      message: "Network Error",
      response: undefined,
      config: { baseURL: "http://192.168.50.10:6171" },
    } as never;
    const err = classifyError(ax);
    expect(err.kind).toBe("connection");
  });
});
