import { z } from "zod";
import { parseOrThrow } from "./schemas";

export const MAC_ENDPOINTS = {
  systemProxy: "/v1/features/system_proxy",
  enhancedMode: "/v1/features/enhanced_mode",
  profiles: "/v1/profiles",
  checkProfile: "/v1/profiles/check",
  switchProfile: "/v1/profiles/switch",
  devices: "/v1/devices",
} as const;
export type MacFeature = "systemProxy" | "enhancedMode";
export const featureEnabledSchema = z.object({ enabled: z.boolean() });
const profileListSchema = z.object({ profiles: z.array(z.string().min(1)) });
// Mac 6.11 / 12660 raw fixture. No fallback from absent fields to editable values.
// Byte buckets (B2): the ten-key stat object is strict when present (fixture
// guarantee, wrong types must throw); the whole object stays optional because
// older Mac builds omit it for idle devices.
const deviceBytesStatSchema = z.object({
  m5: z.number().nonnegative(),
  m15: z.number().nonnegative(),
  m60: z.number().nonnegative(),
  h6: z.number().nonnegative(),
  h12: z.number().nonnegative(),
  h24: z.number().nonnegative(),
  today: z.number().nonnegative(),
  thisMonth: z.number().nonnegative(),
  lastMonth: z.number().nonnegative(),
  total: z.number().nonnegative(),
});
const deviceSchema = z.object({
  physicalAddress: z.string(),
  identifier: z.string(),
  name: z.string(),
  displayIPAddress: z.string(),
  dhcpGatewayEnabled: z.boolean(),
  vendor: z.string().optional(),
  currentInSpeed: z.number().nonnegative().optional(),
  currentOutSpeed: z.number().nonnegative().optional(),
  totalBytes: z.number().nonnegative().optional(),
  activeConnections: z.number().nonnegative().optional(),
  inBytesStat: deviceBytesStatSchema.optional(),
  outBytesStat: deviceBytesStatSchema.optional(),
  totalConnections: z.number().nonnegative().optional(),
  currentSpeed: z.number().nonnegative().optional(),
  topHostBySingleConnectionTraffic: z.string().optional(),
  hasTCPConnection: z.boolean().optional(),
  hasProxyConnection: z.boolean().optional(),
  dhcpLastSeenTimestamp: z.number().nonnegative().optional(),
}).passthrough();
const devicesSchema = z.object({ devices: z.array(deviceSchema) });
export type GatewayDevice = z.infer<typeof deviceSchema>;
export type GatewayDeviceBytesStat = z.infer<typeof deviceBytesStatSchema>;
export const devicePatchSchema = z.object({
  physicalAddress: z.string().regex(/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i),
  name: z.string().trim().min(1).max(255).optional(),
  address: z.ipv4().optional(),
  shouldHandledBySurge: z.boolean().optional(),
}).strict().refine((v) => Object.keys(v).length > 1, "No device changes");
export type GatewayDevicePatch = z.infer<typeof devicePatchSchema>;
export function parseMacFeature(raw: unknown) {
  return parseOrThrow(featureEnabledSchema, raw, "Mac feature");
}
export function parseMacProfiles(raw: unknown) {
  return parseOrThrow(profileListSchema, raw, MAC_ENDPOINTS.profiles).profiles;
}
export function parseGatewayDevices(raw: unknown) {
  return parseOrThrow(devicesSchema, raw, MAC_ENDPOINTS.devices).devices;
}
export function assertProfileCheck(raw: unknown): void {
  const result = parseOrThrow(z.object({ error: z.union([z.null(), z.string(), z.record(z.string(), z.unknown())]) }), raw, MAC_ENDPOINTS.checkProfile);
  if (result.error !== null) throw new Error("profile_invalid");
}

export interface SurgeBuildInfo { platform: "macos" | "ios" | "tvos" | "unknown"; version: string; build: string }
/** Parse only the documented metric and quoted Prometheus labels. */
export function parseSurgeBuildInfo(raw: unknown): SurgeBuildInfo | undefined {
  if (typeof raw !== "string") return;
  const line = raw.split(/\r?\n/).find((line) => /^surge_build_info\{.*\}\s+1(?:\.0+)?(?:\s+\d+)?\s*$/.test(line));
  if (!line) return;
  const labels = Object.fromEntries([...line.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], m[2]]));
  if (!/^\d+\.\d+(?:\.\d+)?$/.test(labels.version ?? "") || !/^\d+$/.test(labels.build ?? "")) return;
  const system = labels.system?.toLowerCase();
  const platform = system === "macos" ? "macos" : system === "ios" ? "ios" : system === "tvos" ? "tvos" : "unknown";
  return { platform, version: labels.version, build: labels.build };
}
