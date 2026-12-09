/**
 * Unified React Query key factory — every Surge query/mutation key is
 * namespaced by the active connection id so cache entries never bleed
 * between multiple Surge instances (Fix 04).
 *
 * Usage: surgeKeys.traffic(connectionId) -> ["surge", id, "traffic"]
 * The id is null for demo mode — still a stable, distinct namespace.
 */
export const surgeKeys = {
  root: (connectionId: string | null) => ["surge", connectionId ?? "__demo__"] as const,
  traffic: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "traffic"] as const,
  activeRequests: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "requests", "active"] as const,
  recentRequests: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "requests", "recent"] as const,
  events: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "events"] as const,
  /** Persisted events-history browser (GET /api/events-history), keyed by connection + filters. */
  eventsHistory: (connectionId: string | null, level: "all" | "warning" | "error", q: string) =>
    [...surgeKeys.root(connectionId), "events-history", level, q] as const,
  outbound: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "outbound"] as const,
  outboundGlobal: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "outbound-global"] as const,
  trafficSpeed: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "traffic-speed"] as const,
  policyGroups: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "policy-groups"] as const,
  policyAvoided: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "policy-avoided"] as const,
  policyDetail: (connectionId: string | null, policyName: string) =>
    [...surgeKeys.root(connectionId), "policy-detail", policyName] as const,
  policyTestResults: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "policy-test-results"] as const,
  policySelections: (connectionId: string | null, groupNames: string[]) =>
    [...surgeKeys.root(connectionId), "policy-selections", groupNames] as const,
  features: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "features"] as const,
  dns: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "dns"] as const,
  modules: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "modules"] as const,
  moduleDetail: (connectionId: string | null, name: string) =>
    [...surgeKeys.root(connectionId), "module-detail", name] as const,
  scripts: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "scripts"] as const,
  profile: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "profile"] as const,
  profileSections: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "profile-sections"] as const,
  profileSection: (connectionId: string | null, name: string) =>
    [...surgeKeys.root(connectionId), "profile-section", name] as const,
  externalResources: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "external-resources"] as const,
  captureFilters: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "capture-filters"] as const,
  captureSessions: (connectionId: string | null, includeSize: boolean) =>
    [...surgeKeys.root(connectionId), "capture-sessions", includeSize] as const,
  captureSessionRequests: (connectionId: string | null, session: string, filter: string, offset: number) =>
    [...surgeKeys.root(connectionId), "capture-session-requests", session, filter, offset] as const,
  diagnosticSettings: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "diagnostic-settings"] as const,
  rules: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "rules"] as const,
  capability: (connectionId: string | null, platformOverride?: string, connectionFingerprint?: string) =>
    [...surgeKeys.root(connectionId), "capability", platformOverride ?? "auto", connectionFingerprint ?? "default"] as const,
  health: (connectionId: string | null) =>
    [...surgeKeys.root(connectionId), "health"] as const,
} as const;
