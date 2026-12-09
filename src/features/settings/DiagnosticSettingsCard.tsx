import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2, Power, RefreshCw, Save, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { useSurgeClientState } from "@/app/surge-client-context";
import { SurgeError } from "@/api/errors";
import type { SurgeLogLevel } from "@/api/types";
import { surgeKeys } from "@/lib/surge-keys";

const LOG_LEVELS: { value: SurgeLogLevel; label: string }[] = [
  { value: "warning", label: "warning（仅警告与错误）" },
  { value: "notify", label: "notify（默认推荐）" },
  { value: "info", label: "info（常规信息）" },
  { value: "verbose", label: "verbose（详细调试）" },
];

/**
 * Device-level Diagnostic Settings (Mac 6.13.0+ / iOS 6.1.0+ —
 * GET/POST /v1/diagnostic-settings, fallback POST /v1/log/level) plus
 * remote maintenance operations (MITM CA download, Ponte restart, Stop engine).
 */
export function DiagnosticSettingsCard() {
  const { client, connectionId, missingKey } = useSurgeClientState();
  const queryClient = useQueryClient();

  const [logLevel, setLogLevel] = useState<SurgeLogLevel>("notify");
  const [logSizeLimit, setLogSizeLimit] = useState("0");
  const [debugCpuUsage, setDebugCpuUsage] = useState(false);
  const [ponteDebugNotification, setPonteDebugNotification] = useState(false);
  const [confirmPonte, setConfirmPonte] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);

  const settingsQuery = useQuery({
    queryKey: surgeKeys.diagnosticSettings(connectionId),
    queryFn: ({ signal }) => client!.getDiagnosticSettings(signal),
    enabled: !!client && !missingKey && typeof client.getDiagnosticSettings === "function",
    staleTime: 30_000,
    retry: false,
  });

  useEffect(() => {
    const data = settingsQuery.data;
    if (!data) return;
    const lvl = data["log-level"];
    if (lvl === "verbose" || lvl === "info" || lvl === "notify" || lvl === "warning") {
      setLogLevel(lvl);
    }
    if (typeof data["log-file-size-limit"] === "number") {
      setLogSizeLimit(String(data["log-file-size-limit"]));
    }
    if (typeof data["debug-cpu-usage"] === "boolean") {
      setDebugCpuUsage(data["debug-cpu-usage"]);
    }
    if (typeof data["ponte-debug-notification"] === "boolean") {
      setPonteDebugNotification(data["ponte-debug-notification"]);
    }
  }, [settingsQuery.data]);

  const diagUnsupported =
    settingsQuery.error instanceof SurgeError && settingsQuery.error.kind === "unsupported";

  const saveDiag = useMutation({
    mutationFn: async () => {
      if (diagUnsupported) {
        await client!.setLogLevel(logLevel);
        return null;
      }
      const parsedLimit = Number(logSizeLimit);
      const limit = Number.isFinite(parsedLimit) && parsedLimit >= 0 ? Math.round(parsedLimit) : 0;
      return client!.updateDiagnosticSettings({
        "log-level": logLevel,
        "log-file-size-limit": limit,
        "debug-cpu-usage": debugCpuUsage,
        "ponte-debug-notification": ponteDebugNotification,
      });
    },
    onSuccess: (updated) => {
      if (updated) {
        queryClient.setQueryData(surgeKeys.diagnosticSettings(connectionId), updated);
      }
      toast.success("设备诊断设置已保存");
    },
    onError: (error) => {
      toast.error(error instanceof SurgeError ? error.message : "保存诊断设置失败");
    },
  });

  const downloadCa = useMutation({
    mutationFn: () => client!.getMitmCaBlob(),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "surge-mitm-ca.cer";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success("已开始下载 MitM CA 证书（DER）");
    },
    onError: (error) => {
      toast.error(error instanceof SurgeError ? error.message : "下载 MitM CA 证书失败");
    },
  });

  const restartPonte = useMutation({
    mutationFn: () => client!.restartPonte(),
    onSuccess: () => {
      setConfirmPonte(false);
      toast.success("已触发 Surge Ponte 服务重启");
    },
    onError: (error) => {
      setConfirmPonte(false);
      toast.error(
        error instanceof SurgeError && error.status === 400
          ? "当前设备未启用 Surge Ponte 服务（HTTP 400）"
          : error instanceof SurgeError
            ? error.message
            : "重启 Ponte 服务失败",
      );
    },
  });

  const stopEngine = useMutation({
    mutationFn: () => client!.stopEngine(),
    onSuccess: () => {
      setConfirmStop(false);
      toast.success("已发送停止 Surge 引擎指令");
    },
    onError: (error) => {
      setConfirmStop(false);
      toast.error(error instanceof SurgeError ? error.message : "停止 Surge 引擎失败");
    },
  });

  if (!client || missingKey) return null;

  return (
    <>
      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-text-secondary" />
              <CardTitle>设备诊断与远程运维</CardTitle>
              {!diagUnsupported && settingsQuery.isSuccess && (
                <Badge variant="info">Surge 6.13+</Badge>
              )}
            </div>
            <p className="mt-1 text-xs text-text-tertiary">
              管理设备级日志与调试参数（跨重启保留、不写入配置），以及 MitM CA 下载、Ponte 重启与引擎控制。
            </p>
          </div>
          {!diagUnsupported && (
            <Button
              size="sm"
              variant="ghost"
              disabled={settingsQuery.isFetching}
              onClick={() => void settingsQuery.refetch()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${settingsQuery.isFetching ? "animate-spin" : ""}`} />
              刷新
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-5 pt-1">
          {settingsQuery.isPending ? (
            <div className="space-y-2 py-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : (
            <div className="space-y-3 rounded-[14px] border border-border/60 bg-surface-tertiary/30 p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs text-text-secondary">
                  <span className="font-medium text-text-primary">日志级别（log-level）</span>
                  <select
                    aria-label="Surge 日志级别"
                    value={logLevel}
                    onChange={(event) => setLogLevel(event.target.value as SurgeLogLevel)}
                    className="touch-target h-9 w-full rounded-[10px] border border-border bg-surface px-3 text-xs text-text-primary"
                  >
                    {LOG_LEVELS.map((item) => (
                      <option key={item.value} value={item.value}>{item.label}</option>
                    ))}
                  </select>
                </label>

                {!diagUnsupported && (
                  <label className="block space-y-1.5 text-xs text-text-secondary">
                    <span className="font-medium text-text-primary">日志文件大小上限（MB，0 为默认）</span>
                    <Input
                      type="number"
                      min={0}
                      step={1}
                      value={logSizeLimit}
                      onChange={(event) => setLogSizeLimit(event.target.value)}
                      className="h-9 font-mono text-xs"
                    />
                  </label>
                )}
              </div>

              {!diagUnsupported && (
                <div className="divide-y divide-border/50 pt-1">
                  <div className="flex items-center justify-between gap-4 py-2.5">
                    <div>
                      <p className="text-xs font-medium text-text-primary">CPU 调试采样（debug-cpu-usage）</p>
                      <p className="text-[11px] text-text-tertiary">仅在排查性能问题时临时开启。</p>
                    </div>
                    <Switch checked={debugCpuUsage} onCheckedChange={setDebugCpuUsage} aria-label="CPU 调试采样" />
                  </div>
                  <div className="flex items-center justify-between gap-4 py-2.5">
                    <div>
                      <p className="text-xs font-medium text-text-primary">Ponte 调试通知（ponte-debug-notification）</p>
                      <p className="text-[11px] text-text-tertiary">开启 Ponte 通道状态调试通知。</p>
                    </div>
                    <Switch
                      checked={ponteDebugNotification}
                      onCheckedChange={setPonteDebugNotification}
                      aria-label="Ponte 调试通知"
                    />
                  </div>
                </div>
              )}

              {diagUnsupported && (
                <p className="text-[11px] text-text-tertiary">
                  当前设备不支持 /v1/diagnostic-settings（需要 Surge Mac 6.13+ / iOS 6.1+），已降级为 POST /v1/log/level。
                </p>
              )}

              <div className="flex justify-end pt-1">
                <Button size="sm" disabled={saveDiag.isPending} onClick={() => saveDiag.mutate()}>
                  {saveDiag.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  保存诊断设置
                </Button>
              </div>
            </div>
          )}

          <div className="divide-y divide-border/50">
            <div className="flex min-h-[60px] flex-wrap items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-text-primary">MitM CA 根证书</p>
                <p className="mt-0.5 text-xs text-text-tertiary">下载当前设备 MitM 根证书（仅含公钥 DER，不含私钥），便于局域网设备安装信任。</p>
              </div>
              <Button size="sm" variant="secondary" disabled={downloadCa.isPending} onClick={() => downloadCa.mutate()}>
                {downloadCa.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                下载 CA 证书
              </Button>
            </div>

            <div className="flex min-h-[60px] flex-wrap items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-text-primary">重启 Surge Ponte 服务</p>
                <p className="mt-0.5 text-xs text-text-tertiary">重建 Ponte 通道并断开其他设备的现有 Ponte 连接（Mac 6.12+ / iOS 6.0+）。</p>
              </div>
              <Button size="sm" variant="secondary" disabled={restartPonte.isPending} onClick={() => setConfirmPonte(true)}>
                <ShieldCheck className="h-3.5 w-3.5" />
                重启 Ponte
              </Button>
            </div>

            <div className="flex min-h-[60px] flex-wrap items-center justify-between gap-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-text-primary">停止 Surge 引擎</p>
                <p className="mt-0.5 text-xs text-text-tertiary">高危操作：立即停止远端 Surge 核心；可能导致远程管理连接中断（POST /v1/stop）。</p>
              </div>
              <Button size="sm" variant="destructive" disabled={stopEngine.isPending} onClick={() => setConfirmStop(true)}>
                <Power className="h-3.5 w-3.5" />
                停止引擎
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      <Dialog open={confirmPonte} onOpenChange={(open) => { if (!restartPonte.isPending) setConfirmPonte(open); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认重启 Surge Ponte 服务？</DialogTitle>
            <DialogDescription>
              将重新建立 Ponte 通道，所有外部设备连接到本机的 Ponte 会话将被中断。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" disabled={restartPonte.isPending} onClick={() => setConfirmPonte(false)}>取消</Button>
            <Button disabled={restartPonte.isPending} onClick={() => restartPonte.mutate()}>
              {restartPonte.isPending ? "重启中…" : "确认重启"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmStop} onOpenChange={(open) => { if (!stopEngine.isPending) setConfirmStop(open); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认停止远端 Surge 引擎？</DialogTitle>
            <DialogDescription>
              停止后该设备将不再接管网络流量，且 HTTP API 会立即下线（iOS 若开启 Always On 将自动重启）。此操作不可从网页恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" disabled={stopEngine.isPending} onClick={() => setConfirmStop(false)}>取消</Button>
            <Button variant="destructive" disabled={stopEngine.isPending} onClick={() => stopEngine.mutate()}>
              {stopEngine.isPending ? "执行中…" : "确认停止"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
