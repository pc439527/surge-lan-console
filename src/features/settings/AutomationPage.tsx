import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Clock3, Download, History, Loader2, Play, RefreshCw, RotateCcw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Drawer, DrawerBody, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/Drawer";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { ErrorStateView } from "@/components/data-state";
import {
  CoreApiError,
  coreApi,
  type BackupInfo,
  type BackupValidation,
  type JobConfig,
  type ScheduledJob,
} from "@/lib/core-api";
import { useConnectionStore } from "@/stores/connection-store";
import { RetentionCard } from "./RetentionCard";
import { TrafficThresholdCard } from "./TrafficThresholdCard";

const JOBS_KEY = ["core", "automation", "jobs"] as const;
const RUNS_KEY = ["core", "automation", "runs"] as const;
const BACKUPS_KEY = ["core", "backups"] as const;
const BACKUP_SETTINGS_KEY = ["core", "backups", "settings"] as const;
const BACKUP_COUNT_MIN = 3;
const BACKUP_COUNT_MAX = 100;
// dns-health config fallbacks when the job has no stored config yet.
const DNS_HEALTH_DEFAULT_CONFIG: JobConfig = { domains: ["www.apple.com"], thresholdMs: 500 };
const DNS_HEALTH_DOMAIN_LIMIT = 5;
const DNS_HEALTH_THRESHOLD_MIN = 50;
const DNS_HEALTH_THRESHOLD_MAX = 5000;
const RUNS_PREVIEW_LIMIT = 20;
// Per-job drilldown drawer (GET /api/automation/runs?jobId=…).
const RUNS_DRILLDOWN_LIMIT = 50;
// Phase 16 P2 review: ONE runs query (up to the API cap) doubles as the
// per-job "上次成功/上次失败" source — no N+1 polling per JobRow.
const RUNS_WINDOW_LIMIT = 500;

export function AutomationPage() {
  const queryClient = useQueryClient();
  const connections = useConnectionStore((s) => s.connections);
  const jobs = useQuery({ queryKey: JOBS_KEY, queryFn: coreApi.listJobs, refetchInterval: 15_000 });
  const runs = useQuery({ queryKey: RUNS_KEY, queryFn: () => coreApi.listJobRuns(RUNS_WINDOW_LIMIT), refetchInterval: 10_000 });
  const previewRuns = runs.data?.slice(0, RUNS_PREVIEW_LIMIT) ?? [];
  // Latest success/failure per jobId, aggregated client-side from the single
  // window query (runs are newest-first, so the first hit per status wins).
  const runsByJob = useMemo(() => {
    const summary = new Map<string, JobRunSummary>();
    for (const run of runs.data ?? []) {
      const entry = summary.get(run.jobId) ?? { lastSuccessAt: null, lastFailureAt: null };
      if (run.status === "success" && entry.lastSuccessAt === null) entry.lastSuccessAt = run.finishedAt;
      if (run.status === "error" && entry.lastFailureAt === null) entry.lastFailureAt = run.finishedAt;
      summary.set(run.jobId, entry);
    }
    return summary;
  }, [runs.data]);
  const backups = useQuery({ queryKey: BACKUPS_KEY, queryFn: coreApi.listBackups, refetchInterval: 60_000 });
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: JOBS_KEY }),
      queryClient.invalidateQueries({ queryKey: RUNS_KEY }),
      queryClient.invalidateQueries({ queryKey: BACKUPS_KEY }),
    ]);
  };

  return (
    <div className="space-y-5 lg:space-y-6">
      <PageHeader
        eyebrow="Automation"
        title="后台任务"
        description="Scheduler、Collector 与 SQLite Backup 运行在 Local Core；关闭浏览器后仍持续执行。"
        actions={(
          <Button variant="secondary" size="sm" onClick={() => void refresh()}>
            <RefreshCw className="h-4 w-4" />刷新
          </Button>
        )}
      />
      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_390px]">
        <Card>
          <CardHeader>
            <CardTitle>Scheduled Jobs</CardTitle>
            <p className="text-xs text-text-tertiary">
              默认：Metrics 60s、Events 30s、DNS 10min、Node Quality 30min、配置快照 6h、SQLite Backup 24h。Profile Reload 与 Daily Digest 默认关闭。
            </p>
            <p className="mt-1 text-xs leading-5 text-text-tertiary">
              Profile Reload 是会对 Surge 执行真实写操作的任务（POST /v1/profiles/reload），启用前请阅读行内说明并确认；它与只读的配置快照不同。
            </p>
          </CardHeader>
          <CardContent className="space-y-2">
            {jobs.isLoading ? (
              <p className="py-5 text-sm text-text-secondary">加载任务…</p>
            ) : jobs.data?.length ? (
              jobs.data.map((job) => (
                <JobRow
                  key={job.id}
                  job={job}
                  connectionName={job.connectionId ? connections.find((c) => c.id === job.connectionId)?.name ?? job.connectionId : "全局"}
                  runSummary={runsByJob.get(job.id) ?? { lastSuccessAt: null, lastFailureAt: null }}
                  onChanged={refresh}
                />
              ))
            ) : (
              <p className="py-5 text-center text-sm text-text-secondary">暂无后台任务。</p>
            )}
          </CardContent>
        </Card>
        <aside className="space-y-5 xl:sticky xl:top-20">
          <BackupCard backups={backups.data ?? []} loading={backups.isLoading} onChanged={refresh} />
          <TrafficThresholdCard />
          <RetentionCard />
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2"><Clock3 className="h-4 w-4 text-text-secondary" /><CardTitle>最近运行</CardTitle></div>
                <span className="text-xs text-text-tertiary">最近 {RUNS_PREVIEW_LIMIT} 条</span>
              </div>
            </CardHeader>
            <CardContent className="max-h-[520px] divide-y divide-border/50 overflow-y-auto pr-1">
              {previewRuns.length ? previewRuns.map((run) => {
                const job = jobs.data?.find((j) => j.id === run.jobId);
                const runLabel = job
                  ? `${jobLabel(job.type)} · ${job.connectionId ? connections.find((c) => c.id === job.connectionId)?.name ?? job.connectionId : "全局"}`
                  : run.jobId;
                return (
                  <div key={run.id} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge status={run.status} />
                      <span className="font-mono text-[11px] text-text-tertiary">{run.durationMs}ms</span>
                    </div>
                    <p className="mt-1 truncate text-xs font-medium text-text-primary" title={run.jobId}>{runLabel}</p>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-text-tertiary">{run.jobId}</p>
                    <p className="mt-0.5 text-[11px] text-text-tertiary">{new Date(run.finishedAt).toLocaleString()}</p>
                    {run.message && <p className="mt-1 line-clamp-2 text-[11px] text-danger">{run.message}</p>}
                  </div>
                );
              }) : <p className="py-5 text-center text-sm text-text-secondary">暂无运行记录。</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>锁定行为</CardTitle></CardHeader>
            <CardContent className="text-xs leading-5 text-text-tertiary">
              <p>网页关闭：任务继续运行。</p>
              <p>Session 超时：已解锁的 Core Runtime Lease 仍可继续自动任务。</p>
              <p>“立即锁定”或 Core 重启：DEK 被清除，受保护任务暂停；下次输入数据 PIN 后自动恢复。</p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

function BackupCard({ backups, loading, onChanged }: { backups: BackupInfo[]; loading: boolean; onChanged: () => Promise<void> }) {
  const queryClient = useQueryClient();
  const [validations, setValidations] = useState<Record<string, BackupValidation>>({});
  // Backup id + validated SHA-256 captured before the confirmation dialog.
  const [restoreTarget, setRestoreTarget] = useState<{ backup: BackupInfo; sha256: string } | null>(null);
  // Wave-4: retention cap (GET/PUT /api/automation/backups/settings, 3..100).
  const settings = useQuery({ queryKey: BACKUP_SETTINGS_KEY, queryFn: coreApi.getBackupSettings, staleTime: 60_000 });
  const [maxDraft, setMaxDraft] = useState("");
  useEffect(() => {
    if (settings.data) setMaxDraft(String(settings.data.maxBackups));
  }, [settings.data]);
  const parsedMax = Number(maxDraft.trim());
  const maxInvalid = maxDraft.trim() === "" || !Number.isInteger(parsedMax) || parsedMax < BACKUP_COUNT_MIN || parsedMax > BACKUP_COUNT_MAX;
  const saveMax = useMutation({
    mutationFn: (max: number) => coreApi.updateBackupSettings(max),
    onSuccess: async () => {
      toast.success("备份保留数量已保存");
      // PUT response is not trusted — refetch the GET envelope.
      await queryClient.invalidateQueries({ queryKey: BACKUP_SETTINGS_KEY });
    },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "保存备份保留数量失败"),
  });
  const create = useMutation({
    mutationFn: coreApi.createBackup,
    onSuccess: async (result) => {
      setValidations((current) => ({ ...current, [result.id]: result }));
      toast.success("SQLite 备份已创建并通过完整性校验");
      await onChanged();
    },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "创建数据库备份失败"),
  });
  const validate = useMutation({
    mutationFn: (id: string) => coreApi.validateBackup(id),
    onSuccess: (result) => {
      setValidations((current) => ({ ...current, [result.id]: result }));
      if (result.valid) toast.success("备份完整性校验通过");
      else toast.error(`备份校验失败：${result.quickCheck}`);
    },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "备份校验失败"),
  });
  const restore = useMutation({
    mutationFn: ({ id, expectedSha256 }: { id: string; expectedSha256: string }) => coreApi.restoreBackup(id, expectedSha256),
    onSuccess: (result) => {
      setValidations((current) => ({
        ...current,
        [result.backup.id]: result.backup,
        [result.safetyBackup.id]: result.safetyBackup,
      }));
      toast.success("恢复已接受，Core 正在安全重启；重启后请重新输入 PIN。", { duration: 12_000 });
    },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "数据库恢复失败"),
  });

  const requestRestore = async (backup: BackupInfo) => {
    if (restore.isPending) return;
    let validation: BackupValidation;
    try {
      validation = await coreApi.validateBackup(backup.id);
      setValidations((current) => ({ ...current, [validation.id]: validation }));
    } catch (error) {
      toast.error(error instanceof CoreApiError ? error.message : "恢复前校验失败");
      return;
    }
    if (!validation.valid) {
      toast.error(`备份校验失败：${validation.quickCheck}`);
      return;
    }
    setRestoreTarget({ backup, sha256: validation.sha256 });
  };

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>SQLite 备份</CardTitle>
          <p className="mt-1 text-xs leading-5 text-text-tertiary">Online Backup · 自动 quick_check · 最近保留 {settings.data?.maxBackups ?? "…"} 份</p>
        </div>
        <Button size="sm" variant="secondary" disabled={create.isPending || restore.isPending} onClick={() => create.mutate()}>
          {create.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          立即备份
        </Button>
      </CardHeader>
      <CardContent>
        <div className="divide-y divide-border/50">
          {loading ? (
            <p className="py-4 text-sm text-text-secondary">加载备份…</p>
          ) : backups.length === 0 ? (
            <p className="py-4 text-center text-sm text-text-secondary">暂无数据库备份。</p>
          ) : backups.slice(0, 8).map((backup) => {
            const validation = validations[backup.id];
            const validating = validate.isPending && validate.variables === backup.id;
            const source = backupSourceMeta(backup.source);
            return (
              <div key={backup.id} className="py-3 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge variant={source.variant}>{source.label}</Badge>
                    <span className="truncate font-mono text-[11px] text-text-secondary">{backup.id}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {/* Session cookie rides same-origin navigation — a plain
                        anchor download, no fetch/blob round-trip needed. */}
                    <Button size="sm" variant="ghost" asChild>
                      <a
                        href={`/api/automation/backups/${encodeURIComponent(backup.id)}/download`}
                        download
                        title="下载此备份文件"
                      >
                        <Download className="h-3.5 w-3.5" />
                        下载
                      </a>
                    </Button>
                    <Button size="sm" variant="ghost" disabled={validating || restore.isPending} onClick={() => validate.mutate(backup.id)}>
                      {validating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                      校验
                    </Button>
                    <Button size="sm" variant="destructive" disabled={restore.isPending || validating} onClick={() => void requestRestore(backup)}>
                      {restore.isPending && restore.variables?.id === backup.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                      恢复
                    </Button>
                  </div>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-text-tertiary">
                  <span>{new Date(backup.createdAt).toLocaleString()}</span>
                  <span>{formatBytes(backup.sizeBytes)}</span>
                </div>
                {validation && (
                  <div className="mt-2 rounded-[10px] border border-border/45 bg-surface-tertiary/30 px-2.5 py-2 text-[11px] text-text-tertiary">
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant={validation.valid ? "success" : "danger"}>{validation.valid ? "完整" : "异常"}</Badge>
                      <span>schema v{validation.schemaVersion ?? "?"} · {validation.quickCheck}</span>
                    </div>
                    <p className="mt-1 truncate font-mono">SHA-256 {validation.sha256}</p>
                  </div>
                )}
              </div>
            );
          })}
          {backups.length > 8 && <p className="pt-3 text-center text-[11px] text-text-tertiary">仅显示最近 8 份，共 {backups.length} 份</p>}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[12px] border border-border/50 px-3 py-2.5">
          <span className="text-[13px] font-medium text-text-primary">备份保留数量</span>
          {settings.isError ? (
            <span className="flex items-center gap-2 text-xs text-danger">
              无法读取备份设置。
              <Button size="sm" variant="ghost" onClick={() => settings.refetch()}>重试</Button>
            </span>
          ) : settings.data ? (
            <>
              <Input
                className="h-8 w-24"
                type="number"
                min={BACKUP_COUNT_MIN}
                max={BACKUP_COUNT_MAX}
                value={maxDraft}
                onChange={(event) => setMaxDraft(event.target.value)}
                aria-label="备份保留数量"
              />
              <span className="text-xs text-text-tertiary">份（{BACKUP_COUNT_MIN}–{BACKUP_COUNT_MAX}）</span>
              <Button
                size="sm"
                variant="secondary"
                disabled={maxInvalid || saveMax.isPending}
                onClick={() => saveMax.mutate(parsedMax)}
                aria-label="保存备份保留数量"
              >
                {saveMax.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}保存
              </Button>
              {maxInvalid && <p className="w-full text-[11px] text-warning">保留数量需为 {BACKUP_COUNT_MIN}–{BACKUP_COUNT_MAX} 的整数。</p>}
            </>
          ) : (
            <span className="text-xs text-text-tertiary">加载设置…</span>
          )}
        </div>
        <div className="mt-3 rounded-[12px] border border-warning/25 bg-warning/[0.045] px-3 py-2.5 text-[11px] leading-4 text-text-tertiary">
          恢复属于破坏性操作：Core 会重新校验 SHA-256 / quick_check / schema，自动创建“恢复点”，关闭 SQLite 后原子替换，并由容器自动重启。恢复后的数据密码与配置以备份内容为准。
        </div>
      </CardContent>

      <Dialog open={restoreTarget !== null} onOpenChange={(open) => !open && setRestoreTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>恢复此 SQLite 备份？</DialogTitle>
            <DialogDescription>
              恢复前会自动创建当前数据库的安全恢复点；随后 Core 会停止并重启。恢复完成后，数据 PIN、连接与历史数据都以该备份中的状态为准。
            </DialogDescription>
          </DialogHeader>
          <p className="break-all rounded-[10px] bg-surface-tertiary/45 px-3 py-2 font-mono text-[11px] text-text-secondary">{restoreTarget?.backup.id}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRestoreTarget(null)}>取消</Button>
            <Button
              variant="destructive"
              disabled={restore.isPending}
              onClick={() => restoreTarget && restore.mutate({ id: restoreTarget.backup.id, expectedSha256: restoreTarget.sha256 })}
            >
              {restore.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
              确认恢复
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function backupSourceMeta(source: BackupInfo["source"]): { label: string; variant: "muted" | "info" | "warning" } {
  if (source === "scheduled") return { label: "自动", variant: "muted" };
  if (source === "restore-point") return { label: "恢复点", variant: "warning" };
  return { label: "手动", variant: "info" };
}

interface JobRunSummary {
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
}

function JobRow({ job, connectionName, runSummary, onChanged }: { job: ScheduledJob; connectionName: string; runSummary: JobRunSummary; onChanged: () => Promise<void> }) {
  const [interval, setIntervalValue] = useState(String(job.intervalSeconds));
  const [confirmEnable, setConfirmEnable] = useState(false);
  // Per-job runs drilldown; fetched only while the drawer is open.
  const [runsOpen, setRunsOpen] = useState(false);
  // Wave-4: dns-health config editor; drafts are (re)loaded when it opens.
  const [configOpen, setConfigOpen] = useState(false);
  const [domainsDraft, setDomainsDraft] = useState("");
  const [thresholdDraft, setThresholdDraft] = useState("");
  const runsQuery = useQuery({
    queryKey: [...RUNS_KEY, "job", job.id] as const,
    queryFn: () => coreApi.listJobRuns(RUNS_DRILLDOWN_LIMIT, job.id),
    enabled: runsOpen,
    staleTime: 30_000,
    refetchInterval: false,
  });
  const update = useMutation({ mutationFn: (input: { enabled?: boolean; intervalSeconds?: number; config?: JobConfig }) => coreApi.updateJob(job.id, input), onSuccess: onChanged, onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "更新任务失败") });
  const run = useMutation({ mutationFn: () => coreApi.runJob(job.id), onSuccess: async () => { toast.success(`${jobLabel(job.type)} 执行完成`); await onChanged(); }, onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "任务执行失败") });
  // Phase 16 P2 review: per-job "上次成功/失败" comes from the SINGLE windowed
  // runs query aggregated in the parent — no per-row polling (N+1).
  const minimum = jobMinInterval(job.type);
  const lastSuccessAt = runSummary.lastSuccessAt;
  const lastFailureAt = runSummary.lastFailureAt;

  // Profile Reload issues a real write to Surge (POST /v1/profiles/reload).
  // Enabling it requires an explicit confirmation — never a silent toggle.
  const toggleEnabled = (enabled: boolean) => {
    if (enabled && job.type === "profile-reload") {
      setConfirmEnable(true);
      return;
    }
    update.mutate({ enabled });
  };

  const openConfigEditor = () => {
    const config = job.config ?? DNS_HEALTH_DEFAULT_CONFIG;
    setDomainsDraft(config.domains.join(", "));
    setThresholdDraft(String(config.thresholdMs));
    setConfigOpen(true);
  };

  const configDomains = parseDomainList(domainsDraft);
  const configThreshold = Number(thresholdDraft.trim());
  const configInvalidReason = dnsConfigInvalidReason(domainsDraft, thresholdDraft);
  const saveConfig = () => {
    if (configInvalidReason || configDomains.length === 0) return;
    update.mutate({ config: { domains: configDomains, thresholdMs: configThreshold } }, { onSuccess: () => setConfigOpen(false) });
  };

  return (
    <div className="rounded-[14px] border border-border/55 bg-surface-tertiary/25 px-3.5 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><p className="text-sm font-semibold text-text-primary">{jobLabel(job.type)}</p><Badge variant="muted">{connectionName}</Badge></div>
          <p className="mt-0.5 font-mono text-[11px] text-text-tertiary">next {new Date(job.nextRunAt).toLocaleString()}</p>
        </div>
        <Switch checked={job.enabled} onCheckedChange={toggleEnabled} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-2">
          <Input className="w-28" type="number" min={minimum} value={interval} onChange={(e) => setIntervalValue(e.target.value)} aria-label="间隔秒" />
          <span className="text-xs text-text-tertiary">秒</span>
          <Button size="sm" variant="secondary" disabled={update.isPending} onClick={() => update.mutate({ intervalSeconds: Number(interval) })}><Check className="h-3.5 w-3.5" />保存频率</Button>
        </div>
        <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}立即运行</Button>
        <Button size="sm" variant="ghost" onClick={() => setRunsOpen(true)}><History className="h-3.5 w-3.5" />运行史</Button>
        {job.type === "dns-health" && (
          <Button size="sm" variant="ghost" onClick={openConfigEditor}><Settings2 className="h-3.5 w-3.5" />设置</Button>
        )}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-text-tertiary">
        <span>上次成功：{lastSuccessAt ? new Date(lastSuccessAt).toLocaleString() : "—"}</span>
        <span>上次失败：{lastFailureAt ? new Date(lastFailureAt).toLocaleString() : "—"}</span>
        <span>最小间隔 {minimum} 秒</span>
      </div>
      {job.type === "profile-reload" && (
        <div className="mt-2 rounded-[10px] border border-warning/25 bg-warning/[0.045] px-3 py-2 text-[11px] leading-4 text-text-tertiary">
          <p className="font-medium text-text-secondary">写操作任务：Profile Reload 会向 Surge 发送 POST /v1/profiles/reload，触发引擎重新加载当前配置文件。</p>
          <p className="mt-0.5">它与「配置快照」（只读抓取 + SHA-256，不修改 Surge 任何状态）不同。启用时请确认设备在线、当前配置可回退。</p>
        </div>
      )}

      <Drawer open={runsOpen} onOpenChange={setRunsOpen}>
        <DrawerContent>
          <DrawerHeader>
            <DrawerTitle>{jobLabel(job.type)} · 运行史</DrawerTitle>
            <DrawerDescription>最近 {RUNS_DRILLDOWN_LIMIT} 条该任务的运行记录（GET /api/automation/runs?jobId={job.id}）。</DrawerDescription>
          </DrawerHeader>
          <DrawerBody>
            {runsQuery.isPending ? (
              <div className="space-y-2">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : runsQuery.isError ? (
              <ErrorStateView error={runsQuery.error} api="/api/automation/runs" compact onRetry={() => runsQuery.refetch()} />
            ) : (runsQuery.data?.length ?? 0) === 0 ? (
              <p className="py-6 text-center text-sm text-text-secondary">该任务暂无运行记录。</p>
            ) : (
              <div className="divide-y divide-border/50">
                {runsQuery.data!.map((run) => (
                  <div key={run.id} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge status={run.status} />
                      <span className="font-mono text-[11px] text-text-tertiary">{run.durationMs}ms</span>
                    </div>
                    <p className="mt-1 text-[11px] text-text-tertiary">
                      {new Date(run.startedAt).toLocaleString()} → {new Date(run.finishedAt).toLocaleString()}
                    </p>
                    {run.message && <p className="mt-1 break-words text-[11px] text-danger">{run.message}</p>}
                  </div>
                ))}
              </div>
            )}
          </DrawerBody>
        </DrawerContent>
      </Drawer>

      <Dialog open={confirmEnable} onOpenChange={setConfirmEnable}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>启用 Profile Reload？</DialogTitle>
            <DialogDescription>
              Profile Reload 会对 Surge 执行真实写操作：POST /v1/profiles/reload 将重新加载当前配置文件。它与「配置快照」（只读抓取 + SHA-256，不修改 Surge）不同。只有在你确认需要刷新设备配置时才应启用。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setConfirmEnable(false)}>取消</Button>
            <Button variant="destructive" onClick={() => { setConfirmEnable(false); update.mutate({ enabled: true }); }}>确认启用</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={configOpen} onOpenChange={(open) => !update.isPending && setConfigOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>DNS Health Check 设置</DialogTitle>
            <DialogDescription>配置探测域名与延迟阈值；保存后由 Core 调度用于下一次执行。</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-text-primary">探测域名</span>
              <Input
                value={domainsDraft}
                onChange={(event) => setDomainsDraft(event.target.value)}
                placeholder="www.apple.com, www.baidu.com"
                aria-label="探测域名（逗号分隔）"
              />
              <span className="block text-xs text-text-tertiary">逗号分隔，{DNS_HEALTH_DOMAIN_LIMIT} 个以内。</span>
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-text-primary">延迟阈值（毫秒）</span>
              <Input
                className="w-32"
                type="number"
                min={DNS_HEALTH_THRESHOLD_MIN}
                max={DNS_HEALTH_THRESHOLD_MAX}
                value={thresholdDraft}
                onChange={(event) => setThresholdDraft(event.target.value)}
                aria-label="延迟阈值（毫秒）"
              />
              <span className="block text-xs text-text-tertiary">{DNS_HEALTH_THRESHOLD_MIN}–{DNS_HEALTH_THRESHOLD_MAX} ms，超过阈值视为性能异常。</span>
            </label>
            {configInvalidReason && <p className="text-[11px] text-warning">{configInvalidReason}</p>}
          </div>
          <DialogFooter>
            <Button variant="ghost" disabled={update.isPending} onClick={() => setConfigOpen(false)}>取消</Button>
            <Button disabled={Boolean(configInvalidReason) || update.isPending} onClick={saveConfig}>
              {update.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Split a comma-separated draft (CN or ASCII commas) into trimmed, non-empty domains. */
function parseDomainList(raw: string): string[] {
  return raw.split(/[,，]/).map((domain) => domain.trim()).filter(Boolean);
}

/** Hostname check: no scheme / path / spaces; dot-separated label characters only. */
function isValidDomainName(value: string): boolean {
  return value.length <= 253 &&
    !/\s/.test(value) &&
    !value.includes("://") &&
    !value.includes("/") &&
    /^[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*$/.test(value);
}

/** Client-side gate for the dns-health config editor; null when the draft is saveable. */
function dnsConfigInvalidReason(domainsDraft: string, thresholdDraft: string): string | null {
  const domains = parseDomainList(domainsDraft);
  if (domains.length === 0) return "请至少填写 1 个探测域名。";
  if (domains.length > DNS_HEALTH_DOMAIN_LIMIT) return `最多 ${DNS_HEALTH_DOMAIN_LIMIT} 个探测域名。`;
  const invalid = domains.find((domain) => !isValidDomainName(domain));
  if (invalid) return `域名格式无效：${invalid}（不应包含协议、路径或空格）。`;
  const threshold = Number(thresholdDraft.trim());
  if (!Number.isInteger(threshold) || threshold < DNS_HEALTH_THRESHOLD_MIN || threshold > DNS_HEALTH_THRESHOLD_MAX) {
    return `延迟阈值需为 ${DNS_HEALTH_THRESHOLD_MIN}–${DNS_HEALTH_THRESHOLD_MAX} 的整数（毫秒）。`;
  }
  return null;
}

function jobLabel(type: string): string {
  const labels: Record<string, string> = {
    "device-heartbeat": "Device Heartbeat",
    metrics: "Metrics Collector",
    events: "Event Collector",
    "dns-health": "DNS Health Check",
    "node-health": "Node Quality Check",
    "profile-snapshot": "配置快照",
    "profile-reload": "Profile Reload",
    "daily-digest": "Daily Digest",
    "database-backup": "SQLite Backup",
    "update-check": "Update Check",
  };
  return labels[type] ?? type;
}

function jobMinInterval(type: string): number {
  const minimums: Record<string, number> = {
    "device-heartbeat": 30,
    metrics: 30,
    events: 30,
    "dns-health": 60,
    "node-health": 60,
    "profile-snapshot": 900,
    "profile-reload": 300,
    "daily-digest": 3600,
    "database-backup": 3600,
    "update-check": 3600,
  };
  return minimums[type] ?? 30;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function StatusBadge({ status }: { status: "success" | "error" | "skipped" }) {
  if (status === "success") return <Badge variant="success">成功</Badge>;
  if (status === "error") return <Badge variant="danger">失败</Badge>;
  return <Badge variant="muted">跳过</Badge>;
}
