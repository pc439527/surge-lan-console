import { beforeEach, describe, expect, it } from "vitest";
import { clearApiKey, loadApiKey } from "./api-key-storage";

const LOCAL_PREFIX = "surge-lan-console.key.local.";
const SESSION_PREFIX = "surge-lan-console.key.session.";

/**
 * This module is migration-only: it reads and clears keys persisted by
 * pre-Phase-12 builds. There is deliberately no write API — seeds below go
 * through raw storage exactly like a legacy browser would have left behind.
 */
describe("api-key-storage (legacy migration reader)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("loads a legacy key from either storage, local first", () => {
    sessionStorage.setItem(SESSION_PREFIX + "c1", "session-key");
    expect(loadApiKey("c1")).toBe("session-key");
    localStorage.setItem(LOCAL_PREFIX + "c1", "local-key");
    expect(loadApiKey("c1")).toBe("local-key");
  });

  it("clears the key from both storages after migration", () => {
    localStorage.setItem(LOCAL_PREFIX + "c1", "a");
    sessionStorage.setItem(SESSION_PREFIX + "c1", "b");
    clearApiKey("c1");
    expect(loadApiKey("c1")).toBeNull();
  });

  it("never writes keys — reads are side-effect free", () => {
    expect(loadApiKey("missing")).toBeNull();
    clearApiKey("missing");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });
});
