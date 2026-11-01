import path from "node:path";
import type { UpdateCheckConfig } from "./update-check-service.js";

export interface CoreConfig {
  host: string;
  port: number;
  databasePath: string;
  sessionIdleMs: number;
  sessionAbsoluteMs: number;
  /** SLC_ALLOWED_HOST: comma-separated Host allowlist against DNS rebinding. Empty = disabled. */
  allowedHosts: string[];
  updateCheck: UpdateCheckConfig;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CoreConfig {
  const dataDir = env.SLC_DATA_DIR ?? path.resolve(process.cwd(), "data");
  const allowedHosts = (env.SLC_ALLOWED_HOST ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return {
    host: env.SLC_HOST ?? "0.0.0.0",
    port: positiveInt(env.SLC_PORT, 8787),
    databasePath: env.SLC_DATABASE_PATH ?? path.join(dataDir, "surge-console.db"),
    sessionIdleMs: positiveInt(env.SLC_SESSION_IDLE_MINUTES, 30) * 60_000,
    sessionAbsoluteMs: positiveInt(env.SLC_SESSION_ABSOLUTE_HOURS, 12) * 60 * 60_000,
    allowedHosts,
    updateCheck: {
      ...(env.SLC_UPDATE_MANIFEST_URL?.trim() ? { manifestUrl: env.SLC_UPDATE_MANIFEST_URL.trim() } : {}),
      ...(env.SLC_UPDATE_GITHUB_REPO?.trim() ? { githubRepo: env.SLC_UPDATE_GITHUB_REPO.trim() } : {}),
      ...(env.SLC_UPDATE_GITHUB_TOKEN?.trim() ? { githubToken: env.SLC_UPDATE_GITHUB_TOKEN.trim() } : {}),
      branch: env.SLC_UPDATE_BRANCH?.trim() || "main",
      cacheMs: positiveInt(env.SLC_UPDATE_CACHE_MINUTES, 10) * 60_000,
    },
  };
}
