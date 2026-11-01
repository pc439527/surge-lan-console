import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Check, Download, History, KeyRound, Loader2, Plus, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { PageHeader } from "@/components/ui/PageHeader";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/Select";
import { Switch } from "@/components/ui/Switch";
import { ErrorStateView } from "@/components/data-state";
import { CoreApiError, coreApi, type NotificationChannel, type NotificationHistory, type NotificationRule } from "@/lib/core-api";
import { downloadCsv } from "@/lib/export";
import { cn } from "@/lib/cn";

const CHANNELS_KEY = ["core", "notifications", "channels"] as const;
const RULES_KEY = ["core", "notifications", "rules"] as const;
// History queries are keyed by their filters; invalidations use the bare prefix.
const HISTORY_KEY_PREFIX = ["core", "notifications", "history"] as const;
const historyKey = (status: string, eventType: string, limit: number) => [...HISTORY_KEY_PREFIX, status, eventType, limit] as const;

const HISTORY_PREVIEW_LIMIT = 20;
const HISTORY_LIMITS = [20, 50, 100] as const;

type HistoryStatus = NotificationHistory["status"];
type StatusFilter = "all" | HistoryStatus;

/**
 * Wave-3: core emits plain event-type strings; the three new types get human
 * labels here and unknown types fall back to the raw string.
 */
const EVENT_TYPE_LABELS: Record<string, string> = {
  "profile-changed": "配置变更",
  "update-available": "新版本可用",
  "traffic-threshold": "流量阈值告警",
};
function eventTypeLabel(eventType: string): string {
  return EVENT_TYPE_LABELS[eventType] ?? eventType;
}

const STATUS_LABEL: Record<HistoryStatus, string> = { sent: "已发送", error: "失败", suppressed: "已抑制" };
const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "sent", label: "已发送" },
  { value: "error", label: "失败" },
  { value: "suppressed", label: "已抑制" },
];

type ChannelProvider = NotificationChannel["provider"];
const PROVIDER_LABEL: Record<ChannelProvider, string> = { bark: "Bark", webhook: "Webhook" };

export function NotificationsPage() {
  const queryClient = useQueryClient();
  const channels = useQuery({ queryKey: CHANNELS_KEY, queryFn: coreApi.listNotificationChannels });
  const rules = useQuery({ queryKey: RULES_KEY, queryFn: () => coreApi.listNotificationRules() });

  const [name, setName] = useState("Bark");
  const [provider, setProvider] = useState<ChannelProvider>("bark");
  const [endpoint, setEndpoint] = useState("");
  const [token, setToken] = useState("");

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [eventTypeFilter, setEventTypeFilter] = useState<string>("all");
  const [historyLimit, setHistoryLimit] = useState<number>(HISTORY_PREVIEW_LIMIT);
  const history = useQuery({
    queryKey: historyKey(statusFilter, eventTypeFilter, historyLimit),
    queryFn: () => coreApi.listNotificationHistory({
      status: statusFilter === "all" ? undefined : statusFilter,
      eventType: eventTypeFilter === "all" ? undefined : eventTypeFilter,
      limit: historyLimit,
    }),
    refetchInterval: 15_000,
  });

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: CHANNELS_KEY }), queryClient.invalidateQueries({ queryKey: RULES_KEY }), queryClient.invalidateQueries({ queryKey: HISTORY_KEY_PREFIX }),
    ]);
  };

  const webhookUrlValid = provider === "bark" || /^https:\/\/\S+$/i.test(endpoint.trim());
  const createChannel = useMutation({
    // Token is write-only: sent on create, never displayed back.
    mutationFn: () => coreApi.createNotificationChannel({
      name,
      endpoint,
      provider,
      ...(provider === "webhook" && token.trim() ? { token: token.trim() } : {}),
    }),
    onSuccess: async () => { setEndpoint(""); setToken(""); toast.success("通知渠道已保存到加密 Vault"); await refresh(); },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "保存通知渠道失败"),
  });
  const switchProvider = (next: ChannelProvider) => {
    setProvider(next);
    // Only auto-rename while the name still holds a default placeholder.
    setName((current) => (current === "Bark" || current === "Webhook" ? PROVIDER_LABEL[next] : current));
  };

  const historyRows = history.data?.history ?? [];
  const counts = history.data?.counts;
  const statusCount = (status: StatusFilter) =>
    status === "all" ? (counts?.sent ?? 0) + (counts?.error ?? 0) + (counts?.suppressed ?? 0) : counts?.[status] ?? 0;

  // Filter options: the known label map plus anything present in the current rows.
  const eventTypeOptions = useMemo(() => {
    const seen = new Set(Object.keys(EVENT_TYPE_LABELS));
    for (const item of history.data?.history ?? []) seen.add(item.eventType);
    return [...seen];
  }, [history.data]);

  const exportHistory = () => {
    if (!historyRows.length) return;
    // Exports exactly what is rendered: same filters, same page size.
    downloadCsv(
      `notification-history-${new Date().toISOString().slice(0, 10)}.csv`,
      ["时间", "状态", "事件类型", "标题", "内容", "错误信息"],
      historyRows.map((item) => [
        new Date(item.createdAt).toLocaleString(),
        STATUS_LABEL[item.status],
        eventTypeLabel(item.eventType),
        item.title,
        item.body,
        item.errorMessage,
      ]),
    );
  };

  return (
    <div className="space-y-5 lg:space-y-6">
      <PageHeader eyebrow="Notifications" title="通知中心" description="统一事件 → 规则 → 通知 Provider（Bark / Webhook）；支持去重、Cooldown、Quiet Hours 与恢复通知。" />
      <Card>
        <CardHeader>
          <CardTitle>添加渠道</CardTitle>
          <p className="text-xs text-text-tertiary">Bark 填写个人 Token 地址（例如 https://api.day.app/DEVICE_KEY）；Webhook 填写 https:// URL，可选令牌只随创建/更新提交、永不回显。所有地址与令牌只加密保存在 Core Vault。</p>
        </CardHeader>
        <CardContent>
          <div className="grid gap-3 md:grid-cols-[auto_160px_minmax(0,1fr)_auto] md:items-center">
            <SegmentedControl<ChannelProvider>
              label="渠道类型"
              options={[{ value: "bark", label: "Bark" }, { value: "webhook", label: "Webhook" }]}
              value={provider}
              onChange={switchProvider}
            />
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="渠道名称" aria-label="渠道名称" />
            {provider === "bark" ? (
              <Input type="password" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="Bark Token URL" autoComplete="off" aria-label="Bark Token URL" />
            ) : (
              <Input value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="Webhook URL（https://…）" autoComplete="off" inputMode="url" aria-label="Webhook URL" />
            )}
            <Button
              disabled={createChannel.isPending || !endpoint.trim() || !webhookUrlValid}
              onClick={() => createChannel.mutate()}
            >
              {createChannel.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}添加
            </Button>
            {provider === "webhook" && (
              <Input
                type="password"
                className="md:col-span-4"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="令牌（可选，仅随创建/更新提交，保存后不再显示）"
                autoComplete="new-password"
                aria-label="Webhook 令牌"
              />
            )}
            {!webhookUrlValid && (
              <p className="text-[11px] text-warning md:col-span-4">Webhook URL 必须以 https:// 开头。</p>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="grid items-start gap-5 xl:grid-cols-[340px_minmax(0,1fr)]">
        <div className="space-y-4">
          <Card><CardHeader><CardTitle>通知渠道</CardTitle></CardHeader><CardContent className="space-y-3">
            {channels.isLoading ? <p className="text-sm text-text-secondary">加载中…</p> : channels.data?.length ? channels.data.map((channel) => <ChannelCard key={channel.id} channel={channel} onChanged={refresh} />) : <p className="py-5 text-center text-sm text-text-secondary">尚未配置通知渠道。</p>}
          </CardContent></Card>
          <Card><CardHeader><CardTitle>行为说明</CardTitle></CardHeader><CardContent className="space-y-2 text-xs leading-5 text-text-tertiary"><p>同一 Fingerprint 首次进入故障时只推送一次；持续故障期间即使 Cooldown 到期也不会重复刷屏。</p><p>只有状态从故障恢复为正常时才推送一次 Recovery；Recovery 后再次故障会重新推送。</p><p>Quiet Hours 内首次故障不会建立已通知状态，也不会产生孤立的恢复通知。</p><p>通知发送失败不会把该故障记为已通知，后续不会被误发恢复。</p><p>无状态事件（Daily Digest、事件告警、Profile Reload 结果等）按 Cooldown 限流，可正常重复。</p></CardContent></Card>
        </div>

        <div className="space-y-5">
          <Card><CardHeader><CardTitle>事件规则</CardTitle><p className="text-xs text-text-tertiary">每个通知渠道独立控制事件、冷却时间和静默时段。规则区固定高度滚动，避免设置页被规则数量无限拉长。</p></CardHeader><CardContent className="max-h-[680px] space-y-2 overflow-y-auto pr-1">
            {rules.isLoading ? <p className="text-sm text-text-secondary">加载中…</p> : rules.data?.map((rule) => <RuleRow key={rule.id} rule={rule} channelName={channels.data?.find((c) => c.id === rule.channelId)?.name ?? "通知渠道"} onChanged={refresh} />)}
          </CardContent></Card>
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2"><History className="h-4 w-4 text-text-secondary" /><CardTitle>最近通知</CardTitle></div>
                <div className="flex items-center gap-2">
                  <Select value={String(historyLimit)} onValueChange={(value) => setHistoryLimit(Number(value))}>
                    <SelectTrigger className="h-8 w-[104px] text-xs" aria-label="通知历史条数"><SelectValue /></SelectTrigger>
                    <SelectContent>{HISTORY_LIMITS.map((limit) => <SelectItem key={limit} value={String(limit)}>{limit} 条</SelectItem>)}</SelectContent>
                  </Select>
                  <Button size="sm" variant="ghost" aria-label="导出通知历史 CSV" disabled={!historyRows.length} onClick={exportHistory}><Download className="h-3.5 w-3.5" />导出 CSV</Button>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {STATUS_FILTERS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => setStatusFilter(item.value)}
                    className={cn(
                      "touch-target rounded-pill border px-3 py-1.5 text-xs font-medium transition-colors duration-hover",
                      statusFilter === item.value
                        ? "border-accent/30 bg-accent/12 text-accent"
                        : "border-border bg-surface text-text-secondary hover:text-text-primary",
                    )}
                  >
                    {item.label} {statusCount(item.value)}
                  </button>
                ))}
                <Select value={eventTypeFilter} onValueChange={setEventTypeFilter}>
                  <SelectTrigger className="h-8 w-[150px] text-xs" aria-label="事件类型筛选"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部事件</SelectItem>
                    {eventTypeOptions.map((type) => <SelectItem key={type} value={type}>{eventTypeLabel(type)}</SelectItem>)}
                  </SelectContent>
                </Select>
                <span className="text-xs text-text-tertiary">计数为最近 30 天（不受筛选影响）</span>
              </div>
            </CardHeader>
            <CardContent className="max-h-[520px] divide-y divide-border/50 overflow-y-auto pr-1">
              {history.isLoading ? (
                <p className="py-5 text-center text-sm text-text-secondary">加载中…</p>
              ) : history.isError ? (
                <ErrorStateView error={history.error} api="/api/notifications/history" compact onRetry={() => history.refetch()} />
              ) : historyRows.length ? historyRows.map((item) => <div key={item.id} className="flex gap-3 py-3 first:pt-0 last:pb-0"><span className="mt-1"><StatusBadge status={item.status} /></span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><p className="truncate text-sm font-medium text-text-primary">{item.title}</p><span className="text-[11px] text-text-tertiary" title={item.eventType}>{eventTypeLabel(item.eventType)}</span></div><p className="mt-0.5 line-clamp-2 text-xs text-text-secondary">{item.body}</p><p className="mt-1 text-[11px] text-text-tertiary">{new Date(item.createdAt).toLocaleString()}{item.errorMessage ? ` · ${item.errorMessage}` : ""}</p></div></div>) : <p className="py-5 text-center text-sm text-text-secondary">暂无通知历史。</p>}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

function ChannelCard({ channel, onChanged }: { channel: NotificationChannel; onChanged: () => Promise<void> }) {
  const isWebhook = channel.provider === "webhook";
  const [replacement, setReplacement] = useState("");
  const [tokenReplacement, setTokenReplacement] = useState("");
  const mutation = useMutation({
    mutationFn: (input: { enabled?: boolean; endpoint?: string; token?: string }) => coreApi.updateNotificationChannel(channel.id, input),
    onSuccess: async () => { setReplacement(""); setTokenReplacement(""); await onChanged(); },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "更新渠道失败"),
  });
  const test = useMutation({ mutationFn: () => coreApi.testNotificationChannel(channel.id), onSuccess: async () => { toast.success(`${PROVIDER_LABEL[channel.provider]} 测试通知已发送`); await onChanged(); }, onError: (error) => toast.error(error instanceof CoreApiError ? error.message : `${PROVIDER_LABEL[channel.provider]} 测试失败`) });
  const remove = useMutation({ mutationFn: () => coreApi.deleteNotificationChannel(channel.id), onSuccess: async () => { toast.success("通知渠道已删除"); await onChanged(); } });
  const configuredLabel = isWebhook ? (channel.configured ? "URL 已加密保存" : "未配置 URL") : channel.configured ? "Token 已加密" : "未配置 Token";
  // Blank inputs mean "unchanged": only non-empty fields go on the wire.
  const hasReplacement = Boolean(replacement.trim()) || (isWebhook && Boolean(tokenReplacement.trim()));
  return <div className="rounded-[14px] border border-border/60 bg-surface-tertiary/30 p-3.5"><div className="flex items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2"><Bell className="h-4 w-4 text-accent" /><div className="min-w-0"><div className="flex min-w-0 items-center gap-2"><p className="truncate text-sm font-semibold text-text-primary">{channel.name}</p><Badge variant={isWebhook ? "purple" : "info"}>{PROVIDER_LABEL[channel.provider]}</Badge></div><p className="text-[11px] text-text-tertiary">{configuredLabel}</p></div></div><Switch checked={channel.enabled} onCheckedChange={(enabled) => mutation.mutate({ enabled })} /></div><div className="mt-3 space-y-2"><div className="flex gap-2"><Input type={isWebhook ? "text" : "password"} value={replacement} onChange={(e) => setReplacement(e.target.value)} placeholder={isWebhook ? "替换 Webhook URL（可选）" : "替换 Token URL（可选）"} autoComplete="off" aria-label={isWebhook ? "替换 Webhook URL" : "替换 Token URL"} /><Button size="sm" variant="secondary" disabled={!hasReplacement || mutation.isPending} onClick={() => mutation.mutate({ ...(replacement.trim() ? { endpoint: replacement.trim() } : {}), ...(isWebhook && tokenReplacement.trim() ? { token: tokenReplacement.trim() } : {}) })}><KeyRound className="h-3.5 w-3.5" />更新</Button></div>{isWebhook && <Input type="password" value={tokenReplacement} onChange={(e) => setTokenReplacement(e.target.value)} placeholder="替换令牌（可选，留空保持不变）" autoComplete="new-password" aria-label="替换 Webhook 令牌" />}</div><div className="mt-2 flex gap-2"><Button size="sm" variant="ghost" disabled={test.isPending} onClick={() => test.mutate()}>{test.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}测试</Button><Button size="sm" variant="ghost" className="text-danger hover:text-danger" disabled={remove.isPending} onClick={() => remove.mutate()}><Trash2 className="h-3.5 w-3.5" />删除</Button></div></div>;
}

function RuleRow({ rule, channelName, onChanged }: { rule: NotificationRule; channelName: string; onChanged: () => Promise<void> }) {
  const [cooldown, setCooldown] = useState(String(rule.cooldownSeconds));
  const [quietStart, setQuietStart] = useState(rule.quietStart ?? "");
  const [quietEnd, setQuietEnd] = useState(rule.quietEnd ?? "");
  const [timeZone, setTimeZone] = useState(rule.timeZone);
  const mutation = useMutation({ mutationFn: (input: Parameters<typeof coreApi.updateNotificationRule>[1]) => coreApi.updateNotificationRule(rule.id, input), onSuccess: onChanged, onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "更新规则失败") });
  return <div className="rounded-[12px] border border-border/50 px-3 py-3"><div className="flex items-center justify-between gap-3"><div className="min-w-0"><p className="truncate text-xs font-semibold text-text-primary" title={rule.eventType}>{eventTypeLabel(rule.eventType)}</p><p className="text-[11px] text-text-tertiary">{channelName}</p></div><Switch checked={rule.enabled} onCheckedChange={(enabled) => mutation.mutate({ enabled })} /></div><div className="mt-3 grid gap-2 sm:grid-cols-[120px_110px_110px_minmax(130px,1fr)_auto]"><Input type="number" min={0} max={86400} value={cooldown} onChange={(e) => setCooldown(e.target.value)} aria-label="Cooldown 秒" /><Input type="time" value={quietStart} onChange={(e) => setQuietStart(e.target.value)} aria-label="Quiet start" /><Input type="time" value={quietEnd} onChange={(e) => setQuietEnd(e.target.value)} aria-label="Quiet end" /><Input value={timeZone} onChange={(e) => setTimeZone(e.target.value)} placeholder="Asia/Shanghai" aria-label="Time zone" /><Button size="sm" variant="secondary" disabled={mutation.isPending} onClick={() => mutation.mutate({ cooldownSeconds: Number(cooldown) || 0, quietStart: quietStart || null, quietEnd: quietEnd || null, timeZone })}><Check className="h-3.5 w-3.5" />保存</Button></div><p className="mt-1.5 text-[11px] text-text-tertiary">Cooldown 秒 · Quiet Start · Quiet End · IANA Time Zone</p></div>;
}

function StatusBadge({ status }: { status: HistoryStatus }) {
  if (status === "sent") return <Badge variant="success">{STATUS_LABEL.sent}</Badge>;
  if (status === "error") return <Badge variant="danger">{STATUS_LABEL.error}</Badge>;
  return <Badge variant="muted">{STATUS_LABEL.suppressed}</Badge>;
}
