import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CoreApiError, type BackupInfo, type ScheduledJob } from "@/lib/core-api";
import { useConnectionStore } from "@/stores/connection-store";

const { mockCoreApi } = vi.hoisted(() => ({
  mockCoreApi: {
    listJobs: vi.fn(),
    listJobRuns: vi.fn(),
    updateJob: vi.fn(),
    listBackups: vi.fn(),
    getBackupSettings: vi.fn(),
    updateBackupSettings: vi.fn(),
    getRetentionSettings: vi.fn(),
    listTrafficThresholds: vi.fn(),
  },
}));

vi.mock("@/lib/core-api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/core-api")>("@/lib/core-api");
  return { ...actual, coreApi: mockCoreApi };
});

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { AutomationPage } from "./AutomationPage";

const dnsJob: ScheduledJob = {
  id: "job-dns",
  type: "dns-health",
  connectionId: null,
  enabled: true,
  intervalSeconds: 600,
  nextRunAt: "2026-11-01T08:00:00.000Z",
  lastRunAt: null,
  config: { domains: ["www.apple.com", "www.baidu.com"], thresholdMs: 500 },
};

const backups: BackupInfo[] = [
  { id: "backup-1", source: "scheduled", createdAt: "2026-11-01T00:00:00.000Z", sizeBytes: 2048 },
];

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AutomationPage />
    </QueryClientProvider>,
  );
}

describe("AutomationPage · BackupCard settings + download (Wave-4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({ connections: [], activeConnectionId: null, hydrated: true });
    mockCoreApi.listJobs.mockResolvedValue([dnsJob]);
    mockCoreApi.listJobRuns.mockResolvedValue([]);
    mockCoreApi.listBackups.mockResolvedValue(backups);
    mockCoreApi.getBackupSettings.mockResolvedValue({ maxBackups: 30 });
    mockCoreApi.updateBackupSettings.mockResolvedValue({});
    mockCoreApi.updateJob.mockResolvedValue({ ...dnsJob });
    mockCoreApi.getRetentionSettings.mockResolvedValue({
      metricsRawDays: 7, policyTrafficDays: 30, healthRawDays: 14, trafficFiveMinuteDays: 30,
      trafficHourlyDays: 180, jobRunsDays: 30, notificationHistoryDays: 90, profileSnapshotsDays: 90,
    });
    mockCoreApi.listTrafficThresholds.mockResolvedValue({ thresholds: [] });
  });

  it("loads the retention cap from the settings endpoint", async () => {
    renderPage();
    const input = await screen.findByLabelText("备份保留数量");
    expect(input).toHaveValue(30);
    expect(await screen.findByText(/最近保留 30 份/)).toBeInTheDocument();
  });

  it("saves a new retention cap through the PUT endpoint", async () => {
    renderPage();
    const input = await screen.findByLabelText("备份保留数量");
    fireEvent.change(input, { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "保存备份保留数量" }));
    await waitFor(() => expect(mockCoreApi.updateBackupSettings).toHaveBeenCalledWith(50));
  });

  it("disables save for out-of-range input and shows a hint", async () => {
    renderPage();
    const input = await screen.findByLabelText("备份保留数量");
    fireEvent.change(input, { target: { value: "2" } });
    expect(screen.getByRole("button", { name: "保存备份保留数量" })).toBeDisabled();
    expect(screen.getByText("保留数量需为 3–100 的整数。")).toBeInTheDocument();
  });

  it("renders a download anchor per backup row pointing at the core URL", async () => {
    renderPage();
    const anchor = await screen.findByTitle("下载此备份文件");
    expect(anchor).toHaveAttribute("href", "/api/automation/backups/backup-1/download");
    expect(anchor).toHaveAttribute("download");
  });

  it("shows the error toast when the settings PUT fails", async () => {
    mockCoreApi.updateBackupSettings.mockRejectedValue(new CoreApiError("validation_failed", 400, "超出范围。"));
    renderPage();
    const input = await screen.findByLabelText("备份保留数量");
    fireEvent.change(input, { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "保存备份保留数量" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("超出范围。"));
  });
});

describe("AutomationPage · dns-health config dialog (Wave-4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useConnectionStore.setState({ connections: [], activeConnectionId: null, hydrated: true });
    mockCoreApi.listJobs.mockResolvedValue([dnsJob]);
    mockCoreApi.listJobRuns.mockResolvedValue([]);
    mockCoreApi.listBackups.mockResolvedValue([]);
    mockCoreApi.getBackupSettings.mockResolvedValue({ maxBackups: 30 });
    mockCoreApi.updateJob.mockResolvedValue({ ...dnsJob });
    mockCoreApi.getRetentionSettings.mockResolvedValue({
      metricsRawDays: 7, policyTrafficDays: 30, healthRawDays: 14, trafficFiveMinuteDays: 30,
      trafficHourlyDays: 180, jobRunsDays: 30, notificationHistoryDays: 90, profileSnapshotsDays: 90,
    });
    mockCoreApi.listTrafficThresholds.mockResolvedValue({ thresholds: [] });
  });

  it("prefills the dialog from job.config", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    expect(await screen.findByLabelText("探测域名（逗号分隔）")).toHaveValue("www.apple.com, www.baidu.com");
    expect(screen.getByLabelText("延迟阈值（毫秒）")).toHaveValue(500);
  });

  it("falls back to defaults when the job has no stored config", async () => {
    mockCoreApi.listJobs.mockResolvedValue([{ ...dnsJob, config: undefined }]);
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    expect(await screen.findByLabelText("探测域名（逗号分隔）")).toHaveValue("www.apple.com");
    expect(screen.getByLabelText("延迟阈值（毫秒）")).toHaveValue(500);
  });

  it("disables save and hints for invalid domains or threshold", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    const domains = await screen.findByLabelText("探测域名（逗号分隔）");
    const threshold = screen.getByLabelText("延迟阈值（毫秒）");
    const save = screen.getByRole("button", { name: "保存" });

    fireEvent.change(domains, { target: { value: "https://www.apple.com" } });
    expect(save).toBeDisabled();
    expect(screen.getByText(/域名格式无效/)).toBeInTheDocument();

    fireEvent.change(domains, { target: { value: "a b c" } });
    expect(save).toBeDisabled();

    fireEvent.change(domains, { target: { value: "www.apple.com, www.baidu.com, www.bing.com, www.qq.com, www.taobao.com, www.jd.com" } });
    expect(save).toBeDisabled();
    expect(screen.getByText("最多 5 个探测域名。")).toBeInTheDocument();

    fireEvent.change(domains, { target: { value: "www.apple.com" } });
    fireEvent.change(threshold, { target: { value: "10" } });
    expect(save).toBeDisabled();
    expect(screen.getByText("延迟阈值需为 50–5000 的整数（毫秒）。")).toBeInTheDocument();
  });

  it("sends the parsed config payload via PATCH", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    const domains = await screen.findByLabelText("探测域名（逗号分隔）");
    fireEvent.change(domains, { target: { value: "www.apple.com, www.bing.com" } });
    fireEvent.change(screen.getByLabelText("延迟阈值（毫秒）"), { target: { value: "800" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(mockCoreApi.updateJob).toHaveBeenCalledWith("job-dns", {
        config: { domains: ["www.apple.com", "www.bing.com"], thresholdMs: 800 },
      }),
    );
  });

  it("only shows 设置 for dns-health jobs", async () => {
    mockCoreApi.listJobs.mockResolvedValue([{ ...dnsJob, id: "job-metrics", type: "metrics", config: undefined }]);
    renderPage();
    await screen.findByText("Metrics Collector");
    expect(screen.queryByRole("button", { name: "设置" })).not.toBeInTheDocument();
  });
});
