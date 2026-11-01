import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreApiError, type CoreSession } from "@/lib/core-api";

const { mockCoreApi } = vi.hoisted(() => ({
  mockCoreApi: {
    listSessions: vi.fn(),
    revokeSession: vi.fn(),
  },
}));

vi.mock("@/lib/core-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/core-api")>("@/lib/core-api");
  return { ...actual, coreApi: mockCoreApi };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { SessionsCard } from "./SessionsCard";

const sessions: CoreSession[] = [
  { sid: "sid-current", createdAt: "2026-10-31T08:00:00.000Z", lastSeenAt: "2026-11-01T07:30:00.000Z", ip: "192.168.1.5", current: true },
  { sid: "sid-other", createdAt: "2026-10-30T21:10:00.000Z", lastSeenAt: "2026-10-31T19:00:00.000Z", ip: "192.168.1.9", current: false },
];

function renderCard() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <SessionsCard />
    </QueryClientProvider>,
  );
}

describe("SessionsCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCoreApi.listSessions.mockResolvedValue({ sessions });
    mockCoreApi.revokeSession.mockResolvedValue({ ok: true });
  });

  it("renders every session with ip, times and the 当前 badge", async () => {
    renderCard();
    expect(await screen.findByText("192.168.1.5")).toBeInTheDocument();
    expect(screen.getByText("192.168.1.9")).toBeInTheDocument();
    expect(screen.getByText("当前")).toBeInTheDocument();
    // Locale-independent: absolute formatted times sit next to the labels.
    expect(screen.getAllByText(/创建 /)).toHaveLength(2);
    expect(screen.getAllByText(/最近活跃 /)).toHaveLength(2);
  });

  it("gates revocation behind the confirm dialog, then calls the core with the sid", async () => {
    renderCard();
    await screen.findByText("192.168.1.9");
    fireEvent.click(screen.getByRole("button", { name: "撤销 192.168.1.9 的会话" }));

    // Dialog open, call not fired yet.
    expect(mockCoreApi.revokeSession).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));

    await waitFor(() => expect(mockCoreApi.revokeSession).toHaveBeenCalledWith("sid-other"));
    expect(toast.success).toHaveBeenCalledWith("会话已撤销");
    // Manual refetch after revoke (initial load + invalidated refetch).
    await waitFor(() => expect(mockCoreApi.listSessions.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("warns that revoking the current session locks this tab immediately", async () => {
    renderCard();
    await screen.findByText("192.168.1.5");
    fireEvent.click(screen.getByRole("button", { name: "撤销 192.168.1.5 的会话" }));

    expect(await screen.findByText(/撤销后将立即锁定当前标签页/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));
    await waitFor(() => expect(mockCoreApi.revokeSession).toHaveBeenCalledWith("sid-current"));
    expect(toast.success).toHaveBeenCalledWith("当前会话已撤销");
  });

  it("surfaces revocation failures via toast", async () => {
    mockCoreApi.revokeSession.mockRejectedValue(new CoreApiError("session_not_found", 404, "会话不存在。"));
    renderCard();
    await screen.findByText("192.168.1.9");
    fireEvent.click(screen.getByRole("button", { name: "撤销 192.168.1.9 的会话" }));
    fireEvent.click(screen.getByRole("button", { name: "确认撤销" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("会话不存在。"));
  });
});
