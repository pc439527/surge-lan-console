import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCoreApi } = vi.hoisted(() => ({
  mockCoreApi: { getNodeQualityHistory: vi.fn() },
}));

vi.mock("@/lib/core-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/core-api")>("@/lib/core-api");
  return { ...actual, coreApi: mockCoreApi };
});

import { NodeLatencyHistoryDrawer } from "./NodeLatencyHistoryDrawer";

function renderDrawer(open: boolean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NodeLatencyHistoryDrawer connectionId="c1" node="香港 01" open={open} onOpenChange={() => {}} />
    </QueryClientProvider>,
  );
}

describe("NodeLatencyHistoryDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stays idle (no query) while closed", () => {
    renderDrawer(false);
    expect(mockCoreApi.getNodeQualityHistory).not.toHaveBeenCalled();
  });

  it("renders sample count, unreachable caption and a gap-aware sparkline", async () => {
    mockCoreApi.getNodeQualityHistory.mockResolvedValue({
      connectionId: "c1",
      node: "香港 01",
      points: [
        { sampledAt: "2026-11-01T00:00:00.000Z", latencyMs: 120 },
        { sampledAt: "2026-11-01T00:05:00.000Z", latencyMs: null },
        { sampledAt: "2026-11-01T00:10:00.000Z", latencyMs: 240 },
        { sampledAt: "2026-11-01T00:15:00.000Z", latencyMs: 60 },
      ],
    });
    renderDrawer(true);

    expect(await screen.findByText("4 个样本")).toBeInTheDocument();
    expect(screen.getByText("1 次不可达（图中断开）")).toBeInTheDocument();
    expect(mockCoreApi.getNodeQualityHistory).toHaveBeenCalledWith(
      { connectionId: "c1", node: "香港 01", limit: 200 },
      expect.objectContaining({ signal: expect.anything() }),
    );
    // null (unreachable) samples break the line: one segment for points 2+3,
    // the lone pre-gap point cannot form a polyline — never drawn as zero.
    const polylines = document.querySelectorAll("svg polyline");
    expect(polylines).toHaveLength(1);
    expect(polylines[0]!.getAttribute("points")!.split(" ")).toHaveLength(2);
  });

  it("shows the empty state when the collector has no samples yet", async () => {
    mockCoreApi.getNodeQualityHistory.mockResolvedValue({ connectionId: "c1", node: "香港 01", points: [] });
    renderDrawer(true);
    expect(await screen.findByText("暂无延迟采样")).toBeInTheDocument();
  });
});
