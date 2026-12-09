/** Real Surge HTTP API data shapes (verified against Surge manual + YASD). */

export interface FeatureState {
  mitm: boolean;
  rewrite: boolean;
  scripting: boolean;
  capture: boolean;
}

/** GET /v1/outbound -> {"mode": "rule"} */
export type OutboundMode = "direct" | "proxy" | "rule";

/** GET /v1/outbound/global -> {"policy": "..."} */
export interface GlobalOutbound {
  policy: string;
}

/**
 * GET /v1/traffic
 * Rates are per-connector/per-interface maps; in/out are cumulative bytes.
 */
export interface Traffic {
  startTime: number;
  interface: Record<string, ConnectorTraffic>;
  connector: Record<string, ConnectorTraffic>;
}

export interface ConnectorTraffic {
  outCurrentSpeed: number;
  in: number;
  inCurrentSpeed: number;
  outMaxSpeed: number;
  out: number;
  inMaxSpeed: number;
  /** Bytes (in + out) carried by proxy tests rather than real requests (Mac 6.11+ / iOS 6.0+). */
  testBytes?: number;
  statistics?: ConnectorStat[];
}

/** GET /v1/traffic/speed (Mac 6.13.0+ / iOS 6.1.0+) */
export interface TrafficSpeed {
  in: number;
  out: number;
  downloadSpeedHistory: number[];
  uploadSpeedHistory: number[];
}

export interface ConnectorStat {
  rttcur: number;
  rttvar: number;
  srtt: number;
  txpackets: number;
  txretransmitpackets: number;
}

/** Aggregated traffic for display (summed over all interfaces). */
export interface TrafficSummary {
  uploadRate: number;
  downloadRate: number;
  totalUpload: number;
  totalDownload: number;
  /** Session start (epoch ms or s, raw from API — normalize before comparing). */
  startTime?: number;
}

/**
 * GET /v1/policies -> { "policy-groups": string[], proxies: string[] }
 */
export interface Policies {
  "external-policies"?: Array<{ name: string; group: string; identifier: string }>;
  "policy-groups": string[];
  proxies: string[];
}

/**
 * GET /v1/policy_groups -> { [groupName]: Policy[] }
 */
export type PolicyGroups = Record<string, Policy[]>;

export interface Policy {
  name: string;
  typeDescription: string;
  isGroup?: boolean;
  lineHash?: string;
}

/** GET /v1/policy_groups/select?group_name=X -> {"policy": "..."} */
export interface GroupSelection {
  policy: string;
}

/** POST /v1/policy_groups/test -> {"available": [...]} */
export interface GroupTestResult {
  /** Reachable policy names derived from the POST response. */
  available: string[];
  /** Per-policy latency normalized from Surge's `receive` field. */
  results: Record<string, PolicyTestEntry>;
  /** URL-test groups may select and return a winner automatically. */
  winner?: string;
}

/**
 * GET /v1/policy_groups/test_results ->
 * { [groupName]: { [policyName]: { ok, latency } } }
 * Latency may be a number (ms) or a "Timeout"-like string on older Surge builds.
 */
export interface PolicyBenchmarkResult {
  lastTestScoreInMS: number;
  lastTestDate?: number;
  lastTestErrorMessage?: string | null;
  testing?: number;
}

export type PolicyBenchmarkResults = Record<string, PolicyBenchmarkResult>;

export interface PolicyTestEntry {
  ok?: boolean;
  latency?: number | string | null;
}

export type PolicyGroupTestResults = Record<string, Record<string, PolicyTestEntry>>;

/**
 * GET /v1/requests/recent | /v1/requests/active -> { requests: RequestItem[] }
 */
export interface RecentRequests {
  requests: RequestItem[];
}

export interface RequestItem {
  id: number;
  remoteAddress: string;
  inMaxSpeed: number;
  notes?: string[];
  inCurrentSpeed: number;
  failed: 1 | 0 | boolean;
  /** Free-form status string — Surge versions differ ("Active", "Completed", ...). */
  status?: string | null;
  outCurrentSpeed: number;
  completed: 1 | 0 | boolean;
  modified: 1 | 0 | boolean;
  sourcePort: number;
  completedDate: number;
  outBytes: number;
  sourceAddress: string;
  localAddress: string;
  requestHeader?: string;
  policyName: string;
  inBytes: number;
  method: string;
  pid: number;
  replica: 1 | 0 | boolean;
  rule: string;
  startDate: number;
  setupCompletedDate: number;
  outMaxSpeed: number;
  processPath?: string;
  URL: string;
  timingRecords?: Array<{ durationInMillisecond: number; name: string }>;
  lastUpdated?: string;
  /**
   * Surge exposes these on newer builds (tvOS/iOS/macOS drift).
   * Optional because older builds omit them — never assume their presence.
   */
  protocol?: string;
  hostname?: string;
  destPort?: number;
  /**
   * Original API record (post-parse, passthrough). Keeps platform-specific
   * fields that this build of the console does not model yet, so a future
   * Surge/Apple TV field never gets silently dropped by the Zod parse.
   */
  raw?: unknown;
}

/**
 * GET /v1/geoip?ip=… (Mac 6.10.0+ / iOS 5.23.0+).
 * Official fields: address, country (ISO alpha-2 or null), asn (number or null),
 * organization (string or null), geoip-db-date, asn-db-date.
 * Legacy optional fields (iso/region/city/isp) stay supported for backwards compatibility.
 */
export interface GeoIpInfo {
  address?: string | null;
  country?: string | null;
  asn?: number | null;
  organization?: string | null;
  "geoip-db-date"?: number | null;
  "asn-db-date"?: number | null;
  iso?: string | null;
  region?: string | null;
  city?: string | null;
  isp?: string | null;
  [key: string]: unknown;
}

/**
 * GET /v1/events -> { events: [...] }
 * type: 0 = info, 1 = warn, 2 = error (per YASD rendering)
 */
export interface EventList {
  events: SurgeEventItem[];
}

export interface SurgeEventItem {
  identifier: string;
  date: string;
  type: number;
  allowDismiss: number;
  content: string;
}

export type EventLevel = "info" | "warn" | "error";

/** GET /v1/dns -> { local: [...], dnsCache: [...] } */
export interface DnsResult {
  local: DnsLocalEntry[];
  dnsCache: DnsCacheEntry[];
}

export interface DnsLocalEntry {
  data: string | null;
  comment: string | null;
  domain: string | null;
  source: string | null;
  server: string | null;
  /** Original API record — keeps platform-specific fields from being lost. */
  raw?: unknown;
}

export interface DnsCacheEntry {
  timeCost?: number;
  path?: string;
  data: string[];
  domain: string;
  server?: string;
  expiresTime?: number;
  /** Original API record — keeps platform-specific fields from being lost. */
  raw?: unknown;
}

/** Rich module metadata returned by GET /v1/modules (Mac 6.11.0+ / iOS 6.0.0+). */
export interface ModuleMetadata {
  name: string;
  enabled: boolean;
  type?: "internal" | "local" | "installed" | string;
  path?: string | null;
  description?: string | null;
  category?: string | null;
  header?: Record<string, string>;
  arguments?: string[];
  "updated-at"?: number | null;
  sections?: Record<string, number>;
  "load-error"?: string | null;
}

/** GET /v1/modules/detail?name=... (Mac 6.11.0+ / iOS 6.0.0+) */
export interface ModuleDetail extends ModuleMetadata {
  text: string;
}

/** GET /v1/modules -> { enabled: string[], available: string[], modules?: ModuleMetadata[] } */
export interface Modules {
  enabled: string[];
  available: string[];
  modules?: ModuleMetadata[];
}

export interface ModuleInfo {
  name: string;
  enabled: boolean;
  type?: string;
  path?: string | null;
  description?: string | null;
  category?: string | null;
  header?: Record<string, string>;
  arguments?: string[];
  updatedAt?: number | null;
  sections?: Record<string, number>;
  loadError?: string | null;
}

/** GET /v1/scripting -> { scripts: [...] } */
export interface Scriptings {
  scripts: ScriptItem[];
}

export interface ScriptItem {
  name: string;
  type: string;
  path: string;
}

/** GET /v1/rules -> RuleInfo[] (normalized; extra fields kept as raw) */
export interface RuleInfo {
  type?: string;
  content?: string;
  policy?: string;
  /** Original API record — survives field drift across Surge builds. */
  raw?: unknown;
}

/**
 * GET /v1/profiles/current?sensitive=0
 * Modern Surge returns { name, profile, originalProfile }; some versions return raw text.
 */
export interface ProfileInfo {
  name: string;
  profile: string;
  originalProfile: string;
}

/** GET /v1/policies/avoided & POST /v1/policies/avoided (Mac 6.11.0+ / iOS 6.0.0+) */
export interface AvoidedPolicies {
  policies: string[];
}

/** GET /v1/policies/detail?policy_name=... */
export type PolicyDetail = Record<string, unknown>;

/** GET /v1/external_resources (Mac 6.10.0+ / iOS 5.23.0+) */
export interface ExternalResource {
  path: string;
  type: "ruleset" | "domainset" | "script" | "policy-group" | "data" | string;
  key: string;
  local: boolean;
  ready: boolean;
  updatedAt?: number;
  updating?: boolean;
  fromModule?: string | null;
  error?: string | null;
}

export interface ExternalResourcesResponse {
  defines: ExternalResource[];
}

/** POST /v1/external_resources/update -> { [key]: "success" | errorMessage } */
export type ExternalResourcesUpdateResult = Record<string, string>;

/** GET /v1/profiles/sections (Mac 6.11.0+ / iOS & tvOS 6.1.0+) */
export interface ProfileSectionSummary {
  name: string;
  file?: string;
  editable?: boolean;
  readonlyReason?: string | null;
  revision?: string;
  [key: string]: unknown;
}

export interface ProfileSectionContent {
  name: string;
  content: string;
  revision?: string;
  file?: string;
  editable?: boolean;
  [key: string]: unknown;
}

export interface ProfileSectionSaveResult {
  file?: string;
  changed?: boolean;
  revision?: string;
  [key: string]: unknown;
}

/** GET / POST /v1/capture/filters (Mac 6.11.0+ / iOS 6.0.0+) */
export type CaptureFilterScope = "in-memory" | "on-disk";
export type CaptureFilterType = "off" | "with-keywords" | "without-keywords" | "pattern";

export interface CaptureFilterConfig {
  httpOnly: boolean;
  hideCrashReporterRequests: boolean;
  hideAppleRequests: boolean;
  hideUDP: boolean;
  type: CaptureFilterType | string;
  keywords: string[];
  disabledKeywords: string[];
}

export interface CaptureFiltersState {
  active: CaptureFilterScope | string;
  filters: Record<string, CaptureFilterConfig>;
}

export interface CaptureFilterPatch {
  scope: CaptureFilterScope;
  httpOnly?: boolean;
  hideCrashReporterRequests?: boolean;
  hideAppleRequests?: boolean;
  hideUDP?: boolean;
  type?: CaptureFilterType;
  keywords?: string[];
  disabledKeywords?: string[];
}

/** GET /v1/capture/sessions* (Mac 6.11.0+ / iOS 6.0.0+) */
export interface CaptureSessionSummary {
  name: string;
  active: boolean;
  createdDate?: number;
  requestCount?: number;
  size?: number;
  source?: string;
  startDate?: number;
  endDate?: number;
  endReason?: string;
  limits?: { time?: number; size?: number; requestCount?: number };
  filter?: Partial<CaptureFilterConfig>;
}

export interface CaptureSessionRequest extends RequestItem {
  key: string;
}

export interface CaptureSessionRequestsResponse {
  session: string;
  active: boolean;
  total: number;
  matched?: number;
  offset: number;
  returned: number;
  requests: CaptureSessionRequest[];
}

export interface CaptureSessionDataResponse {
  session: string;
  key: string;
  type: "request" | "response";
  length: number;
  offset: number;
  truncated: boolean;
  data: string;
}

/** GET / POST /v1/diagnostic-settings (Mac 6.13.0+ / iOS 6.1.0+) */
export type SurgeLogLevel = "verbose" | "info" | "notify" | "warning";

export interface DiagnosticSettings {
  "log-level"?: SurgeLogLevel | string;
  "log-file-size-limit"?: number;
  "debug-cpu-usage"?: boolean;
  "ponte-debug-notification"?: boolean;
  [key: string]: unknown;
}