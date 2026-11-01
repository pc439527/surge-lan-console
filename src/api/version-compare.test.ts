import { describe, expect, it } from "vitest";
import { compareSurgeVersions, surgeVersionAtLeast, surgeVersionHint } from "./version-compare";

describe("compareSurgeVersions", () => {
  it("orders dotted versions per segment", () => {
    expect(compareSurgeVersions("6.11.0", "6.9.0")).toBe(1);
    expect(compareSurgeVersions("5.22.0", "6.9.0")).toBe(-1);
    expect(compareSurgeVersions("6.9.0", "6.9.0")).toBe(0);
  });

  it("compares numerically, not lexicographically (5.9 < 5.10)", () => {
    expect(compareSurgeVersions("5.9.9", "5.10.0")).toBe(-1);
    expect(compareSurgeVersions("5.10.0", "5.9.1")).toBe(1);
  });

  it("treats missing segments as zero (5.22 === 5.22.0)", () => {
    expect(compareSurgeVersions("5.22", "5.22.0")).toBe(0);
    expect(compareSurgeVersions("6.11", "6.11.0")).toBe(0);
  });

  it("treats a dotless number as a build number — never as a dotted version", () => {
    // "6" alone is ambiguous in Surge terms; comparing it to a release would be a guess.
    expect(compareSurgeVersions("6", "6.0.0")).toBeNull();
  });

  it("compares pure build numbers numerically", () => {
    expect(compareSurgeVersions("12660", "9182")).toBe(1);
    expect(compareSurgeVersions("9182", "12660")).toBe(-1);
    expect(compareSurgeVersions("12660", "12660")).toBe(0);
  });

  it("returns null for mixed and unknown formats — no hint can be derived", () => {
    expect(compareSurgeVersions("12660", "6.9.0")).toBeNull();
    expect(compareSurgeVersions("6.9.0", "12660")).toBeNull();
    expect(compareSurgeVersions("6.11.0-beta", "6.11.0")).toBeNull();
    expect(compareSurgeVersions("", "6.9.0")).toBeNull();
    expect(compareSurgeVersions("6.9.0", "  ")).toBeNull();
    expect(compareSurgeVersions("abc", "1.2.3")).toBeNull();
  });
});

describe("surgeVersionAtLeast", () => {
  it("compares dotted minimums against the device release version", () => {
    expect(surgeVersionAtLeast({ version: "6.11.0", build: "12660" }, "6.9.0")).toBe(true);
    expect(surgeVersionAtLeast({ version: "5.20.0", build: "9182" }, "5.22.0")).toBe(false);
    // Equal is "at least" — the version cannot be the cause of a gap.
    expect(surgeVersionAtLeast({ version: "5.22.0", build: "9182" }, "5.22.0")).toBe(true);
  });

  it("compares numeric minimums against the device build number", () => {
    expect(surgeVersionAtLeast({ version: "6.11.0", build: "12660" }, "9182")).toBe(true);
    expect(surgeVersionAtLeast({ version: "6.11.0", build: "12660" }, "20000")).toBe(false);
    expect(surgeVersionAtLeast({ version: "6.11.0", build: "12660" }, "12660")).toBe(true);
  });

  it("returns null instead of guessing when a side is missing or mismatched", () => {
    expect(surgeVersionAtLeast({ version: "6.11.0" }, "9182")).toBeNull(); // no build for a build minimum
    expect(surgeVersionAtLeast({ build: "12660" }, "6.9.0")).toBeNull(); // no version for a dotted minimum
    expect(surgeVersionAtLeast({}, "6.9.0")).toBeNull();
    expect(surgeVersionAtLeast({ version: "6.11.0", build: "12660" }, "")).toBeNull();
    expect(surgeVersionAtLeast({ version: "6.11.0-beta" }, "6.9.0")).toBeNull();
  });
});

describe("surgeVersionHint", () => {
  it("formats a hint only when the device is BELOW the minimum", () => {
    expect(surgeVersionHint({ version: "5.20.0", build: "9182" }, "5.22.0")).toBe(
      "需要 Surge ≥ 5.22.0（当前 5.20.0）",
    );
  });

  it("stays silent for equal / newer / incomparable devices (no false claims)", () => {
    expect(surgeVersionHint({ version: "5.22.0", build: "9182" }, "5.22.0")).toBeNull();
    expect(surgeVersionHint({ version: "6.11.0", build: "12660" }, "5.22.0")).toBeNull();
    // tvOS has no declared metrics minimum — the gap is a platform gap, not a version gap.
    expect(surgeVersionHint(undefined, "5.22.0")).toBeNull();
    expect(surgeVersionHint({ version: "6.11.0", build: "12660" }, undefined)).toBeNull();
    expect(surgeVersionHint({ version: "6.11.0", build: "12660" }, "9182" )).toBeNull(); // numeric min vs dotted hint
  });

  it("never shows a hint without a known device version", () => {
    expect(surgeVersionHint({ version: undefined, build: "12660" }, "5.22.0")).toBeNull();
    expect(surgeVersionHint({ version: "", build: "12660" }, "5.22.0")).toBeNull();
  });
});
