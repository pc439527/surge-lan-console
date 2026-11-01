import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCoreApi } = vi.hoisted(() => ({
  mockCoreApi: {
    listTrafficThresholds: vi.fn(),
    updateTrafficThreshold: vi.fn(),
  },
}));

vi.mock("@/lib/core-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/core-api")>("@/lib/core-api");
  return { ...actual, coreApi: mockCoreApi };
});

import { TrafficThresholdCard } from "./TrafficThresholdCard";
import { useConnectionStore, type SurgeConnection } from "@/stores/connection-store";

const GB = 1024 ** 3;

const connA: SurgeConnection = { id: "conn-a", name: "客厅 iPhone", protocol: "https", host: "192.168.1.10", port: 6171, hasApiKey: true };
const connB: SurgeConnection = { id: "conn-b", name: "Studio Mac", protocol: "http", host: "192.168.1.20", port: 6171, hasApiKey: true };

function renderCard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TrafficThresholdCard />
    </QueryClientProvider>,
  );
}

describe("TrafficThresholdCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({ connections: [connA, connB], activeConnectionId: "conn-a", hydrated: true });
    mockCoreApi.listTrafficThresholds.mockResolvedValue({
      thresholds: [{ connectionId: "conn-a", bytesPerDay: 2.5 * GB }],
    });
    mockCoreApi.updateTrafficThreshold.mockResolvedValue({});
  });

  it("renders per-connection rows with GB values and the 关闭 badge for cleared ones", async () => {
    renderCard();
    expect(await screen.findByText("客厅 iPhone")).toBeInTheDocument();
    expect(screen.getByText("Studio Mac")).toBeInTheDocument();
    expect(screen.getByLabelText("客厅 iPhone 每日流量阈值（GB）")).toHaveValue(2.5);
    expect(screen.getByLabelText("Studio Mac 每日流量阈值（GB）")).toHaveValue(null);
    expect(screen.getByText("已启用")).toBeInTheDocument();
    expect(screen.getByText("关闭")).toBeInTheDocument();
  });

  it("converts a fractional GB draft into whole bytes on save", async () => {
    renderCard();
    const input = await screen.findByLabelText("客厅 iPhone 每日流量阈值（GB）");
    fireEvent.change(input, { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "保存 客厅 iPhone 流量阈值" }));
    await waitFor(() => expect(mockCoreApi.updateTrafficThreshold).toHaveBeenCalledWith("conn-a", 1.5 * GB));
    expect(1.5 * GB).toBe(1610612736);
  });

  it("sends null (clear) when the draft is emptied", async () => {
    renderCard();
    const input = await screen.findByLabelText("客厅 iPhone 每日流量阈值（GB）");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存 客厅 iPhone 流量阈值" }));
    await waitFor(() => expect(mockCoreApi.updateTrafficThreshold).toHaveBeenCalledWith("conn-a", null));
  });

  it("disables save and shows a hint for invalid input", async () => {
    renderCard();
    const input = await screen.findByLabelText("客厅 iPhone 每日流量阈值（GB）");
    fireEvent.change(input, { target: { value: "-1" } });
    expect(screen.getByRole("button", { name: "保存 客厅 iPhone 流量阈值" })).toBeDisabled();
    expect(screen.getByText("阈值需为正数（GB/天），留空表示关闭。")).toBeInTheDocument();
  });
});
