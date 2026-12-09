import AxiosMockAdapter from "axios-mock-adapter";
import { describe, expect, it, vi } from "vitest";
import { SurgeClient } from "./surge-client";
import { ENDPOINTS } from "./endpoints";
import { probeCapabilities } from "./capability";
import { runApiDiagnostics } from "@/features/settings/diagnostics";

function makeClient() {
  const client = new SurgeClient({
    protocol: "http",
    host: "192.168.1.10",
    port: 6171,
    apiKey: "placeholder",
    proxyBaseUrl: "/api/surge/conn-1",
  });
  // Access underlying axios instance for deterministic transport mocking.
  const http = (client as unknown as { http: import("axios").AxiosInstance }).http;
  const mock = new AxiosMockAdapter(http);
  return { client, mock };
}

describe("Surge 6.10–6.13 HTTP API adapters", () => {
  it("parses official /v1/geoip payload including null fields without parse-error", async () => {
    const { client, mock } = makeClient();
    mock.onGet(ENDPOINTS.geoip, { params: { ip: "1.1.1.1" } }).reply(200, {
      address: "1.1.1.1",
      country: "AU",
      asn: 13335,
      organization: "Cloudflare, Inc.",
      "geoip-db-date": 1759800000,
      "asn-db-date": 1759800000,
    });
    mock.onGet(ENDPOINTS.geoip, { params: { ip: "10.0.0.1" } }).reply(200, {
      address: "10.0.0.1",
      country: null,
      asn: null,
      organization: null,
      "geoip-db-date": 1759800000,
      "asn-db-date": 1759800000,
    });

    const cf = await client.getGeoIp("1.1.1.1");
    expect(cf.country).toBe("AU");
    expect(cf.asn).toBe(13335);
    expect(cf.organization).toBe("Cloudflare, Inc.");

    const lan = await client.getGeoIp("10.0.0.1");
    expect(lan.country).toBeNull();
    expect(lan.asn).toBeNull();
  });

  it("passes ?ip=1.1.1.1 when probing /v1/geoip in capability and diagnostics", async () => {
    const calls: Array<{ endpoint: string; params: Record<string, unknown> | undefined }> = [];
    const fakeClient = {
      probeEndpoint: vi.fn(async (endpoint: string, _signal?: AbortSignal, params?: Record<string, unknown>) => {
        calls.push({ endpoint, params });
        if (endpoint === ENDPOINTS.geoip) {
          return {
            status: 200,
            latencyMs: 4,
            raw: { address: "1.1.1.1", country: "AU", asn: 13335, organization: "Cloudflare, Inc." },
          };
        }
        return { status: 200, latencyMs: 1, raw: {} };
      }),
      getMetrics: vi.fn(async () => 'surge_build_info{version="6.13.0",build="13030",system="macOS"} 1\n'),
    } as unknown as SurgeClient;

    await probeCapabilities(fakeClient);
    const capGeo = calls.find((c) => c.endpoint === ENDPOINTS.geoip);
    expect(capGeo?.params).toEqual({ ip: "1.1.1.1" });

    const diag = await runApiDiagnostics(fakeClient, "test");
    const geoRow = diag.endpoints.find((e) => e.endpoint === ENDPOINTS.geoip);
    expect(geoRow?.state).toBe("ok");
    expect(geoRow?.summary).toContain("AS13335");
  });

  it("parses /v1/modules rich metadata and /v1/modules/detail", async () => {
    const { client, mock } = makeClient();
    mock.onGet(ENDPOINTS.modules).reply(200, {
      enabled: ["router.com"],
      available: ["router.com"],
      modules: [
        {
          name: "router.com",
          enabled: true,
          type: "installed",
          description: "Access router",
          header: { name: "router.com", version: "1.2" },
          arguments: ["host"],
          "updated-at": 1793000000,
          sections: { Host: 1, Rule: 1 },
        },
      ],
    });
    mock.onGet(ENDPOINTS.modulesDetail, { params: { name: "router.com" } }).reply(200, {
      name: "router.com",
      enabled: true,
      type: "installed",
      text: "#!name=router.com\n[Rule]\nDOMAIN,router.com,DIRECT\n",
    });

    const list = await client.getModuleList();
    expect(list[0]).toMatchObject({
      name: "router.com",
      enabled: true,
      type: "installed",
      description: "Access router",
      updatedAt: 1793000000,
      sections: { Host: 1, Rule: 1 },
    });
    const detail = await client.getModuleDetail("router.com");
    expect(detail.text).toContain("[Rule]");
  });

  it("parses /v1/traffic/speed and connector testBytes", async () => {
    const { client, mock } = makeClient();
    mock.onGet(ENDPOINTS.trafficSpeed).reply(200, {
      in: 18432,
      out: 2048,
      downloadSpeedHistory: [0, 1024, 18432],
      uploadSpeedHistory: [0, 512, 2048],
    });
    mock.onGet(ENDPOINTS.traffic).reply(200, {
      startTime: 1759800000,
      interface: {},
      connector: {
        "HK 01": { in: 1000, out: 500, testBytes: 320 },
      },
    });

    const speed = await client.getTrafficSpeed();
    expect(speed.downloadSpeedHistory).toEqual([0, 1024, 18432]);
    const traffic = await client.getTraffic();
    expect(traffic.connector["HK 01"]?.testBytes).toBe(320);
  });

  it("supports global outbound update, avoided policies, external resources, profile sections, capture & diagnostics", async () => {
    const { client, mock } = makeClient();

    mock.onPost(ENDPOINTS.outboundGlobal, { policy: "ProxyB" }).reply(200, {});
    await client.setGlobalOutboundPolicy("ProxyB");

    mock.onGet(ENDPOINTS.policiesAvoided).reply(200, { policies: ["HK 01"] });
    mock.onPost(ENDPOINTS.policiesAvoided, { policy_name: "HK 02", avoided: true }).reply(200, { policies: ["HK 01", "HK 02"] });
    mock.onPost(ENDPOINTS.policiesAvoided, { clear: true }).reply(200, { policies: [] });
    expect(await client.getAvoidedPolicies()).toEqual(["HK 01"]);
    expect((await client.setPolicyAvoided("HK 02", true)).policies).toEqual(["HK 01", "HK 02"]);
    expect((await client.clearAvoidedPolicies()).policies).toEqual([]);

    mock.onGet(ENDPOINTS.policyDetail, { params: { policy_name: "HK 01" } }).reply(200, { type: "ss", server: "masked" });
    expect(await client.getPolicyDetail("HK 01")).toMatchObject({ type: "ss" });

    mock.onGet(ENDPOINTS.externalResources).reply(200, {
      defines: [{ path: "https://example.com/a.list", type: "ruleset", key: "k1", local: false, ready: true }],
    });
    mock.onPost(ENDPOINTS.externalResourcesUpdate, { key: "all" }).reply(200, { k1: "success" });
    expect((await client.getExternalResources())[0]?.key).toBe("k1");
    expect(await client.updateExternalResources("all")).toEqual({ k1: "success" });

    mock.onGet(ENDPOINTS.profilesSections).reply(200, {
      sections: [{ name: "Rule", file: "Surge.conf", editable: true, revision: "r1" }],
    });
    mock.onGet(ENDPOINTS.profilesSection, { params: { name: "Rule" } }).reply(200, {
      name: "Rule",
      content: "FINAL,DIRECT",
      revision: "r1",
    });
    mock.onPost(ENDPOINTS.profilesSection, { name: "Rule", content: "FINAL,Proxy", revision: "r1" }).reply(200, {
      file: "Surge.conf",
      changed: true,
      revision: "r2",
    });
    expect((await client.getProfileSections())[0]?.name).toBe("Rule");
    expect((await client.getProfileSection("Rule")).revision).toBe("r1");
    expect((await client.saveProfileSection("Rule", "FINAL,Proxy", "r1")).revision).toBe("r2");

    mock.onGet(ENDPOINTS.captureFilters).reply(200, {
      active: "in-memory",
      filters: { "in-memory": { httpOnly: false, type: "off", keywords: [], disabledKeywords: [] } },
    });
    mock.onPost(ENDPOINTS.captureFilters).reply(200, { scope: "on-disk", active: false, filter: {} });
    mock.onGet(ENDPOINTS.captureSessions, { params: { include_size: "true" } }).reply(200, {
      sessions: [{ name: "2026-11-03-102105", active: false, requestCount: 1, size: 1024 }],
    });
    mock.onGet(ENDPOINTS.captureSessionRequests).reply(200, {
      session: "2026-11-03-102105",
      active: false,
      total: 1,
      offset: 0,
      returned: 1,
      requests: [{ id: 1, URL: "https://example.com", key: "k-1" }],
    });
    mock.onGet(ENDPOINTS.captureSessionData).reply(200, {
      session: "2026-11-03-102105",
      key: "k-1",
      type: "response",
      length: 2,
      offset: 0,
      truncated: false,
      data: "b2s=",
    });

    expect((await client.getCaptureFilters()).active).toBe("in-memory");
    await client.updateCaptureFilters({ scope: "on-disk", httpOnly: true });
    expect((await client.getCaptureSessions(true))[0]?.size).toBe(1024);
    expect((await client.getCaptureSessionRequests("2026-11-03-102105")).requests[0]?.key).toBe("k-1");
    expect((await client.getCaptureSessionData("2026-11-03-102105", "k-1", "response")).data).toBe("b2s=");

    mock.onGet(ENDPOINTS.diagnosticSettings).reply(200, { "log-level": "verbose", "log-file-size-limit": 0, "debug-cpu-usage": true });
    mock.onPost(ENDPOINTS.diagnosticSettings).reply(200, { "log-level": "notify", "log-file-size-limit": 0, "debug-cpu-usage": false });
    mock.onPost(ENDPOINTS.logLevel, { level: "info" }).reply(200, {});
    mock.onPost(ENDPOINTS.ponteRestart).reply(200, {});
    mock.onPost(ENDPOINTS.engineStop).reply(200, {});

    expect((await client.getDiagnosticSettings())["log-level"]).toBe("verbose");
    expect((await client.updateDiagnosticSettings({ "log-level": "notify" }))["log-level"]).toBe("notify");
    await client.setLogLevel("info");
    await client.restartPonte();
    await client.stopEngine();
  });
});
