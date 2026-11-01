import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGet, mockPut } = vi.hoisted(() => ({ mockGet: vi.fn(), mockPut: vi.fn() }));

// core-api builds its own axios instance at module load; stub it so the tests
// exercise the real request() + zod pipeline without a network stack.
vi.mock("axios", () => ({
  default: {
    create: () => ({ get: mockGet, put: mockPut }),
    isAxiosError: () => false,
  },
}));

const { coreApi } = await import("./core-api");

const eventsHistoryPayload = (overrides: Record<string, unknown> = {}) => ({
  connectionId: "c1",
  events: [
    {
      identifier: "evt-1",
      date: "2026-10-30T10:00:00.000Z",
      type: 2,
      level: "warning",
      content: "DNS cache cleared",
      sampledAt: "2026-10-30T10:00:05.000Z",
    },
  ],
  nextCursor: "cursor-2",
  ...overrides,
});

describe("coreApi.getEventsHistory", () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it("parses the documented /api/events-history contract", async () => {
    mockGet.mockResolvedValueOnce({ data: eventsHistoryPayload() });
    const result = await coreApi.getEventsHistory({ connectionId: "c1", level: "warning", q: "dns", limit: 50 });
    expect(mockGet).toHaveBeenCalledWith("/events-history", {
      params: { connectionId: "c1", level: "warning", q: "dns", limit: 50, cursor: undefined },
      signal: undefined,
    });
    expect(result.connectionId).toBe("c1");
    expect(result.nextCursor).toBe("cursor-2");
    expect(result.events[0]).toMatchObject({ identifier: "evt-1", level: "warning", content: "DNS cache cleared" });
  });

  it("accepts nullable identifier / nextCursor and the info level", async () => {
    mockGet.mockResolvedValueOnce({
      data: eventsHistoryPayload({
        events: [{ identifier: null, date: "2026-10-30T11:00:00.000Z", type: 1, level: "info", content: "reload", sampledAt: "2026-10-30T11:00:01.000Z" }],
        nextCursor: null,
      }),
    });
    const result = await coreApi.getEventsHistory({ connectionId: "c1" });
    expect(result.nextCursor).toBeNull();
    expect(result.events[0].identifier).toBeNull();
    expect(result.events[0].level).toBe("info");
  });

  it("rejects unknown level values instead of trusting the payload", async () => {
    mockGet.mockResolvedValueOnce({
      data: eventsHistoryPayload({ events: [{ identifier: null, date: "x", type: 1, level: "fatal", content: "bad", sampledAt: "x" }] }),
    });
    await expect(coreApi.getEventsHistory({ connectionId: "c1" })).rejects.toMatchObject({ code: "core_invalid_response" });
  });

  it("maps a rejected request to CoreApiError", async () => {
    mockGet.mockRejectedValueOnce(new Error("boom"));
    await expect(coreApi.getEventsHistory({ connectionId: "c1" })).rejects.toBeInstanceOf(Error);
    await expect(coreApi.getEventsHistory({ connectionId: "c1" })).rejects.toMatchObject({ name: "CoreApiError" });
  });
});

describe("coreApi.getTrafficAnalytics long ranges", () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  it.each(["90d", "365d"] as const)("sends and parses range %s", async (range) => {
    mockGet.mockResolvedValueOnce({ data: { connectionId: "c1", range, points: [] } });
    const result = await coreApi.getTrafficAnalytics("c1", range);
    expect(mockGet).toHaveBeenCalledWith("/analytics/traffic", {
      params: { connectionId: "c1", range },
      signal: undefined,
    });
    expect(result.range).toBe(range);
  });

  it("still rejects ranges outside the schema", async () => {
    mockGet.mockResolvedValueOnce({ data: { connectionId: "c1", range: "14d", points: [] } });
    await expect(coreApi.getTrafficAnalytics("c1", "30d")).rejects.toMatchObject({ code: "core_invalid_response" });
  });
});

describe("coreApi Wave-3 endpoints", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPut.mockReset();
  });

  it("listNotificationHistory parses the { history, counts } envelope and forwards filters", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        history: [{ id: "h1", channelId: null, eventType: "traffic-threshold", fingerprint: "fp", title: "t", body: "b", status: "suppressed", errorMessage: null, createdAt: "2026-11-01T00:00:00.000Z" }],
        counts: { sent: 5, error: 2, suppressed: 1 },
      },
    });
    const result = await coreApi.listNotificationHistory({ status: "suppressed", eventType: "traffic-threshold", limit: 50 });
    expect(mockGet).toHaveBeenCalledWith("/notifications/history", { params: { status: "suppressed", eventType: "traffic-threshold", limit: 50 } });
    expect(result.counts).toEqual({ sent: 5, error: 2, suppressed: 1 });
    expect(result.history).toHaveLength(1);
  });

  it("listNotificationHistory omits unset filters and rejects malformed counts", async () => {
    mockGet.mockResolvedValueOnce({ data: { history: [], counts: { sent: 0, error: 0, suppressed: 0 } } });
    const result = await coreApi.listNotificationHistory();
    expect(mockGet).toHaveBeenCalledWith("/notifications/history", { params: { status: undefined, eventType: undefined, limit: undefined } });
    expect(result.history).toEqual([]);

    mockGet.mockResolvedValueOnce({ data: { history: [], counts: { sent: "many" } } });
    await expect(coreApi.listNotificationHistory()).rejects.toMatchObject({ code: "core_invalid_response" });
  });

  it("getNodeQualityHistory forwards params and accepts nullable latency points", async () => {
    mockGet.mockResolvedValueOnce({
      data: {
        connectionId: "c1",
        node: "香港 01",
        points: [
          { sampledAt: "2026-11-01T00:00:00.000Z", latencyMs: 120 },
          { sampledAt: "2026-11-01T00:05:00.000Z", latencyMs: null },
        ],
      },
    });
    const result = await coreApi.getNodeQualityHistory({ connectionId: "c1", node: "香港 01", limit: 200 });
    expect(mockGet).toHaveBeenCalledWith("/node-quality/history", { params: { connectionId: "c1", node: "香港 01", limit: 200 }, signal: undefined });
    expect(result.points[0]).toEqual({ sampledAt: "2026-11-01T00:00:00.000Z", latencyMs: 120 });
    expect(result.points[1]!.latencyMs).toBeNull();
  });

  it("listTrafficThresholds parses the thresholds envelope", async () => {
    mockGet.mockResolvedValueOnce({ data: { thresholds: [{ connectionId: "c1", bytesPerDay: 5368709120 }] } });
    const result = await coreApi.listTrafficThresholds();
    expect(mockGet).toHaveBeenCalledWith("/traffic-thresholds");
    expect(result.thresholds[0]).toEqual({ connectionId: "c1", bytesPerDay: 5368709120 });
  });

  it("updateTrafficThreshold PUTs { connectionId, bytesPerDay } and tolerates any response body", async () => {
    mockPut.mockResolvedValueOnce({ data: { ok: true } });
    await expect(coreApi.updateTrafficThreshold("c1", 5368709120)).resolves.toBeTruthy();
    expect(mockPut).toHaveBeenCalledWith("/traffic-thresholds", { connectionId: "c1", bytesPerDay: 5368709120 });

    mockPut.mockResolvedValueOnce({ data: { thresholds: [{ connectionId: "c1", bytesPerDay: 1 }] } });
    await expect(coreApi.updateTrafficThreshold("c1", null)).resolves.toBeTruthy();
    expect(mockPut).toHaveBeenLastCalledWith("/traffic-thresholds", { connectionId: "c1", bytesPerDay: null });
  });
});
