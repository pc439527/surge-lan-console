import { describe, expect, it, vi } from "vitest";
import { benchmarkPolicyGroups, mergePolicyBenchmark } from "./benchmark-service";
import type { PolicyBenchmarkResults, PolicyGroupTestResults, PolicyTestEntry } from "@/api/types";
import type { BenchmarkTransport } from "./benchmark-service";

const HK_01 = { name: "HK 01", typeDescription: "ss", lineHash: "line-hk1" };
const HK_02 = { name: "HK 02", typeDescription: "ss", lineHash: "line-hk2" };
const TG_01 = { name: "TG 01", typeDescription: "ss", lineHash: "line-tg" };

describe("mergePolicyBenchmark (pure merge)", () => {
  const benchmarks = {
    "line-tg": { lastTestScoreInMS: 88, lastTestErrorMessage: null, lastTestDate: 1, testing: 0 },
    "line-hk2": { lastTestScoreInMS: 66, lastTestErrorMessage: null, lastTestDate: 1, testing: 0 },
  };

  it("POST latency wins when the POST response carried receive timings", () => {
    const merged = mergePolicyBenchmark(HK_01, { ok: true, latency: 41.6 }, benchmarks);
    expect(merged).toEqual({ ok: true, latency: 42 });
  });

  it("falls back to benchmark_results via lineHash when the POST has no latency", () => {
    // The official doc contract: POST /policy_groups/test → { available: [...] }
    const merged = mergePolicyBenchmark(TG_01, { ok: true, latency: null }, benchmarks);
    expect(merged).toEqual({ ok: true, latency: 88 });
  });

  it("keeps POST availability when benchmark_results is absent (older platforms)", () => {
    const merged = mergePolicyBenchmark(HK_02, { ok: true, latency: null }, undefined);
    expect(merged).toEqual({ ok: true, latency: null });
  });

  it("ignores a benchmark score that carries an error unless the POST declared reachability", () => {
    // P1: an error message refers to a failed older test. POST availability is
    // the success evidence → reachable, but the (untrustworthy) score is not
    // adopted. Without POST evidence the node stays unreachable.
    const failing = { "line-hk1": { lastTestScoreInMS: 55, lastTestErrorMessage: "boom", lastTestDate: 1, testing: 0 } };
    expect(mergePolicyBenchmark(HK_01, { ok: true, latency: null }, failing)).toEqual({ ok: true, latency: null });
    expect(mergePolicyBenchmark(HK_01, undefined, failing)).toEqual({ ok: false, latency: "Timeout" });
  });

  it("treats policies not declared reachable and without benchmark data as Timeout", () => {
    expect(mergePolicyBenchmark(HK_02, undefined, undefined)).toEqual({ ok: false, latency: "Timeout" });
  });
});

describe("benchmarkPolicyGroups (unified pipeline, P0-1)", () => {
  function makeClient(opts: { benchmarksEnabled?: boolean; benchmarks?: Record<string, unknown> } = {}) {
    const testPolicyGroup = vi.fn(async (group: string) => {
      if (group === "Proxy") {
        return { available: ["HK 01", "HK 02"], results: { "HK 01": { ok: true, latency: 41.6 }, "HK 02": { ok: true, latency: null } } };
      }
      if (group === "Telegram") {
        return { available: ["TG 01"], results: { "TG 01": { ok: true, latency: null } } };
      }
      return { available: [], results: {} };
    });
    const getPolicyBenchmarkResults = vi.fn(async () => {
      if (opts.benchmarksEnabled === false) throw new Error("NOT_FOUND");
      return (opts.benchmarks ?? {
        "line-tg": { lastTestScoreInMS: 88, lastTestErrorMessage: null, lastTestDate: 1, testing: 0 },
        "line-hk2": { lastTestScoreInMS: 66, lastTestErrorMessage: null, lastTestDate: 1, testing: 0 },
      }) as Record<string, unknown>;
    });
    return { testPolicyGroup, getPolicyBenchmarkResults } as unknown as BenchmarkTransport & { testPolicyGroup: ReturnType<typeof vi.fn>; getPolicyBenchmarkResults: ReturnType<typeof vi.fn> };
  }

  it("POSTs every group sequentially, then reads benchmark_results exactly ONCE", async () => {
    const client = makeClient();
    const results = await benchmarkPolicyGroups(client, [
      { name: "Proxy", policies: [HK_01, HK_02] },
      { name: "Telegram", policies: [TG_01] },
    ]);
    expect(client.testPolicyGroup).toHaveBeenCalledTimes(2);
    expect(client.getPolicyBenchmarkResults).toHaveBeenCalledTimes(1);
    expect(results.Proxy["HK 01"]).toEqual({ ok: true, latency: 42 });
    expect(results.Proxy["HK 02"]).toEqual({ ok: true, latency: 66 });
    expect(results.Telegram["TG 01"]).toEqual({ ok: true, latency: 88 });
  });

  it("survives a missing benchmark endpoint — availability data still stands", async () => {
    const client = makeClient({ benchmarksEnabled: false });
    const results = await benchmarkPolicyGroups(client, [{ name: "Proxy", policies: [HK_01, HK_02] }]);
    expect(results.Proxy["HK 01"]).toEqual({ ok: true, latency: 42 });
    expect(results.Proxy["HK 02"]).toEqual({ ok: true, latency: null });
  });
});

describe("P0-1 end-to-end shape", () => {
  it("produces the exact PolicyGroupTestResults shape the pages consume", async () => {
    const client = makeClientWithBenchmarks();
    const results = await benchmarkPolicyGroups(client, [{ name: "Proxy", policies: [HK_01, HK_02] }]);
    const typed: PolicyGroupTestResults = results;
    expect(typed.Proxy["HK 01"]?.ok).toBe(true);
    expect(typed.Proxy["HK 02"]?.latency).toBe(66);
  });

  function makeClientWithBenchmarks() {
    const testPolicyGroup = vi.fn(async () => ({ available: ["HK 01", "HK 02"], results: { "HK 01": { ok: true, latency: null }, "HK 02": { ok: true, latency: null } } }));
    const getPolicyBenchmarkResults = vi.fn(async () => ({ "line-hk2": { lastTestScoreInMS: 66, lastTestErrorMessage: null } }));
    return { testPolicyGroup, getPolicyBenchmarkResults } as unknown as BenchmarkTransport;
  }
});


// ── Phase 16 P1: stale benchmark score / current-round semantics ───────────
// Same RAW fixture drives the Core collector tests (node-quality-collector.test.mjs)
// and this web merge — both sides must output the SAME verdict per case.
const NOW_MS = Date.UTC(2026, 8, 1, 0, 0, 0);
const NOW_SEC = Math.floor(NOW_MS / 1000);
const STALE_SEC = NOW_SEC - 2 * 3600; // 2h ago — outside this round's ownership window
const ROUND_START_MS = NOW_MS - 10_000; // this round's active POSTs started 10s ago
const BEFORE_ROUND_SEC = Math.floor((ROUND_START_MS - 5 * 60_000) / 1000); // manual test 5 min before this round

const P1_POLICY = { name: "HK 01", lineHash: "line-hk1" };
const P1_FIXTURES = {
  postAvailable: { ok: true, latency: null },
  postUnavailable: { ok: false, latency: null },
  noPost: undefined,
  benchmarkFresh: { lastTestScoreInMS: 40, lastTestErrorMessage: null, lastTestDate: NOW_SEC, testing: 0 },
  benchmarkBeforeRound: { lastTestScoreInMS: 40, lastTestErrorMessage: null, lastTestDate: BEFORE_ROUND_SEC, testing: 0 },
  benchmarkStale: { lastTestScoreInMS: 40, lastTestErrorMessage: null, lastTestDate: STALE_SEC, testing: 0 },
  benchmarkNoDate: { lastTestScoreInMS: 40, lastTestErrorMessage: null, testing: 0 },
  benchmarkError: { lastTestScoreInMS: 40, lastTestErrorMessage: "timeout", lastTestDate: NOW_SEC, testing: 0 },
};

describe("P1: mergePolicyBenchmark stale-benchmark parity (phase16 raw fixture)", () => {
  const merge = (postEntry: PolicyTestEntry | undefined, benchmarks: PolicyBenchmarkResults | undefined) =>
    mergePolicyBenchmark(P1_POLICY, postEntry, benchmarks, ROUND_START_MS, NOW_MS);

  it("historical score + this round unavailable → unreachable (never fake reachability)", () => {
    expect(merge(P1_FIXTURES.postUnavailable, { "line-hk1": P1_FIXTURES.benchmarkStale })).toEqual({ ok: false, latency: "Timeout" });
    expect(merge(P1_FIXTURES.postUnavailable, { "line-hk1": P1_FIXTURES.benchmarkNoDate })).toEqual({ ok: false, latency: "Timeout" });
    expect(merge(P1_FIXTURES.noPost, { "line-hk1": P1_FIXTURES.benchmarkStale })).toEqual({ ok: false, latency: "Timeout" });
  });

  it("this round available + positive score → reachable with latency", () => {
    expect(merge(P1_FIXTURES.postAvailable, { "line-hk1": P1_FIXTURES.benchmarkFresh })).toEqual({ ok: true, latency: 40 });
  });

  it("this round available + no score → reachable, latency N/A", () => {
    expect(merge(P1_FIXTURES.postAvailable, undefined)).toEqual({ ok: true, latency: null });
  });

  it("this round unavailable + error message → unreachable", () => {
    expect(merge(P1_FIXTURES.postUnavailable, { "line-hk1": P1_FIXTURES.benchmarkError })).toEqual({ ok: false, latency: "Timeout" });
    expect(merge(P1_FIXTURES.noPost, { "line-hk1": P1_FIXTURES.benchmarkError })).toEqual({ ok: false, latency: "Timeout" });
  });

  it("this round available + benchmark error → reachable but latency N/A", () => {
    expect(merge(P1_FIXTURES.postAvailable, { "line-hk1": P1_FIXTURES.benchmarkError })).toEqual({ ok: true, latency: null });
  });

  it("lastTestDate currency: round-owned proves reachability, stale does not (POST without availability)", () => {
    expect(merge(P1_FIXTURES.noPost, { "line-hk1": P1_FIXTURES.benchmarkFresh })).toEqual({ ok: true, latency: 40 });
    expect(merge(P1_FIXTURES.noPost, { "line-hk1": P1_FIXTURES.benchmarkStale })).toEqual({ ok: false, latency: "Timeout" });
    // Review case: a manual test 5 minutes before this round started must NOT
    // be treated as this round's evidence even though it is "fresh enough".
    expect(merge(P1_FIXTURES.noPost, { "line-hk1": P1_FIXTURES.benchmarkBeforeRound })).toEqual({ ok: false, latency: "Timeout" });
    expect(merge(P1_FIXTURES.postUnavailable, { "line-hk1": P1_FIXTURES.benchmarkBeforeRound })).toEqual({ ok: false, latency: "Timeout" });
  });
});
