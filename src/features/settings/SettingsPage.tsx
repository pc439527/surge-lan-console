import type { ReactNode } from "react";
import { toast } from "sonner";
import { Link } from "react-router-dom";
import { Bell, Clock3, LockKeyhole, Stethoscope } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { AppearanceSwitcher } from "@/components/ui/AppearanceSwitcher";
import { ErrorStateView } from "@/components/data-state";
import { useSurgeClient, useSurgeClientState } from "@/app/surge-client-context";
import { surgeKeys } from "@/lib/surge-keys";
import { coreApi } from "@/lib/core-api";
import type { FeatureState } from "@/api/types";
import { usePreferencesStore } from "@/stores/preferences-store";
import { BUILD_INFO, formatBuildTime } from "@/lib/version";
import { useFeaturesQuery } from "@/features/shared/queries";
import { UpdateCheckCard } from "@/features/settings/UpdateCheckCard";
import { ChangePinCard } from "@/features/settings/ChangePinCard";
import { SessionsCard } from "@/features/settings/SessionsCard";
import { DiagnosticSettingsCard } from "@/features/settings/DiagnosticSettingsCard";

export function SettingsPage() {
  const demoMode = usePreferencesStore((s) => s.demoMode); const { connectionId, connection, client, missingKey } = useSurgeClientState(); const setDemoMode = usePreferencesStore((s) => s.setDemoMode); const surgeClient = useSurgeClient(); const queryClient = useQueryClient();
  const connectionName = connection ? `${connection.name} · ${connection.host}:${connection.port}` : "无活动连接";
  const featuresQuery = useFeaturesQuery();
  const setFeature = useMutation({ mutationFn: ({ feature, enabled }: { feature: keyof FeatureState; enabled: boolean }) => surgeClient!.setFeature(feature, enabled), onSuccess: (_d, { feature, enabled }) => { queryClient.setQueryData(surgeKeys.features(connectionId), (prev: Record<string, boolean> | undefined) => ({ ...prev, [feature]: enabled })); toast.success(`已${enabled ? "启用" : "停用"} ${feature}`); }, onError: () => toast.error("更新功能失败") });
  const lockConsole = useMutation({ mutationFn: coreApi.lock, onSuccess: (state) => { queryClient.setQueryData(["core", "auth-state"], state); }, onError: () => toast.error("锁定控制台失败") });
  const features = featuresQuery.data;
  const featureList: { key: keyof FeatureState; label: string; description: string }[] = [
    { key: "mitm", label: "MitM", description: "HTTPS 解密与证书相关能力" }, { key: "rewrite", label: "Rewrite", description: "URL 重写与 Header 修改规则" }, { key: "scripting", label: "Scripting", description: "Surge 脚本运行能力" }, { key: "capture", label: "Capture", description: "请求与网络捕获功能" },
  ];
  return <div className="space-y-5 lg:space-y-6"><PageHeader eyebrow="Settings" title="设置" description="外观、数据保护、通知、自动任务、连接诊断与 Surge 功能。" />
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_380px]"><div className="space-y-5">
      <Card><CardHeader><CardTitle>外观与体验</CardTitle><p className="text-xs text-text-tertiary">控制控制台外观与本地演示行为。</p></CardHeader><CardContent className="divide-y divide-border/50 pt-1"><SettingRow title="主题" description="跟随系统或固定使用 Light / Dark。"><AppearanceSwitcher /></SettingRow><SettingRow title="演示模式" description="无需设备即可体验模拟 Surge 数据；真实连接优先。"><Switch checked={demoMode} onCheckedChange={setDemoMode} aria-label="演示模式" /></SettingRow></CardContent></Card>
      <Card><CardHeader><CardTitle>安全</CardTitle><p className="text-xs text-text-tertiary">API Key 与 Bark Token 均由 Core Vault 加密；浏览器不持久化真实凭据。</p></CardHeader><CardContent className="divide-y divide-border/50 pt-1"><SettingRow title="数据保护" description="立即撤销所有浏览器 Session、清除 Core Runtime DEK，并暂停受保护的后台任务。"><Button variant="secondary" size="sm" disabled={lockConsole.isPending} onClick={() => lockConsole.mutate()}><LockKeyhole className="h-4 w-4" />立即锁定</Button></SettingRow></CardContent></Card>
      <ChangePinCard />
      <SessionsCard />
      <Card><CardHeader><CardTitle>通知与自动化</CardTitle><p className="text-xs text-text-tertiary">Core 后台能力，不依赖浏览器页面持续打开。</p></CardHeader><CardContent className="divide-y divide-border/50 pt-1"><SettingRow title="通知中心" description="配置 Bark、事件规则、Cooldown、Quiet Hours、恢复通知与历史。"><Button variant="secondary" size="sm" asChild><Link to="/settings/notifications"><Bell className="h-4 w-4" />打开</Link></Button></SettingRow><SettingRow title="后台任务" description="管理 Heartbeat、DNS、Node、Metrics、Events、Profile Reload、Backup 与 Retention。"><Button variant="secondary" size="sm" asChild><Link to="/settings/automation"><Clock3 className="h-4 w-4" />打开</Link></Button></SettingRow></CardContent></Card>
      <Card><CardHeader><CardTitle>Surge 功能</CardTitle><p className="text-xs text-text-tertiary">通过 Core Proxy 控制当前 Surge 实例的功能开关。</p></CardHeader><CardContent className="pt-1">{!client ? <p className="py-5 text-sm text-text-secondary">连接 Surge 实例以控制功能。</p> : missingKey ? <p className="py-5 text-sm text-warning">当前连接缺少 API 密钥 — 功能开关不可用，请到「连接」中填写。</p> : featuresQuery.isError ? <ErrorStateView error={featuresQuery.error} api="/v1/features/{name}" compact onRetry={() => void featuresQuery.refetch()} /> : featuresQuery.isLoading ? <div className="space-y-2 py-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div> : <div className="divide-y divide-border/50">{featureList.map(({ key, label, description }) => <SettingRow key={key} title={label} description={description}><div className="flex items-center gap-3">{features?.[key] && <Badge variant="info">开</Badge>}<Switch checked={Boolean(features?.[key])} onCheckedChange={(enabled) => setFeature.mutate({ feature: key, enabled })} aria-label={`Toggle ${label}`} /></div></SettingRow>)}</div>}</CardContent></Card>
      <DiagnosticSettingsCard />
    </div><aside className="space-y-5 xl:sticky xl:top-20"><Card><CardHeader><CardTitle>当前连接</CardTitle></CardHeader><CardContent className="space-y-4"><div className="rounded-[14px] bg-surface-tertiary/65 p-4"><div className="flex items-center gap-2"><span className={connection ? "h-2 w-2 rounded-pill bg-success" : "h-2 w-2 rounded-pill bg-text-tertiary"} /><p className="text-sm font-semibold text-text-primary">{connection?.name ?? "未连接"}</p></div><p className="mt-1.5 break-all font-mono text-xs text-text-secondary">{connectionName}</p></div><Button variant="secondary" size="sm" className="w-full justify-center" asChild><Link to="/settings/diagnostics"><Stethoscope className="h-4 w-4" />打开 API Diagnostics</Link></Button><p className="text-xs leading-5 text-text-tertiary">浏览器请求统一经 /api/surge/:connectionId 转发，真实 X-Key 由 Core 注入。</p></CardContent></Card><UpdateCheckCard /><Card><CardHeader><CardTitle>关于</CardTitle></CardHeader><CardContent className="space-y-2.5"><BuildInfoRow label="Version" value={`v${BUILD_INFO.version}`} mono /><BuildInfoRow label="Git Commit" value={BUILD_INFO.commit} mono />{BUILD_INFO.branch && BUILD_INFO.branch !== "unknown" && <BuildInfoRow label="Branch" value={BUILD_INFO.branch} mono />}<BuildInfoRow label="Build" value={formatBuildTime(BUILD_INFO.buildTime)} /><BuildInfoRow label="Environment" value={BUILD_INFO.environment} /><div className="border-t border-border/55 pt-3 text-xs leading-5 text-text-tertiary">React + Local Core + SQLite · Surge HTTP API</div></CardContent></Card></aside></div>
  </div>;
}
function SettingRow({ title, description, children }: { title: string; description?: string; children: ReactNode }) { return <div className="flex min-h-[64px] items-center justify-between gap-5 py-3.5 first:pt-2 last:pb-2"><div className="min-w-0"><p className="text-sm font-medium text-text-primary">{title}</p>{description && <p className="mt-0.5 max-w-2xl text-xs leading-5 text-text-tertiary">{description}</p>}</div><div className="shrink-0">{children}</div></div>; }
function BuildInfoRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) { return <div className="flex items-center justify-between gap-4"><span className="shrink-0 text-[13px] text-text-secondary">{label}</span><span className={`min-w-0 truncate text-right text-[13px] text-text-primary ${mono ? "font-mono text-xs" : ""}`}>{value}</span></div>; }
