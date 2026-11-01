import { describe, expect, it } from "vitest";
import { formatRecentRequestTime } from "./dashboard-time";
import { formatMsTimestamp } from "@/lib/format";

/**
 * Phase 16 P1 (real-device review): Dashboard previously rendered
 * formatTime(new Date(req.startDate).toISOString()) — Surge tvOS returns
 * startDate in Unix SECONDS, so seconds were misread as milliseconds and the
 * widget showed a uniform 1970 time ("00:41:19"). Regression asserts the
 * fixed path: seconds and ms inputs render the SAME real time, and a real
 * epoch never collapses into the 1970 value.
 */

// Real-device value from the review (epoch seconds).
const REAL_SECONDS = 1788079691;

describe("formatRecentRequestTime (phase16 dashboard)", () => {
  it("treats epoch seconds as seconds — never renders the 1970 fallback", () => {
    const rendered = formatRecentRequestTime(REAL_SECONDS);
    expect(rendered).not.toBe("—");
    // Buggy path: new Date(1788079691).toLocaleTimeString() → uniform 1970 time.
    expect(rendered).not.toBe(formatMsTimestamp(REAL_SECONDS));
  });

  it("epoch seconds and epoch milliseconds produce identical output", () => {
    expect(formatRecentRequestTime(REAL_SECONDS)).toBe(formatRecentRequestTime(REAL_SECONDS * 1000));
  });

  it("a contemporary epoch renders the same wall-clock as its ms form", () => {
    const nearNowS = Math.floor(Date.now() / 1000);
    expect(formatRecentRequestTime(nearNowS)).toBe(formatMsTimestamp(nearNowS * 1000));
    // Seconds-as-ms would render a Jan-1970 time-of-day, never the same clock.
    expect(formatRecentRequestTime(nearNowS)).not.toBe(formatMsTimestamp(nearNowS));
  });

  it("absent / zero / invalid timestamps render placeholder", () => {
    expect(formatRecentRequestTime(0)).toBe("—");
    expect(formatRecentRequestTime(Number.NaN)).toBe("—");
    expect(formatRecentRequestTime(Number.POSITIVE_INFINITY)).toBe("—");
  });

  it("explicit ms timestamps render unchanged", () => {
    const ms = 1_700_000_000_000;
    expect(formatRecentRequestTime(ms)).toBe(formatMsTimestamp(ms));
    expect(formatRecentRequestTime(ms)).not.toBe("—");
  });
});
