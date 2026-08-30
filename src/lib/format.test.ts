// Pin a deterministic timezone BEFORE any Date/Intl call in these tests.
process.env.TZ = "UTC";

import { describe, expect, it } from "vitest";
import { formatEventTimestamp } from "./format";

/**
 * Phase 16 P2 (real-device review): cross-day events shown as HH:mm:ss alone
 * look time-reversed or "futuristic". formatEventTimestamp keeps today's
 * compact clock and adds a date for other days.
 */
describe("formatEventTimestamp", () => {
  const NOW = Date.UTC(2026, 7, 30, 12, 0, 0); // 2026-08-30 12:00 UTC

  it("today's event keeps the compact clock", () => {
    const ts = Date.UTC(2026, 7, 30, 16, 48, 30);
    const out = formatEventTimestamp(ts, NOW);
    expect(out).toMatch(/^(1[6-9]|2[0-3]):[0-5]\d:[0-5]\d$/);
    expect(out).toBe("16:48:30");
  });

  it("yesterday's event carries MM-DD", () => {
    const ts = Date.UTC(2026, 7, 29, 22, 11, 5);
    expect(formatEventTimestamp(ts, NOW)).toBe("08-29 22:11:05");
  });

  it("a previous-year event carries the full year", () => {
    const ts = Date.UTC(2025, 11, 31, 23, 59, 59);
    expect(formatEventTimestamp(ts, NOW)).toBe("2025-12-31 23:59:59");
  });

  it("invalid timestamps render a placeholder", () => {
    expect(formatEventTimestamp(Number.NaN, NOW)).toBe("—");
  });
});