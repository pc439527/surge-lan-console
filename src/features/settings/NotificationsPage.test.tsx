import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockCoreApi, downloadCsvMock } = vi.hoisted(() => ({
  mockCoreApi: {
    listNotificationChannels: vi.fn(),
    listNotificationRules: vi.fn(),
    listNotificationHistory: vi.fn(),
    createNotificationChannel: vi.fn(),
    updateNotificationChannel: vi.fn(),
    testNotificationChannel: vi.fn(),
    deleteNotificationChannel: vi.fn(),
    updateNotificationRule: vi.fn(),
  },
  downloadCsvMock: vi.fn(),
}));

vi.mock("@/lib/core-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/core-api")>("@/lib/core-api");
  return { ...actual, coreApi: mockCoreApi };
});
vi.mock("@/lib/export", () => ({ downloadCsv: downloadCsvMock }));

import { NotificationsPage } from "./NotificationsPage";

const barkChannel = {
  id: "ch-bark", provider: "bark", name: "Bark", enabled: true, configured: true,
  createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-01T00:00:00.000Z",
};
const webhookChannel = {
  id: "ch-webhook", provider: "webhook", name: "Ops Hook", enabled: false, configured: true,
  createdAt: "2026-10-02T00:00:00.000Z", updatedAt: "2026-10-02T00:00:00.000Z",
};
const rule = {
  id: "rule-1", channelId: "ch-bark", eventType: "job-failure", enabled: true, cooldownSeconds: 300,
  quietStart: null, quietEnd: null, timeZone: "Asia/Shanghai", updatedAt: "2026-10-01T00:00:00.000Z",
};
const historyPayload = {
  history: [
    { id: "h-1", channelId: "ch-bark", eventType: "traffic-threshold", fingerprint: "fp-1", title: "日流量告警", body: "已超过每日阈值", status: "sent", errorMessage: null, createdAt: "2026-11-01T02:00:00.000Z" },
    { id: "h-2", channelId: "ch-bark", eventType: "profile-changed", fingerprint: "fp-2", title: "配置已切换", body: "profile reloaded", status: "error", errorMessage: "502 bad gateway", createdAt: "2026-11-01T01:00:00.000Z" },
    { id: "h-3", channelId: "ch-bark", eventType: "daily-digest", fingerprint: "fp-3", title: "日报", body: "digest", status: "suppressed", errorMessage: null, createdAt: "2026-11-01T00:00:00.000Z" },
  ],
  counts: { sent: 5, error: 2, suppressed: 1 },
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NotificationsPage />
    </QueryClientProvider>,
  );
}

describe("NotificationsPage — provider-aware channels (Wave-3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCoreApi.listNotificationChannels.mockResolvedValue([barkChannel, webhookChannel]);
    mockCoreApi.listNotificationRules.mockResolvedValue([rule]);
    mockCoreApi.listNotificationHistory.mockResolvedValue(historyPayload);
    mockCoreApi.createNotificationChannel.mockResolvedValue(barkChannel);
    mockCoreApi.updateNotificationChannel.mockResolvedValue(webhookChannel);
  });

  it("switches to Webhook and shows the token field plus https placeholder", async () => {
    renderPage();
    expect(await screen.findByText("URL 已加密保存")).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "渠道类型" });
    fireEvent.click(withinGroup(group, "Webhook"));
    expect(screen.getByPlaceholderText("Webhook URL（https://…）")).toBeInTheDocument();
    expect(screen.getByLabelText("Webhook 令牌")).toBeInTheDocument();
  });

  it("blocks non-https webhook URLs, then submits provider + write-only token", async () => {
    renderPage();
    await screen.findByText("URL 已加密保存");
    fireEvent.click(withinGroup(screen.getByRole("group", { name: "渠道类型" }), "Webhook"));

    fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "http://insecure.example/hook" } });
    expect(screen.getByRole("button", { name: /添加/ })).toBeDisabled();
    expect(screen.getByText("Webhook URL 必须以 https:// 开头。")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "https://ops.example/hook" } });
    fireEvent.change(screen.getByLabelText("Webhook 令牌"), { target: { value: "t0k3n" } });
    fireEvent.click(screen.getByRole("button", { name: /添加/ }));

    await waitFor(() => expect(mockCoreApi.createNotificationChannel).toHaveBeenCalledWith({
      name: "Webhook", endpoint: "https://ops.example/hook", provider: "webhook", token: "t0k3n",
    }));
  });

  it("bark channels keep password-style token URL semantics", async () => {
    renderPage();
    expect(await screen.findByText("Token 已加密")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Bark Token URL")).toBeInTheDocument();
    expect(screen.queryByLabelText("Webhook 令牌")).not.toBeInTheDocument();
  });

  it("webhook channel rows show a provider badge and update the token without echoing it", async () => {
    renderPage();
    expect(await screen.findByText("Ops Hook")).toBeInTheDocument();
    // Scope to the webhook card — the bark card renders its own 更新 button.
    const webhookCard = screen.getByLabelText("替换 Webhook 令牌").closest('div[class*="rounded-[14px]"]');
    expect(webhookCard).not.toBeNull();
    const tokenInput = within(webhookCard as HTMLElement).getByLabelText("替换 Webhook 令牌");
    fireEvent.change(tokenInput, { target: { value: "n3w-token" } });
    fireEvent.click(within(webhookCard as HTMLElement).getByRole("button", { name: /更新/ }));
    await waitFor(() => expect(mockCoreApi.updateNotificationChannel).toHaveBeenCalledWith("ch-webhook", { token: "n3w-token" }));
  });
});

describe("NotificationsPage — history filters, counts, labels, export", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCoreApi.listNotificationChannels.mockResolvedValue([barkChannel]);
    mockCoreApi.listNotificationRules.mockResolvedValue([rule]);
    mockCoreApi.listNotificationHistory.mockResolvedValue(historyPayload);
  });

  it("queries the extended response shape and shows 30-day counts on the chips", async () => {
    renderPage();
    expect(await screen.findByText("日流量告警")).toBeInTheDocument();
    expect(mockCoreApi.listNotificationHistory).toHaveBeenCalledWith({ status: undefined, eventType: undefined, limit: 20 });
    expect(screen.getByRole("button", { name: "全部 8" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "已发送 5" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "失败 2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "已抑制 1" })).toBeInTheDocument();
  });

  it("refetches with the selected status filter", async () => {
    renderPage();
    await screen.findByText("日流量告警");
    fireEvent.click(screen.getByRole("button", { name: "失败 2" }));
    await waitFor(() => expect(mockCoreApi.listNotificationHistory).toHaveBeenLastCalledWith({ status: "error", eventType: undefined, limit: 20 }));
  });

  it("labels the three new event types and falls back to the raw string", async () => {
    renderPage();
    expect(await screen.findByText("流量阈值告警")).toBeInTheDocument();
    expect(screen.getByText("配置变更")).toBeInTheDocument();
    expect(screen.getByText("daily-digest")).toBeInTheDocument();
  });

  it("exports the currently rendered (filtered) rows as CSV", async () => {
    renderPage();
    await screen.findByText("日流量告警");
    fireEvent.click(screen.getByRole("button", { name: "导出通知历史 CSV" }));
    expect(downloadCsvMock).toHaveBeenCalledTimes(1);
    const [filename, headers, rows] = downloadCsvMock.mock.calls[0] as unknown as [string, string[], (string | number | null)[][]];
    expect(filename).toMatch(/^notification-history-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(headers).toEqual(["时间", "状态", "事件类型", "标题", "内容", "错误信息"]);
    expect(rows).toHaveLength(3);
    expect(typeof rows[0]![0]).toBe("string");
    // downloadCsv is mocked, so raw (pre-escape) values arrive: null stays null.
    expect(rows[0]!.slice(1)).toEqual(["已发送", "流量阈值告警", "日流量告警", "已超过每日阈值", null]);
    expect(rows[1]!.slice(1)).toEqual(["失败", "配置变更", "配置已切换", "profile reloaded", "502 bad gateway"]);
  });
});

/** Radix-free helper: click a labelled button inside a rendered group. */
function withinGroup(group: HTMLElement, label: string): HTMLElement {
  const button = Array.from(group.querySelectorAll("button")).find((candidate) => candidate.textContent === label);
  if (!button) throw new Error(`button "${label}" not found in group`);
  return button;
}
