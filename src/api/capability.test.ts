import { describe, expect, it, vi } from "vitest";
import {
  CAPABILITY_ENDPOINTS,
  classifyEndpointProbe,
  detectPlatform,
  endpointVersionHint,
  featureVersionHint,
  isFeatureUnsupported,
  minimumSurgeVersion,
  probeCapabilities,
  supportedFeatures,
  unsupportedFeatures,
  type CapabilityFeature,
  type CapabilityReport,
} from "./capability";
import { ENDPOINTS } from "./endpoints";
import { SurgeError, type SurgeErrorKind } from "./errors";
import type { SurgeClient } from "./surge-client";

function okProbe(raw: unknown, latencyMs = 12) {
  return { status: 200, latencyMs, raw, error: undefined };
}

function errProbe(kind: SurgeErrorKind, status?: number) {
  return {
    status: status ?? null,
    latencyMs: 5,
    raw: null,
    error: new SurgeError(kind, "boom", status !== undefined ? { status } : undefined),
  };
}

describe("classifyEndpointProbe", () => {
  it("classifies a healthy probe as supported", () => {
    const probe = classifyEndpointProbe("/v1/traffic", okProbe({ interface: { en0: {} } }));
    expect(probe.status).toBe("supported");
    expect(probe.latencyMs).toBe(12);
  });

  it("classifies 404/405 as unsupported (platform gap)", () => {
    expect(classifyEndpointProbe("/v1/modules", errProbe("unsupported", 404)).status).toBe("unsupported");
    expect(classifyEndpointProbe("/v1/scripting", errProbe("unsupported", 405)).status).toBe("unsupported");
  });

  it("classifies a parse-error kind distinctly from unsupported (P0-3)", () => {
    expect(classifyEndpointProbe("/v1/rules", errProbe("parse-error")).status).toBe("parse-error");
  });

  it("classifies 401/403 as unauthorized — NOT a platform gap", () => {
    expect(classifyEndpointProbe("/v1/traffic", errProbe("authentication", 401)).status).toBe("unauthorized");
  });

  it("classifies timeout/network as unreachable — feature stays visible", () => {
    expect(classifyEndpointProbe("/v1/traffic", errProbe("timeout")).status).toBe("unreachable");
    expect(classifyEndpointProbe("/v1/traffic", errProbe("connection")).status).toBe("unreachable");
    expect(classifyEndpointProbe("/v1/traffic", errProbe("server-error", 503)).status).toBe("unreachable");
  });

  it("classifies a 200 with an unparseable payload as parse-error (unknown ≠ empty)", () => {
    expect(classifyEndpointProbe("/v1/rules", okProbe({ foo: "bar" })).status).toBe("parse-error");
  });

  it("keeps latency from the probe", () => {
    const probe = classifyEndpointProbe("/v1/outbound", okProbe({ mode: "rule" }, 42));
    expect(probe).toMatchObject({ status: "supported", latencyMs: 42 });
  });
});

function featuresOf(partial: Partial<Record<CapabilityFeature, CapabilityReport["features"][CapabilityFeature]>>) {
  const all = {} as Record<CapabilityFeature, CapabilityReport["features"][CapabilityFeature]>;
  for (const f of ["traffic", "requests", "policies", "dns", "rules", "modules", "scripts", "events"] as const) {
    all[f] = "unknown";
  }
  return { ...all, ...partial };
}

describe("detectPlatform (P0-2 — platform is display-only, never guessed from a few endpoints)", () => {
  it("does not mistake an iOS 6 device with all endpoints for macOS", () => {
    expect(
      detectPlatform(
        featuresOf({ traffic: "supported", requests: "supported", policies: "supported", dns: "supported", rules: "supported", modules: "supported", scripts: "supported", events: "supported" }),
      ),
    ).toBe("unknown");
  });

  it("returns unknown when ANY endpoint is missing — Apple TV / iOS share the same core", () => {
    // This is the exact tvOS profile from the user's screenshots:
    // rules + scripts supported, modules NOT — previously mislabeled "iOS".
    expect(
      detectPlatform(featuresOf({ rules: "supported", scripts: "supported", modules: "unsupported", traffic: "supported" })),
    ).toBe("unknown");
    // A single transient failure must not flip the platform either.
    expect(detectPlatform(featuresOf({ traffic: "unreachable" }))).toBe("unknown");
    expect(detectPlatform(featuresOf({}))).toBe("unknown");
  });
});

describe("probeCapabilities", () => {
  function stubClient(overrides: Record<string, unknown>) {
    const probeEndpoint = vi.fn(async (endpoint: string) => {
      const value = overrides[endpoint];
      if (value === undefined) return errProbe("unsupported", 404);
      if (value && typeof value === "object" && "raw" in value && "error" in value) {
        return value as { status: number | null; latencyMs: number | null; raw: unknown; error?: unknown };
      }
      if (value instanceof SurgeError) return errProbe(value.kind, value.status);
      return okProbe(value);
    });
    return { probeEndpoint } as unknown as SurgeClient;
  }

  const fullPayloads: Record<string, unknown> = {
    "/v1/outbound": { mode: "rule" },
    "/v1/traffic": { interface: { en0: {} } },
    "/v1/requests/recent": { requests: [] },
    "/v1/policy_groups": { Proxy: [{ name: "HK 01", typeDescription: "ss" }] },
    "/v1/dns": { dnsCache: [], local: [] },
    "/v1/rules": [{ type: "DOMAIN", content: "x.com", policy: "DIRECT" }],
    "/v1/modules": { enabled: [], available: [] },
    "/v1/scripting": { scripts: [] },
    "/v1/events": { events: [] },
  };

  it("keeps full endpoint support independent of the device platform", async () => {
    const report = await probeCapabilities(stubClient(fullPayloads));
    expect(report.platform).toBe("unknown");
    expect(report.platformDetected).toBe(true);
    for (const f of ["traffic", "requests", "policies", "dns", "rules", "modules", "scripts", "events"] as const) {
      expect(report.features[f]).toBe("supported");
    }
    expect(report.latencyMs).toBe(12);
    expect(Object.keys(report.probes)).toHaveLength(CAPABILITY_ENDPOINTS.length);
  });

  it("flags unsupported endpoints per capability WITHOUT mislabeling the platform (tvOS profile)", async () => {
    const payloads = {
      ...fullPayloads,
      "/v1/rules": errProbe("unsupported", 404),
      "/v1/modules": errProbe("unsupported", 404),
      "/v1/scripting": errProbe("unsupported", 404),
    };
    const report = await probeCapabilities(stubClient(payloads));
    // Rules/scripts/modules gate nothing about the platform — see P0-2.
    expect(report.platform).toBe("unknown");
    expect(report.features.rules).toBe("unsupported");
    expect(report.features.modules).toBe("unsupported");
    expect(report.features.scripts).toBe("unsupported");
    expect(report.features.traffic).toBe("supported");
    expect(unsupportedFeatures(report)).toEqual(["rules", "modules", "scripts"]);
    expect(supportedFeatures(report)).toContain("traffic");
  });

  it.each(["ios", "macos", "tvos"] as const)("honours the explicit %s platform independently of coverage", async (platform) => {
    const report = await probeCapabilities(stubClient(fullPayloads), platform);
    expect(report.platform).toBe(platform);
    expect(report.platformDetected).toBe(false);
  });

  it("marks an unrecognized 200 payload as parse-error without hiding the feature", async () => {
    const payloads = { ...fullPayloads, "/v1/rules": { unexpected: true } };
    const report = await probeCapabilities(stubClient(payloads));
    expect(report.features.rules).toBe("parse-error");
    expect(isFeatureUnsupported(report, "rules")).toBe(false);
  });

  it("keeps the whole report usable when an endpoint is unreachable", async () => {
    const payloads = { ...fullPayloads, "/v1/dns": errProbe("timeout") };
    const report = await probeCapabilities(stubClient(payloads));
    expect(report.features.dns).toBe("unreachable");
    expect(report.platform).toBe("unknown"); // transient failure ≠ full mac surface
    expect(isFeatureUnsupported(report, "dns")).toBe(false);
  });

  it("drops latency when /v1/outbound is not supported", async () => {
    const payloads = { ...fullPayloads, "/v1/outbound": errProbe("unsupported", 404) };
    const report = await probeCapabilities(stubClient(payloads));
    expect(report.latencyMs).toBeNull();
  });
});

describe("version-compatibility hints (Wave-2 B5)", () => {
  const build = { platform: "macos" as const, version: "6.11.0", build: "12660" };

  function reportWith(overrides: Partial<CapabilityReport>): CapabilityReport {
    return {
      platform: "macos",
      platformDetected: true,
      probes: {},
      features: {} as CapabilityReport["features"],
      latencyMs: null,
      probedAt: 0,
      ...overrides,
    };
  }

  it("picks the platform-specific minimum, or refuses when it would be a platform gap", () => {
    const metrics = { minVersion: "5.22.0", minVersions: { ios: "5.22.0", macos: "6.9.0" } };
    expect(minimumSurgeVersion(metrics, "macos")).toBe("6.9.0");
    expect(minimumSurgeVersion(metrics, "ios")).toBe("5.22.0");
    // No tvOS entry: /v1/metrics is not reachable by upgrading a TV — no hint.
    expect(minimumSurgeVersion(metrics, "tvos")).toBeUndefined();
    expect(minimumSurgeVersion(metrics, "unknown")).toBeUndefined();
    // Platform-agnostic minVersion applies everywhere.
    expect(minimumSurgeVersion({ minVersion: "4.0.6" }, "ios")).toBe("4.0.6");
    expect(minimumSurgeVersion({}, "macos")).toBeUndefined();
  });

  it("explains an unsupported endpoint whose minimum exceeds the device build", () => {
    const report = reportWith({ buildInfo: { platform: "ios", version: "3.9.0", build: "2000" } });
    // /v1/profiles declares minVersion 4.0.6 — an old iOS device genuinely fails it.
    expect(endpointVersionHint("/v1/profiles", report)).toBe("需要 Surge ≥ 4.0.6（当前 3.9.0）");
  });

  it("stays silent when the device is new enough, unknown, or the endpoint has no minimum", () => {
    const report = reportWith({ buildInfo: build });
    expect(endpointVersionHint("/v1/profiles", report)).toBeNull(); // 6.11.0 ≥ 4.0.6
    expect(endpointVersionHint(ENDPOINTS.metrics, reportWith({
      platform: "tvos",
      buildInfo: { platform: "tvos", version: "6.0.0", build: "9000" },
    }))).toBeNull(); // platform gap, not a version gap
    expect(endpointVersionHint(ENDPOINTS.outboundGlobal, report)).toBeNull(); // no declared minimum
    expect(endpointVersionHint("/v1/not-a-descriptor", report)).toBeNull();
    expect(endpointVersionHint("/v1/profiles", reportWith({}))).toBeNull(); // buildInfo unknown → no claims
  });

  it("featureVersionHint scans the feature's gating endpoint and stays quiet today", () => {
    const report = reportWith({ buildInfo: { platform: "ios", version: "3.9.0", build: "2000" } });
    // Current feature descriptors declare no minimums — nothing to claim yet.
    expect(featureVersionHint("modules", report)).toBeNull();
    expect(featureVersionHint("traffic", report)).toBeNull();
  });
});
