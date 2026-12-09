/**
 * Surge HTTP API Descriptor Registry (v0.6.0, P0-2).
 *
 * Single source of truth for every Surge endpoint this console knows about:
 * method, path, official platform availability, minimum build, response type
 * and — for probed endpoints — the EXACT parser that pages, API Diagnostics
 * and the Capability engine share.
 *
 * Consumers derive from this ONE table (never hand-maintained separately):
 *   - ENDPOINT_REGISTRY  (Diagnostics probe list)  → ./registry.ts
 *   - CAPABILITY_ENDPOINTS / ENDPOINT_FEATURE     → ./capability.ts
 *   - platforms / minVersion metadata              → future version-compat UI
 *
 * Parser rule: an adapter's `normalize` IS the page parser — "Diagnostics OK"
 * therefore guarantees the page would render the same payload. Unrecognized
 * 200 payloads THROW SurgeError("parse-error"), never "unsupported":
 * "unsupported" is reserved exclusively for HTTP 404/405 platform gaps.
 */
import { MAC_ENDPOINTS, parseMacFeature, parseMacProfiles, parseGatewayDevices } from "./mac";
import { z } from "zod";
import { ENDPOINTS } from "./endpoints";
import {
  globalOutboundSchema,
  geoipResponseSchema,
  modulesSchema,
  outboundStateSchema,
  parseOrThrow,
  policyGroupsSchema,
  requestItemSchema,
  scriptingsSchema,
  trafficSchema,
} from "./schemas";
import { analyzeRules } from "./normalize/rules";
import { normalizeDns } from "./normalize/dns";
import { normalizeEvents } from "./normalize/events";

/** Official Surge platforms (display-only — see capability.ts detectPlatform). */
export type ApiPlatform = "ios" | "tvos" | "macos";

export type ApiMethod = "GET" | "POST";

export type ApiResponseType = "json" | "text" | "binary";

/** Capability features gated by endpoints — imported by nav / pages / health. */
export const CAPABILITY_FEATURES = [
  "traffic",
  "requests",
  "policies",
  "dns",
  "rules",
  "modules",
  "scripts",
  "events",
] as const;

export type CapabilityFeature = (typeof CAPABILITY_FEATURES)[number];

export const FEATURE_LABEL: Record<CapabilityFeature, string> = {
  traffic: "Traffic",
  requests: "Requests",
  policies: "Policies",
  dns: "DNS",
  rules: "Rules",
  modules: "Modules",
  scripts: "Scripts",
  events: "Events",
};

export interface ApiDescriptor<T = unknown> {
  /** Stable logical id, e.g. "policyGroups.list". */
  id: string;
  method: ApiMethod;
  /** Surge HTTP API path (indexed against ENDPOINTS). */
  path: string;
  /** Official availability; omitted = all platforms. ["macos"] = Mac-only. */
  platforms?: readonly ApiPlatform[];
  /** First Surge build exposing this endpoint (e.g. "4.0.6"). */
  minVersion?: string;
  minVersions?: Partial<Record<ApiPlatform, string>>;
  responseType: ApiResponseType;
  /** Capability feature gated by this endpoint (nav/health/assertions). */
  feature?: CapabilityFeature;
  /** Optional query params required when probing this endpoint (e.g. geoip?ip=1.1.1.1). */
  probeParams?: Record<string, unknown>;
  /**
   * Response parser — the SAME one the page / SurgeClient runs. Only
   * descriptors with a normalize function are probed by Diagnostics and the
   * Capability engine. Throws SurgeError("parse-error") on unrecognized shape.
   */
  normalize?: (raw: unknown) => T;
  /** Short diagnostics summary of a normalized payload. (Method syntax keeps
   *  T bivariant — same trick as EndpointAdapter.summarize — so instances stay
   *  assignable to ApiDescriptor<unknown>.) */
  summarize?(data: T): string;
}

/** Gives each inline descriptor its concrete type for normalize/summarize. */
function descriptor<T>(d: ApiDescriptor<T>): ApiDescriptor<T> {
  return d;
}

/**
 * Probed endpoints expose normalize+summarize; metadata-only descriptors
 * (platforms/minVersion/responseType) document capabilities for future work
 * without being probed.
 */
export const API_DESCRIPTORS: readonly ApiDescriptor<unknown>[] = [
  // ── Outbound / connection ──────────────────────────────────
  descriptor({
    id: "outbound.get",
    method: "GET",
    path: ENDPOINTS.outbound,
    responseType: "json",
    // Lightest endpoint — also supplies the API latency metric. Same schema as
    // SurgeClient.getOutboundMode: unknown shapes throw, never default to "rule".
    normalize: (raw) => parseOrThrow(outboundStateSchema, raw, ENDPOINTS.outbound),
    summarize: (data) => data.mode,
  }),
  descriptor({
    id: "outbound.set",
    method: "POST",
    path: ENDPOINTS.outbound,
    responseType: "json",
  }),
  descriptor({
    id: "outbound.global",
    method: "GET",
    path: ENDPOINTS.outboundGlobal,
    responseType: "json",
    // Parser parity with SurgeClient.getGlobalOutboundPolicy. normalize only —
    // this backs the capability probe that gates the Dashboard global outbound
    // control, not a Diagnostics-listed page parser, so no summarize pair is declared.
    normalize: (raw) => parseOrThrow(globalOutboundSchema, raw, ENDPOINTS.outboundGlobal),
  }),
  descriptor({
    id: "outbound.global.set",
    method: "POST",
    path: ENDPOINTS.outboundGlobal,
    responseType: "json",
  }),

  // ── Features (toggle capabilities) ─────────────────────────
  descriptor({ id: "features.mitm", method: "GET", path: ENDPOINTS.featuresMitm, responseType: "json" }),
  descriptor({ id: "features.mitm.set", method: "POST", path: ENDPOINTS.featuresMitm, responseType: "json" }),
  descriptor({ id: "features.capture", method: "GET", path: ENDPOINTS.featuresCapture, responseType: "json" }),
  descriptor({ id: "features.capture.set", method: "POST", path: ENDPOINTS.featuresCapture, responseType: "json" }),
  descriptor({ id: "features.rewrite", method: "GET", path: ENDPOINTS.featuresRewrite, responseType: "json" }),
  descriptor({ id: "features.rewrite.set", method: "POST", path: ENDPOINTS.featuresRewrite, responseType: "json" }),
  descriptor({ id: "features.scripting", method: "GET", path: ENDPOINTS.featuresScripting, responseType: "json" }),
  descriptor({ id: "features.scripting.set", method: "POST", path: ENDPOINTS.featuresScripting, responseType: "json" }),

  // ── Traffic ─────────────────────────────────────────────────
  descriptor({
    id: "traffic.get",
    method: "GET",
    path: ENDPOINTS.traffic,
    responseType: "json",
    feature: "traffic",
    // THE page parser (getTraffic uses trafficSchema too) — ensures
    // "Diagnostics OK" ⇔ "Traffic page renders" (review #15 drift fix).
    normalize: (raw) => parseOrThrow(trafficSchema, raw, ENDPOINTS.traffic),
    summarize: (data) => {
      const names = Object.keys(data.interface ?? {});
      return names.length === 0 ? "0 interfaces" : names.length === 1 ? "1 interface" : names.length + " interfaces";
    },
  }),

  // ── Requests ────────────────────────────────────────────────
  descriptor({
    id: "requests.recent",
    method: "GET",
    path: ENDPOINTS.requestsRecent,
    responseType: "json",
    feature: "requests",
    // Same validation as SurgeClient.getRecentRequests (requestItemSchema).
    normalize: (raw) => {
      const obj = asRecord(raw);
      const requests = parseOrThrow(z.array(requestItemSchema), obj.requests ?? [], ENDPOINTS.requestsRecent);
      return { requests };
    },
    summarize: (data) => data.requests.length + " requests",
  }),
  descriptor({ id: "requests.active", method: "GET", path: ENDPOINTS.requestsActive, responseType: "json" }),
  descriptor({ id: "requests.kill", method: "POST", path: ENDPOINTS.requestsKill, responseType: "json" }),

  // ── Policies ────────────────────────────────────────────────
  descriptor({
    id: "policyGroups.list",
    method: "GET",
    path: ENDPOINTS.policyGroups,
    responseType: "json",
    feature: "policies",
    // Same schema as SurgeClient.getPolicyGroups — page parser parity.
    normalize: (raw) => ({ groups: Object.keys(parseOrThrow(policyGroupsSchema, raw, ENDPOINTS.policyGroups)) }),
    summarize: (data) => (data.groups.length === 0 ? "0 groups" : data.groups.length + " groups"),
  }),
  descriptor({ id: "policies.list", method: "GET", path: ENDPOINTS.policies, responseType: "json" }),
  descriptor({
    id: "policies.detail",
    method: "GET",
    path: ENDPOINTS.policyDetail,
    responseType: "json",
  }),
  descriptor({ id: "policies.test", method: "POST", path: ENDPOINTS.policiesTest, responseType: "json" }),
  descriptor({
    id: "policies.benchmarkResults",
    method: "GET",
    path: ENDPOINTS.policyBenchmarkResults,
    responseType: "json",
  }),
  descriptor({ id: "policyGroups.test", method: "POST", path: ENDPOINTS.policyGroupsTest, responseType: "json" }),
  descriptor({ id: "policyGroups.testResults", method: "GET", path: ENDPOINTS.policyGroupsTestResults, responseType: "json" }),
  descriptor({ id: "policyGroups.select", method: "GET", path: ENDPOINTS.policyGroupsSelect, responseType: "json" }),
  descriptor({ id: "policyGroups.select.set", method: "POST", path: ENDPOINTS.policyGroupsSelect, responseType: "json" }),

  // ── Rules ───────────────────────────────────────────────────
  descriptor({
    id: "rules.list",
    method: "GET",
    path: ENDPOINTS.rules,
    responseType: "json",
    feature: "rules",
    normalize: analyzeRules,
    summarize: (data) => data.rawCount + " raw · " + data.validCount + " parsed · " + data.invalidCount + " invalid",
  }),

  // ── DNS ─────────────────────────────────────────────────────
  descriptor({
    id: "dns.cache",
    method: "GET",
    path: ENDPOINTS.dns,
    responseType: "json",
    feature: "dns",
    normalize: normalizeDns,
    summarize: (data) => data.dnsCache.length + " cache · " + data.local.length + " local",
  }),
  descriptor({ id: "dns.flush", method: "POST", path: ENDPOINTS.dnsFlush, responseType: "json" }),
  descriptor({ id: "dns.delayTest", method: "POST", path: ENDPOINTS.dnsDelayTest, responseType: "json" }),

  // ── Modules ─────────────────────────────────────────────────
  descriptor({
    id: "modules.list",
    method: "GET",
    path: ENDPOINTS.modules,
    responseType: "json",
    feature: "modules",
    // Same schema as SurgeClient.getModules — page parser parity.
    normalize: (raw) => parseOrThrow(modulesSchema, raw, ENDPOINTS.modules),
    summarize: (data) => data.enabled.length + " enabled",
  }),
  descriptor({ id: "modules.set", method: "POST", path: ENDPOINTS.modules, responseType: "json" }),

  // ── Scripting ───────────────────────────────────────────────
  descriptor({
    id: "scripting.list",
    method: "GET",
    path: ENDPOINTS.scripting,
    responseType: "json",
    feature: "scripts",
    // Same schema as SurgeClient.getScripts — page parser parity.
    normalize: (raw) => parseOrThrow(scriptingsSchema, raw, ENDPOINTS.scripting),
    summarize: (data) => data.scripts.length + " scripts",
  }),
  descriptor({ id: "scripting.evaluate", method: "POST", path: ENDPOINTS.scriptingEvaluate, responseType: "json" }),
  descriptor({ id: "scripting.cronEvaluate", method: "POST", path: ENDPOINTS.scriptingCronEvaluate, responseType: "json" }),

  // ── Profiles (Mac) ──────────────────────────────────────────
  descriptor({ id: "profiles.current", method: "GET", path: ENDPOINTS.profilesCurrent, responseType: "json" }),
  descriptor({ id: "profiles.reload", method: "POST", path: ENDPOINTS.profilesReload, responseType: "json" }),
  descriptor({ id: "profiles.list", method: "GET", path: MAC_ENDPOINTS.profiles, responseType: "json", platforms: ["macos"], minVersion: "4.0.6", normalize: parseMacProfiles, summarize: (data) => `${data.length} profiles` }),
  descriptor({ id: "profiles.check", method: "POST", path: "/v1/profiles/check", responseType: "json", platforms: ["macos"], minVersion: "4.0.6" }),
  descriptor({ id: "profiles.switch", method: "POST", path: "/v1/profiles/switch", responseType: "json", platforms: ["macos"] }),

  // ── Devices (Mac, 4.0.6+) ───────────────────────────────────
  descriptor({ id: "devices.list", method: "GET", path: MAC_ENDPOINTS.devices, responseType: "json", platforms: ["macos"], minVersion: "4.0.6", normalize: parseGatewayDevices, summarize: (data) => `${data.length} devices` }),
  descriptor({ id: "devices.update", method: "POST", path: "/v1/devices", responseType: "json", platforms: ["macos"], minVersion: "4.0.6" }),
  descriptor({ id: "devices.icon", method: "GET", path: "/v1/resources/devices-icon", responseType: "binary", platforms: ["macos"], minVersion: "4.0.6" }),

  // ── Events ──────────────────────────────────────────────────
  descriptor({
    id: "events.list",
    method: "GET",
    path: ENDPOINTS.events,
    responseType: "json",
    feature: "events",
    normalize: normalizeEvents,
    summarize: (data) => data.rawCount + " raw · " + data.validCount + " parsed · " + data.invalidCount + " invalid",
  }),

  // ── Metrics / diagnostics / advanced (documented for future P1/P2 UI) ──
  descriptor({
    id: "metrics.get",
    method: "GET",
    path: ENDPOINTS.metrics,
    responseType: "text",
    // Prometheus text format (iOS 5.22.0+ / Mac 6.9.0+) — NOT JSON.
    minVersion: "5.22.0",
    minVersions: { ios: "5.22.0", macos: "6.9.0" },
  }),
  descriptor({ id: "externalResources.list", method: "GET", path: ENDPOINTS.externalResources, responseType: "json", minVersions: { ios: "5.23.0", macos: "6.10.0" } }),
  descriptor({ id: "externalResources.update", method: "POST", path: ENDPOINTS.externalResourcesUpdate, responseType: "json", minVersions: { ios: "5.23.0", macos: "6.10.0" } }),
  descriptor({ id: "policies.avoided.list", method: "GET", path: ENDPOINTS.policiesAvoided, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "policies.avoided.set", method: "POST", path: ENDPOINTS.policiesAvoided, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "modules.detail", method: "GET", path: ENDPOINTS.modulesDetail, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "profiles.sections", method: "GET", path: ENDPOINTS.profilesSections, responseType: "json", minVersions: { ios: "6.1.0", tvos: "6.1.0", macos: "6.11.0" } }),
  descriptor({ id: "profiles.section.get", method: "GET", path: ENDPOINTS.profilesSection, responseType: "json", minVersions: { ios: "6.1.0", tvos: "6.1.0", macos: "6.11.0" } }),
  descriptor({ id: "profiles.section.set", method: "POST", path: ENDPOINTS.profilesSection, responseType: "json", minVersions: { ios: "6.1.0", tvos: "6.1.0", macos: "6.11.0" } }),
  descriptor({ id: "capture.filters.get", method: "GET", path: ENDPOINTS.captureFilters, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "capture.filters.set", method: "POST", path: ENDPOINTS.captureFilters, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "capture.sessions.list", method: "GET", path: ENDPOINTS.captureSessions, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "capture.sessions.requests", method: "GET", path: ENDPOINTS.captureSessionRequests, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "capture.sessions.data", method: "GET", path: ENDPOINTS.captureSessionData, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.11.0" } }),
  descriptor({ id: "traffic.speed", method: "GET", path: ENDPOINTS.trafficSpeed, responseType: "json", minVersions: { ios: "6.1.0", macos: "6.13.0" } }),
  descriptor({ id: "diagnosticSettings.get", method: "GET", path: ENDPOINTS.diagnosticSettings, responseType: "json", minVersions: { ios: "6.1.0", macos: "6.13.0" } }),
  descriptor({ id: "diagnosticSettings.set", method: "POST", path: ENDPOINTS.diagnosticSettings, responseType: "json", minVersions: { ios: "6.1.0", macos: "6.13.0" } }),
  descriptor({ id: "ponte.restart", method: "POST", path: ENDPOINTS.ponteRestart, responseType: "json", minVersions: { ios: "6.0.0", macos: "6.12.0" } }),
  descriptor({
    id: "geoip.get",
    method: "GET",
    path: ENDPOINTS.geoip,
    responseType: "json",
    minVersions: { ios: "5.23.0", macos: "6.10.0" },
    probeParams: { ip: "1.1.1.1" },
    // Same passthrough parser as SurgeClient.getGeoIp (handles official nullable fields).
    normalize: (raw) => parseOrThrow(geoipResponseSchema, raw, ENDPOINTS.geoip),
    summarize: (data) => {
      const parts = [
        data.country ?? data.iso,
        typeof data.asn === "number" ? `AS${data.asn}` : null,
        data.organization ?? data.isp,
      ].filter((part): part is string => Boolean(part && part.trim()));
      return parts.length > 0 ? parts.join(" · ") : "0 geo fields";
    },
  }),
  descriptor({ id: "features.systemProxy.set", method: "POST", path: MAC_ENDPOINTS.systemProxy, responseType: "json", platforms: ["macos"] }),
  descriptor({ id: "features.enhancedMode.set", method: "POST", path: MAC_ENDPOINTS.enhancedMode, responseType: "json", platforms: ["macos"] }),
  descriptor({ id: "log.level", method: "POST", path: ENDPOINTS.logLevel, responseType: "json", minVersions: { ios: "6.1.0", macos: "6.13.0" } }),
  descriptor({ id: "mitm.ca", method: "GET", path: ENDPOINTS.mitmCa, responseType: "binary" }),
  descriptor({ id: "engine.stop", method: "POST", path: ENDPOINTS.engineStop, responseType: "json", platforms: ["ios", "macos"] }),
  descriptor({ id: "features.systemProxy", method: "GET", path: MAC_ENDPOINTS.systemProxy, responseType: "json", platforms: ["macos"], normalize: parseMacFeature, summarize: (data) => data.enabled ? "开启" : "关闭" }),
  descriptor({ id: "features.enhancedMode", method: "GET", path: MAC_ENDPOINTS.enhancedMode, responseType: "json", platforms: ["macos"], normalize: parseMacFeature, summarize: (data) => data.enabled ? "开启" : "关闭" }),
];

function asRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  throwParse("Expected object");
}

function throwParse(reason: string): never {
  throw new Error(reason);
}