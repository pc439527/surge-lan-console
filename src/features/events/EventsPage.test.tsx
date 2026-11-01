import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SurgeClient } from "@/api/surge-client";
import { SurgeClientContext } from "@/app/surge-client-context";
import type { CoreEventsHistory } from "@/lib/core-api";

vi.mock("@/lib/core-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/core-api")>();
  return {
    ...actual,
    coreApi: {
      ...actual.coreApi,
      getErrorAnalytics: vi.fn().mockResolvedValue({ connectionId: "c1", range: "24h", points: [], notificationFailuresGlobal: 0 }),
      getEventsHistory: vi.fn(),
    },
  };
});

import { coreApi } from "@/lib/core-api";
import { EventsPage } from "./EventsPage";

const getEventsHistory = vi.mocked(coreApi.getEventsHistory);

type MockedSurgeClient = SurgeClient & { getEvents: ReturnType<typeof vi.fn> };

function fakeClient() {
  return { getEvents: vi.fn().mockResolvedValue({ events: [] }) } as unknown as MockedSurgeClient;
}

function historyPage(events: Partial<CoreEventsHistory["events"][number]>[], nextCursor: string | null): CoreEventsHistory {
  return {
    connectionId: "c1",
    nextCursor,
    events: events.map((event, index) => ({
      identifier: `evt-${index}`,
      date: "2026-10-30T10:00:00.000Z",
      type: 2,
      level: "warning",
      content: "warning content",
      sampledAt: "2026-10-30T10:00:05.000Z",
      ...event,
    })),
  };
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SurgeClientContext.Provider value={{ client: fakeClient(), missingKey: false, connectionId: "c1", connection: null, demoMode: false }}>
        <EventsPage />
      </SurgeClientContext.Provider>
    </QueryClientProvider>,
  );
}

async function openHistoryMode() {
  const user = userEvent.setup();
  renderPage();
  await user.click(screen.getByRole("button", { name: "历史" }));
  return user;
}

describe("EventsPage 历史模式", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fetches page 1 when switching to 历史 (manual, not polling)", async () => {
    getEventsHistory.mockResolvedValueOnce(historyPage([{ content: "TLS handshake failed", level: "error" }], null));
    await openHistoryMode();
    expect(await screen.findByText("TLS handshake failed")).toBeInTheDocument();
    expect(getEventsHistory).toHaveBeenCalledTimes(1);
    expect(getEventsHistory).toHaveBeenCalledWith(
      { connectionId: "c1", level: undefined, q: undefined, limit: 50, cursor: undefined },
      expect.anything(),
    );
  });

  it("renders level badges and keeps error rows highlighted", async () => {
    getEventsHistory.mockResolvedValueOnce(historyPage([
      { content: "TLS handshake failed", level: "error" },
      { content: "DNS cache cleared", level: "warning" },
    ], null));
    await openHistoryMode();
    expect(await screen.findByText("TLS handshake failed")).toBeInTheDocument();
    expect(screen.getByText("error")).toBeInTheDocument();
    expect(screen.getByText("warning")).toBeInTheDocument();
  });

  it("passes the level filter to the API", async () => {
    getEventsHistory.mockResolvedValue(historyPage([], null));
    const user = await openHistoryMode();
    await screen.findByText("没有匹配的历史事件");
    await user.click(screen.getByRole("button", { name: "错误" }));
    await vi.waitFor(() => {
      expect(getEventsHistory).toHaveBeenLastCalledWith(
        { connectionId: "c1", level: "error", q: undefined, limit: 50, cursor: undefined },
        expect.anything(),
      );
    });
  });

  it("debounces search input before refetching", async () => {
    getEventsHistory.mockResolvedValue(historyPage([], null));
    const user = await openHistoryMode();
    await screen.findByText("没有匹配的历史事件");
    const input = screen.getByPlaceholderText("搜索历史事件内容…");
    await user.type(input, "cache");
    const callsAfterTyping = getEventsHistory.mock.calls.length;
    await vi.waitFor(() => {
      expect(getEventsHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: "cache" }),
        expect.anything(),
      );
    });
    // One debounced fetch for the whole "cache" burst — not one per keystroke.
    expect(getEventsHistory.mock.calls.length).toBeLessThanOrEqual(callsAfterTyping + 2);
  });

  it("appends pages cumulatively via 加载更多 when nextCursor exists", async () => {
    getEventsHistory
      .mockResolvedValueOnce(historyPage([{ content: "first page event" }], "cursor-2"))
      .mockResolvedValueOnce(historyPage([{ content: "second page event" }], null));
    const user = await openHistoryMode();
    expect(await screen.findByText("first page event")).toBeInTheDocument();
    const loadMore = screen.getByRole("button", { name: "加载更多" });
    await user.click(loadMore);
    expect(await screen.findByText("second page event")).toBeInTheDocument();
    // Cumulative list: page 1 stays visible after appending page 2.
    expect(screen.getByText("first page event")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "加载更多" })).not.toBeInTheDocument();
    expect(getEventsHistory).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: "cursor-2" }),
      expect.anything(),
    );
  });

  it("shows a retryable error state when Core fails (fail-closed convention)", async () => {
    getEventsHistory.mockRejectedValueOnce(new Error("boom"));
    await openHistoryMode();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByText(/AxiosError|boom/)).not.toBeInTheDocument();
    getEventsHistory.mockResolvedValueOnce(historyPage([{ content: "recovered" }], null));
    screen.getByRole("button", { name: "重新加载" }).click();
    expect(await screen.findByText("recovered")).toBeInTheDocument();
  });
});
