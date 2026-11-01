import axios from "axios";
import { z } from "zod";

const authStateSchema = z.object({ initialized: z.boolean(), authenticated: z.boolean(), sessionExpiresAt: z.string().nullable() });
const healthSchema = z.object({ status: z.literal("ok"), database: z.enum(["ok", "error"]), initialized: z.boolean() });
const errorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
const connectionSchema = z.object({ id: z.string(), name: z.string(), protocol: z.enum(["http", "https"]), host: z.string(), port: z.number(), platform: z.enum(["ios", "tvos", "macos"]).nullable(), hasApiKey: z.boolean(), createdAt: z.string(), updatedAt: z.string() });
const connectionTestSchema = z.object({ reachable: z.boolean(), authenticated: z.boolean(), latencyMs: z.number().nullable(), statusCode: z.number().nullable() });
const channelProviderSchema = z.enum(["bark", "webhook"]);
const channelSchema = z.object({ id: z.string(), provider: channelProviderSchema, name: z.string(), enabled: z.boolean(), configured: z.boolean(), createdAt: z.string(), updatedAt: z.string() });
const ruleSchema = z.object({ id: z.string(), channelId: z.string(), eventType: z.string(), enabled: z.boolean(), cooldownSeconds: z.number(), quietStart: z.string().nullable(), quietEnd: z.string().nullable(), timeZone: z.string(), updatedAt: z.string() });
const historySchema = z.object({ id: z.string(), channelId: z.string().nullable(), eventType: z.string(), fingerprint: z.string(), title: z.string(), body: z.string(), status: z.enum(["sent", "error", "suppressed"]), errorMessage: z.string().nullable(), createdAt: z.string() });
// GET /api/notifications/history — filtered rows plus 30-day unfiltered counts.
const historyCountsSchema = z.object({ sent: z.number(), error: z.number(), suppressed: z.number() });
const historyResponseSchema = z.object({ history: z.array(historySchema), counts: historyCountsSchema });
// PATCH /api/automation/jobs/:id — dns-health accepts an optional config block.
const jobConfigSchema = z.object({ domains: z.array(z.string()), thresholdMs: z.number() });
const jobSchema = z.object({ id: z.string(), type: z.string(), connectionId: z.string().nullable(), enabled: z.boolean(), intervalSeconds: z.number(), nextRunAt: z.string(), lastRunAt: z.string().nullable(), config: jobConfigSchema.optional() });
const runSchema = z.object({ id: z.string(), jobId: z.string(), status: z.enum(["success", "error", "skipped"]), startedAt: z.string(), finishedAt: z.string(), durationMs: z.number(), message: z.string().nullable() });
const retentionSettingsSchema = z.object({
  metricsRawDays: z.number().int(),
  policyTrafficDays: z.number().int(),
  healthRawDays: z.number().int(),
  trafficFiveMinuteDays: z.number().int(),
  trafficHourlyDays: z.number().int(),
  jobRunsDays: z.number().int(),
  notificationHistoryDays: z.number().int(),
  profileSnapshotsDays: z.number().int(),
});
const buildIdentitySchema = z.object({ version: z.string(), commit: z.string(), branch: z.string() });
const remoteBuildIdentitySchema = z.object({
  version: z.string().nullable(), commit: z.string().nullable(), branch: z.string(), publishedAt: z.string().nullable(), url: z.string().nullable(),
});
const updateCheckSchema = z.object({
  status: z.enum(["unconfigured", "current", "update-available", "unknown", "error"]),
  source: z.enum(["github", "manifest"]).nullable(),
  current: buildIdentitySchema,
  latest: remoteBuildIdentitySchema.nullable(),
  checkedAt: z.string().nullable(),
  message: z.string(),
});
const backupInfoSchema = z.object({ id: z.string(), source: z.enum(["scheduled", "manual", "restore-point"]), createdAt: z.string(), sizeBytes: z.number() });
// GET/PUT /api/automation/backups/settings — retention cap enforced server-side (3..100).
const backupSettingsSchema = z.object({ maxBackups: z.number() });
// GET /api/auth/sessions — browser sessions held against the Core data PIN.
const coreSessionSchema = z.object({ sid: z.string(), createdAt: z.string(), lastSeenAt: z.string(), ip: z.string(), current: z.boolean() });
const sessionsResponseSchema = z.object({ sessions: z.array(coreSessionSchema) });
const backupValidationSchema = backupInfoSchema.extend({ valid: z.boolean(), quickCheck: z.string(), schemaVersion: z.number().nullable(), sha256: z.string().length(64) });
const restorePreparationSchema = z.object({ backup: backupValidationSchema, safetyBackup: backupValidationSchema, restartRequired: z.literal(true) });
const trafficRangeSchema = z.enum(["24h", "7d", "30d", "90d", "365d"]);
const trafficRollupPointSchema = z.object({
  bucketSeconds: z.number(), bucketStart: z.string(), sampleCount: z.number(), avgUploadRate: z.number(), avgDownloadRate: z.number(),
  maxUploadRate: z.number(), maxDownloadRate: z.number(), uploadBytesDelta: z.number(), downloadBytesDelta: z.number(),
});
const trafficAnalyticsSchema = z.object({ connectionId: z.string(), range: trafficRangeSchema, points: z.array(trafficRollupPointSchema) });
const policyTrafficStatSchema = z.object({
  name: z.string(), downloadBytes: z.number(), uploadBytes: z.number(), totalBytes: z.number(), sampleCount: z.number(), lastSeenAt: z.string(),
});
const runtimeCapabilitySchema = z.object({
  endpoint: z.literal("/v1/metrics"),
  status: z.enum(["supported", "unsupported", "unparseable", "unknown"]),
  httpStatus: z.number().nullable(),
  probedAt: z.string().nullable(),
  retryAt: z.string().nullable(),
});
const policyTrafficAnalyticsSchema = z.object({ connectionId: z.string(), range: trafficRangeSchema, policies: z.array(policyTrafficStatSchema), capability: runtimeCapabilitySchema });
const healthRangeSchema = z.enum(["24h", "7d"]);
const dnsTrendPointSchema = z.object({ sampledAt: z.string(), domain: z.string(), delayMs: z.number(), apiLatencyMs: z.number().nullable() });
const dnsAnalyticsSchema = z.object({ connectionId: z.string(), range: healthRangeSchema, points: z.array(dnsTrendPointSchema) });
const policyHealthStatSchema = z.object({
  key: z.string(), name: z.string(), groups: z.array(z.string()), sampleCount: z.number(), reachableCount: z.number(),
  availabilityPercent: z.number(), p50Ms: z.number().nullable(), p95Ms: z.number().nullable(), lastLatencyMs: z.number().nullable(),
  lastReachable: z.boolean(), lastSampledAt: z.string(),
});
const policyHealthAnalyticsSchema = z.object({ connectionId: z.string(), range: healthRangeSchema, nodes: z.array(policyHealthStatSchema) });
const policyHealthCollectorRunSchema = z.object({
  status: z.enum(["success", "error", "skipped"]), finishedAt: z.string(), message: z.string().nullable(),
});
const policyHealthCollectorSampleSchema = z.object({
  sampledAt: z.string(), nodeCount: z.number(), reachableCount: z.number(), latencySampleCount: z.number(), degraded: z.boolean(),
});
// GET /api/node-quality/history — per-node latency samples, ASC by sampledAt.
const nodeQualityHistoryPointSchema = z.object({ sampledAt: z.string(), latencyMs: z.number().nullable() });
const nodeQualityHistorySchema = z.object({ connectionId: z.string(), node: z.string(), points: z.array(nodeQualityHistoryPointSchema) });
// GET/PUT /api/traffic-thresholds — per-connection daily traffic alert limit.
const trafficThresholdSchema = z.object({ connectionId: z.string(), bytesPerDay: z.number() });
const trafficThresholdsSchema = z.object({ thresholds: z.array(trafficThresholdSchema) });
const policyHealthStatusSchema = z.object({
  connectionId: z.string(),
  lastRun: policyHealthCollectorRunSchema.nullable(),
  lastSample: policyHealthCollectorSampleSchema.nullable(),
  nextRunAt: z.string().nullable(),
});
const errorTrendPointSchema = z.object({ bucketStart: z.string(), surgeWarnings: z.number(), surgeErrors: z.number(), jobFailures: z.number(), total: z.number() });
const errorAnalyticsSchema = z.object({ connectionId: z.string(), range: healthRangeSchema, points: z.array(errorTrendPointSchema), notificationFailuresGlobal: z.number() });
const runtimeTrendPointSchema = z.object({
  sampledAt: z.string(), source: z.enum(["metrics", "traffic"]), uptimeSeconds: z.number().nullable(), memoryBytes: z.number().nullable(),
  activeRequests: z.number().nullable(), dnsCacheEntries: z.number().nullable(), activeBans: z.number().nullable(),
});
const runtimeAnalyticsSchema = z.object({ connectionId: z.string(), range: healthRangeSchema, points: z.array(runtimeTrendPointSchema), capability: runtimeCapabilitySchema });
const profileSnapshotSchema = z.object({
  id: z.string(), connectionId: z.string(), sha256: z.string().length(64), profileName: z.string(),
  source: z.enum(["scheduled", "manual", "reload"]), capturedAt: z.string(), sizeBytes: z.number(),
});
const profileSnapshotDetailSchema = profileSnapshotSchema.extend({ content: z.string() });
const profileCaptureSchema = z.object({ snapshot: profileSnapshotSchema, created: z.boolean() });
const profileDiffChunkSchema = z.object({ oldStartLine: z.number(), newStartLine: z.number(), removed: z.array(z.string()), added: z.array(z.string()) });
const profileDiffSchema = z.object({
  from: profileSnapshotSchema, to: profileSnapshotSchema, changed: z.boolean(), addedLines: z.number(), removedLines: z.number(),
  truncated: z.boolean(), chunks: z.array(profileDiffChunkSchema),
});
// GET /api/events-history — persisted warning/error Surge events with cursor pagination.
const eventsHistoryEventSchema = z.object({
  identifier: z.string().nullable(), date: z.string(), type: z.number(),
  level: z.enum(["warning", "error", "info"]), content: z.string(), sampledAt: z.string(),
});
const eventsHistorySchema = z.object({
  connectionId: z.string(), events: z.array(eventsHistoryEventSchema), nextCursor: z.string().nullable(),
});

export type CoreAuthState = z.infer<typeof authStateSchema>;
export type CoreHealth = z.infer<typeof healthSchema>;
export type CoreConnection = z.infer<typeof connectionSchema>;
export type CoreConnectionTest = z.infer<typeof connectionTestSchema>;
export type NotificationChannel = z.infer<typeof channelSchema>;
export type NotificationChannelProvider = z.infer<typeof channelProviderSchema>;
export type NotificationRule = z.infer<typeof ruleSchema>;
export type NotificationHistory = z.infer<typeof historySchema>;
export type NotificationHistoryCounts = z.infer<typeof historyCountsSchema>;
export type NotificationHistoryResponse = z.infer<typeof historyResponseSchema>;
export type ScheduledJob = z.infer<typeof jobSchema>;
export type JobRun = z.infer<typeof runSchema>;
export type RetentionSettings = z.infer<typeof retentionSettingsSchema>;
export type BuildIdentity = z.infer<typeof buildIdentitySchema>;
export type UpdateCheck = z.infer<typeof updateCheckSchema>;
export type BackupInfo = z.infer<typeof backupInfoSchema>;
export type BackupSettings = z.infer<typeof backupSettingsSchema>;
export type CoreSession = z.infer<typeof coreSessionSchema>;
export type CoreSessionsResponse = z.infer<typeof sessionsResponseSchema>;
export type JobConfig = z.infer<typeof jobConfigSchema>;
export type BackupValidation = z.infer<typeof backupValidationSchema>;
export type RestorePreparation = z.infer<typeof restorePreparationSchema>;
export type TrafficAnalyticsRange = z.infer<typeof trafficRangeSchema>;
export type TrafficRollupPoint = z.infer<typeof trafficRollupPointSchema>;
export type TrafficAnalytics = z.infer<typeof trafficAnalyticsSchema>;
export type PolicyTrafficStat = z.infer<typeof policyTrafficStatSchema>;
export type PolicyTrafficAnalytics = z.infer<typeof policyTrafficAnalyticsSchema>;
export type HealthAnalyticsRange = z.infer<typeof healthRangeSchema>;
export type DnsTrendPoint = z.infer<typeof dnsTrendPointSchema>;
export type DnsAnalytics = z.infer<typeof dnsAnalyticsSchema>;
export type PolicyHealthStat = z.infer<typeof policyHealthStatSchema>;
export type PolicyHealthAnalytics = z.infer<typeof policyHealthAnalyticsSchema>;
export type PolicyHealthCollectorRun = z.infer<typeof policyHealthCollectorRunSchema>;
export type PolicyHealthCollectorSample = z.infer<typeof policyHealthCollectorSampleSchema>;
export type PolicyHealthCollectorStatus = z.infer<typeof policyHealthStatusSchema>;
export type NodeQualityHistoryPoint = z.infer<typeof nodeQualityHistoryPointSchema>;
export type NodeQualityHistory = z.infer<typeof nodeQualityHistorySchema>;
export type TrafficThreshold = z.infer<typeof trafficThresholdSchema>;
export type TrafficThresholds = z.infer<typeof trafficThresholdsSchema>;
export type ErrorTrendPoint = z.infer<typeof errorTrendPointSchema>;
export type ErrorAnalytics = z.infer<typeof errorAnalyticsSchema>;
export type RuntimeTrendPoint = z.infer<typeof runtimeTrendPointSchema>;
export type RuntimeCapability = z.infer<typeof runtimeCapabilitySchema>;
export type RuntimeAnalytics = z.infer<typeof runtimeAnalyticsSchema>;
export type ProfileSnapshot = z.infer<typeof profileSnapshotSchema>;
export type ProfileSnapshotDetail = z.infer<typeof profileSnapshotDetailSchema>;
export type ProfileCaptureResult = z.infer<typeof profileCaptureSchema>;
export type ProfileDiff = z.infer<typeof profileDiffSchema>;
export type CoreEventsHistoryEvent = z.infer<typeof eventsHistoryEventSchema>;
export type CoreEventsHistory = z.infer<typeof eventsHistorySchema>;
export type CoreEventsHistoryLevel = CoreEventsHistoryEvent["level"];

export interface CoreConnectionInput { id?: string; name: string; protocol: "http" | "https"; host: string; port: number; platform?: "ios" | "tvos" | "macos" | null; apiKey?: string }
export class CoreApiError extends Error { constructor(public readonly code: string, public readonly status: number | null, message: string) { super(message); this.name = "CoreApiError"; } }

const client = axios.create({ baseURL: "/api", timeout: 15_000, withCredentials: true, headers: { Accept: "application/json" } });
function normalizeError(error: unknown): CoreApiError {
  if (axios.isAxiosError(error)) { const parsed = errorSchema.safeParse(error.response?.data); if (parsed.success) return new CoreApiError(parsed.data.error.code, error.response?.status ?? null, parsed.data.error.message); if (!error.response) return new CoreApiError("core_unavailable", null, "无法连接 Surge LAN Console Core。"); return new CoreApiError("core_request_failed", error.response.status, "Core 请求失败。"); }
  return new CoreApiError("core_unknown_error", null, "Core 请求发生未知错误。");
}
async function request<T>(work: () => Promise<{ data: unknown }>, schema: z.ZodType<T>): Promise<T> {
  try { const response = await work(); return schema.parse(response.data); }
  catch (error) { if (error instanceof CoreApiError) throw error; if (error instanceof z.ZodError) throw new CoreApiError("core_invalid_response", null, "Core 返回了无法识别的数据格式。"); throw normalizeError(error); }
}

const mcpOverviewSchema = z.object({ protocol: z.string(), tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: z.record(z.string(), z.unknown()), callable: z.boolean() })) });
export type McpOverview = z.infer<typeof mcpOverviewSchema>;

export const coreApi = {
  inspectMcp: (connectionId: string): Promise<McpOverview> => request(() => client.post(`/connections/${encodeURIComponent(connectionId)}/mcp/inspect`, {}), mcpOverviewSchema),
  callMcp: (connectionId: string, name: string, args: Record<string, unknown>): Promise<{ result: Record<string, unknown> }> => request(() => client.post(`/connections/${encodeURIComponent(connectionId)}/mcp/call`, { name, arguments: args }), z.object({ result: z.record(z.string(), z.unknown()) })),
  getHealth: (): Promise<CoreHealth> => request(() => client.get("/health"), healthSchema),
  getAuthState: (): Promise<CoreAuthState> => request(() => client.get("/auth/state"), authStateSchema),
  setup: (password: string, confirmPassword: string): Promise<CoreAuthState> => request(() => client.post("/auth/setup", { password, confirmPassword }), authStateSchema),
  unlock: (password: string): Promise<CoreAuthState> => request(() => client.post("/auth/unlock", { password }), authStateSchema),
  lock: (): Promise<CoreAuthState> => request(() => client.post("/auth/lock"), authStateSchema),
  // Wrong current password → 401 (CoreApiError, status 401); weak new → 400.
  changePassword: (currentPassword: string, newPassword: string): Promise<{ ok: boolean }> => request(
    () => client.post("/auth/change-password", { currentPassword, newPassword }),
    z.object({ ok: z.boolean() }),
  ),
  listSessions: (): Promise<CoreSessionsResponse> => request(() => client.get("/auth/sessions"), sessionsResponseSchema),
  revokeSession: (sid: string): Promise<{ ok: boolean }> => request(() => client.delete(`/auth/sessions/${encodeURIComponent(sid)}`), z.object({ ok: z.boolean() })),
  checkForUpdates: (current: BuildIdentity, refresh = false): Promise<UpdateCheck> => request(
    () => client.get("/update-check", { params: { version: current.version, commit: current.commit, branch: current.branch, ...(refresh ? { refresh: 1 } : {}) } }),
    updateCheckSchema,
  ),
  listConnections: (): Promise<CoreConnection[]> => request(() => client.get("/connections"), z.array(connectionSchema)),
  createConnection: (input: CoreConnectionInput): Promise<CoreConnection> => request(() => client.post("/connections", input), connectionSchema),
  updateConnection: (id: string, input: Partial<CoreConnectionInput>): Promise<CoreConnection> => request(() => client.patch(`/connections/${encodeURIComponent(id)}`, input), connectionSchema),
  deleteConnection: (id: string): Promise<{ deleted: boolean }> => request(() => client.delete(`/connections/${encodeURIComponent(id)}`), z.object({ deleted: z.boolean() })),
  importConnections: (connections: CoreConnectionInput[]): Promise<{ imported: number; skipped: number }> => request(() => client.post("/connections/import", { connections }), z.object({ imported: z.number(), skipped: z.number() })),
  testConnection: (id: string): Promise<CoreConnectionTest> => request(() => client.post(`/connections/${encodeURIComponent(id)}/test`), connectionTestSchema),

  listNotificationChannels: (): Promise<NotificationChannel[]> => request(() => client.get("/notifications/channels"), z.array(channelSchema)),
  // provider selects the transport; `token` is write-only (webhook auth) —
  // responses never echo it back, only the `configured` flag.
  createNotificationChannel: (input: { name: string; endpoint: string; provider?: NotificationChannelProvider; token?: string; enabled?: boolean }): Promise<NotificationChannel> => request(() => client.post("/notifications/channels", input), channelSchema),
  updateNotificationChannel: (id: string, input: { name?: string; endpoint?: string; provider?: NotificationChannelProvider; token?: string; enabled?: boolean }): Promise<NotificationChannel> => request(() => client.patch(`/notifications/channels/${encodeURIComponent(id)}`, input), channelSchema),
  deleteNotificationChannel: (id: string): Promise<{ deleted: boolean }> => request(() => client.delete(`/notifications/channels/${encodeURIComponent(id)}`), z.object({ deleted: z.boolean() })),
  testNotificationChannel: (id: string): Promise<{ sent: boolean }> => request(() => client.post(`/notifications/channels/${encodeURIComponent(id)}/test`), z.object({ sent: z.boolean() })),
  listNotificationRules: (channelId?: string): Promise<NotificationRule[]> => request(() => client.get("/notifications/rules", { params: channelId ? { channelId } : undefined }), z.array(ruleSchema)),
  updateNotificationRule: (id: string, input: { enabled?: boolean; cooldownSeconds?: number; quietStart?: string | null; quietEnd?: string | null; timeZone?: string }): Promise<NotificationRule> => request(() => client.patch(`/notifications/rules/${encodeURIComponent(id)}`, input), ruleSchema),
  listNotificationHistory: (params: { status?: "sent" | "error" | "suppressed"; eventType?: string; limit?: number } = {}): Promise<NotificationHistoryResponse> => request(
    // axios omits undefined params, so "all" filters stay off the wire.
    () => client.get("/notifications/history", { params: { status: params.status, eventType: params.eventType, limit: params.limit } }),
    historyResponseSchema,
  ),

  listJobs: (): Promise<ScheduledJob[]> => request(() => client.get("/automation/jobs"), z.array(jobSchema)),
  updateJob: (id: string, input: { enabled?: boolean; intervalSeconds?: number; config?: JobConfig }): Promise<ScheduledJob> => request(() => client.patch(`/automation/jobs/${encodeURIComponent(id)}`, input), jobSchema),
  runJob: (id: string): Promise<JobRun> => request(() => client.post(`/automation/jobs/${encodeURIComponent(id)}/run`), runSchema),
  listJobRuns: (limit = 100, jobId?: string): Promise<JobRun[]> => request(() => client.get("/automation/runs", { params: jobId ? { limit, jobId } : { limit } }), z.array(runSchema)),

  getRetentionSettings: (): Promise<RetentionSettings> => request(() => client.get("/settings/retention"), retentionSettingsSchema),
  updateRetentionSettings: (settings: RetentionSettings): Promise<RetentionSettings> => request(() => client.patch("/settings/retention", settings), retentionSettingsSchema),
  resetRetentionSettings: (): Promise<RetentionSettings> => request(() => client.delete("/settings/retention"), retentionSettingsSchema),

  listBackups: (): Promise<BackupInfo[]> => request(() => client.get("/backups"), z.array(backupInfoSchema)),
  getBackupSettings: (): Promise<BackupSettings> => request(() => client.get("/automation/backups/settings"), backupSettingsSchema),
  // PUT body is the contract; refetch the GET envelope afterwards (same
  // distrust-the-PUT-response pattern as updateTrafficThreshold).
  updateBackupSettings: (maxBackups: number): Promise<unknown> => request(() => client.put("/automation/backups/settings", { maxBackups }), z.unknown()),
  createBackup: (): Promise<BackupValidation> => request(() => client.post("/backups", undefined, { timeout: 60_000 }), backupValidationSchema),
  validateBackup: (id: string): Promise<BackupValidation> => request(() => client.post("/backups/validate", { id }, { timeout: 60_000 }), backupValidationSchema),
  restoreBackup: (id: string, expectedSha256: string): Promise<RestorePreparation> => request(
    () => client.post("/backups/restore", { id, expectedSha256 }, { timeout: 60_000 }),
    restorePreparationSchema,
  ),

  getTrafficAnalytics: (connectionId: string, range: TrafficAnalyticsRange = "24h", options?: { signal?: AbortSignal }): Promise<TrafficAnalytics> => request(() => client.get("/analytics/traffic", { params: { connectionId, range }, signal: options?.signal }), trafficAnalyticsSchema),
  getPolicyTrafficAnalytics: (connectionId: string, range: TrafficAnalyticsRange = "24h", options?: { signal?: AbortSignal }): Promise<PolicyTrafficAnalytics> => request(() => client.get("/analytics/policy-traffic", { params: { connectionId, range }, signal: options?.signal }), policyTrafficAnalyticsSchema),
  getDnsAnalytics: (connectionId: string, range: HealthAnalyticsRange = "24h"): Promise<DnsAnalytics> => request(() => client.get("/analytics/dns", { params: { connectionId, range } }), dnsAnalyticsSchema),
  getPolicyHealthAnalytics: (connectionId: string, range: HealthAnalyticsRange = "24h"): Promise<PolicyHealthAnalytics> => request(() => client.get("/analytics/policy-health", { params: { connectionId, range } }), policyHealthAnalyticsSchema),
  getPolicyHealthCollectorStatus: (connectionId: string): Promise<PolicyHealthCollectorStatus> => request(() => client.get("/analytics/policy-health/status", { params: { connectionId } }), policyHealthStatusSchema),
  getNodeQualityHistory: (params: { connectionId: string; node: string; limit?: number }, options?: { signal?: AbortSignal }): Promise<NodeQualityHistory> => request(
    () => client.get("/node-quality/history", { params: { connectionId: params.connectionId, node: params.node, limit: params.limit }, signal: options?.signal }),
    nodeQualityHistorySchema,
  ),
  listTrafficThresholds: (): Promise<TrafficThresholds> => request(() => client.get("/traffic-thresholds"), trafficThresholdsSchema),
  // PUT body is the contract; the response body is intentionally not trusted
  // (and not used) — the UI refetches the GET envelope after a successful PUT.
  updateTrafficThreshold: (connectionId: string, bytesPerDay: number | null): Promise<unknown> => request(() => client.put("/traffic-thresholds", { connectionId, bytesPerDay }), z.unknown()),
  getErrorAnalytics: (connectionId: string, range: HealthAnalyticsRange = "24h"): Promise<ErrorAnalytics> => request(() => client.get("/analytics/errors", { params: { connectionId, range } }), errorAnalyticsSchema),
  getRuntimeAnalytics: (connectionId: string, range: HealthAnalyticsRange = "24h"): Promise<RuntimeAnalytics> => request(() => client.get("/analytics/runtime", { params: { connectionId, range } }), runtimeAnalyticsSchema),

  getEventsHistory: (
    params: { connectionId: string; level?: "warning" | "error"; q?: string; limit?: number; cursor?: string },
    options?: { signal?: AbortSignal },
  ): Promise<CoreEventsHistory> => request(
    () => client.get("/events-history", {
      // axios omits undefined params, so optional filters stay off the wire.
      params: { connectionId: params.connectionId, level: params.level, q: params.q, limit: params.limit, cursor: params.cursor },
      signal: options?.signal,
    }),
    eventsHistorySchema,
  ),

  listProfileSnapshots: (connectionId: string, limit = 100): Promise<ProfileSnapshot[]> => request(() => client.get("/profile-history", { params: { connectionId, limit } }), z.array(profileSnapshotSchema)),
  captureProfileSnapshot: (connectionId: string): Promise<ProfileCaptureResult> => request(() => client.post("/profile-history/capture", { connectionId }), profileCaptureSchema),
  getProfileSnapshot: (connectionId: string, id: string): Promise<ProfileSnapshotDetail> => request(() => client.get(`/profile-history/${encodeURIComponent(id)}`, { params: { connectionId } }), profileSnapshotDetailSchema),
  diffProfileSnapshots: (connectionId: string, from: string, to: string): Promise<ProfileDiff> => request(() => client.get("/profile-history/diff", { params: { connectionId, from, to } }), profileDiffSchema),
};
