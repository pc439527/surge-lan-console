/**
 * Legacy API-key storage reader (AGENTS.md §5.3).
 *
 * Since Phase 12 the Source of Truth for Surge API keys is the Core Vault and
 * the browser must never persist real keys. This module exists ONLY to
 * consume-and-clear keys persisted by pre-Phase-12 builds during the one-time
 * legacy migration (see migrateLegacyBrowserStorage in connection-store.ts).
 * It must never gain a write path again.
 */

const SESSION_PREFIX = "surge-lan-console.key.session.";
const LOCAL_PREFIX = "surge-lan-console.key.local.";

export function loadApiKey(connectionId: string): string | null {
  try {
    return (
      localStorage.getItem(LOCAL_PREFIX + connectionId) ??
      sessionStorage.getItem(SESSION_PREFIX + connectionId)
    );
  } catch {
    return null;
  }
}

export function clearApiKey(connectionId: string): void {
  try {
    localStorage.removeItem(LOCAL_PREFIX + connectionId);
    sessionStorage.removeItem(SESSION_PREFIX + connectionId);
  } catch {
    /* ignore */
  }
}
