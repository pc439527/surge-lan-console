import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ChevronLeft, ChevronRight, FileCode, Filter, Loader2, RefreshCw, Save, Search } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Drawer, DrawerBody, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/Drawer";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { Textarea } from "@/components/ui/Textarea";
import { DataEmpty, ErrorStateView } from "@/components/data-state";
import { useSurgeClientState } from "@/app/surge-client-context";
import { SurgeError } from "@/api/errors";
import type { CaptureFilterScope, CaptureFilterType, CaptureSessionRequest } from "@/api/types";
import { surgeKeys } from "@/lib/surge-keys";
import { formatBytes } from "@/lib/format";

function decodeBase64Preview(base64: string): { text: string; binary: boolean } {
  try {
    const binaryString = atob(base64);
    const bytes = new Uint8Array(binaryString.length);
    for (let i = 0; i < binaryString.length; i += 1) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const nonPrintable = [...text.slice(0, 512)].filter((ch) => {
      const code = ch.charCodeAt(0);
      return code < 9 || (code > 13 && code < 32);
    }).length;
    if (text.length > 0 && nonPrintable / Math.min(text.length, 512) > 0.15) {
      return { text: `（二进制或已压缩内容，原始大小 ${bytes.length} B，base64 前 200 字符）\n${base64.slice(0, 200)}`, binary: true };
    }
    return { text, binary: false };
  } catch {
    return { text: base64, binary: true };
  }
}

/**
 * HTTP Capture Filters drawer (GET / POST /v1/capture/filters, Mac 6.11+ / iOS 6.0+).
 */
export function CaptureFiltersDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { client, connectionId } = useSurgeClientState();
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<CaptureFilterScope>("in-memory");
  const [httpOnly, setHttpOnly] = useState(false);
  const [hideCrashReporterRequests, setHideCrashReporterRequests] = useState(false);
  const [hideAppleRequests, setHideAppleRequests] = useState(false);
  const [hideUDP, setHideUDP] = useState(false);
  const [filterType, setFilterType] = useState<CaptureFilterType>("off");
  const [keywordsText, setKeywordsText] = useState("");

  const query = useQuery({
    queryKey: surgeKeys.captureFilters(connectionId),
    queryFn: ({ signal }) => client!.getCaptureFilters(signal),
    enabled: open && !!client && typeof client.getCaptureFilters === "function",
    staleTime: 10_000,
    retry: false,
  });

  useEffect(() => {
    const cfg = query.data?.filters?.[scope];
    if (!cfg) return;
    setHttpOnly(Boolean(cfg.httpOnly));
    setHideCrashReporterRequests(Boolean(cfg.hideCrashReporterRequests));
    setHideAppleRequests(Boolean(cfg.hideAppleRequests));
    setHideUDP(Boolean(cfg.hideUDP));
    const normalizedType = cfg.type === "with-keywords" || cfg.type === "without-keywords" || cfg.type === "pattern"
      ? cfg.type
      : "off";
    setFilterType(normalizedType);
    setKeywordsText((cfg.keywords ?? []).join("\n"));
  }, [query.data, scope]);

  const saveMutation = useMutation({
    mutationFn: () =>
      client!.updateCaptureFilters({
        scope,
        httpOnly,
        hideCrashReporterRequests,
        hideAppleRequests,
        hideUDP,
        type: filterType,
        keywords: keywordsText
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: surgeKeys.captureFilters(connectionId) });
      toast.success(`已保存 ${scope === "in-memory" ? "内存" : "磁盘"} 抓包过滤规则`);
    },
    onError: (error) => {
      toast.error(error instanceof SurgeError ? error.message : "保存抓包过滤规则失败");
    },
  });

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent side="right" className="w-[min(560px,100vw)]">
        <DrawerHeader className="pr-12">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-text-secondary" />
            <DrawerTitle>抓包过滤器</DrawerTitle>
            {query.data?.active && (
              <Badge variant="info">当前生效：{query.data.active}</Badge>
            )}
          </div>
          <DrawerDescription>
            分别管理 in-memory（未开启 HTTP Capture 时的内存最近请求）与 on-disk（持久化抓包会话）的记录过滤条件。
          </DrawerDescription>
        </DrawerHeader>
        <DrawerBody className="space-y-4">
          <SegmentedControl
            aria-label="抓包过滤作用域"
            value={scope}
            onChange={(value: CaptureFilterScope) => setScope(value)}
            options={[
              { value: "in-memory" as const, label: "内存（in-memory）" },
              { value: "on-disk" as const, label: "磁盘（on-disk）" },
            ]}
          />

          {query.isPending ? (
            <div className="space-y-2">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : query.isError ? (
            <ErrorStateView error={query.error} api="/v1/capture/filters" compact onRetry={() => void query.refetch()} />
          ) : (
            <div className="space-y-4">
              <div className="divide-y divide-border/50 rounded-[12px] border border-border/60 px-3">
                <ToggleField label="仅记录 HTTP/HTTPS" description="跳过纯 TCP/UDP 连接" checked={httpOnly} onChange={setHttpOnly} />
                <ToggleField label="隐藏崩溃上报请求" description="hideCrashReporterRequests" checked={hideCrashReporterRequests} onChange={setHideCrashReporterRequests} />
                <ToggleField label="隐藏 Apple 系统请求" description="hideAppleRequests" checked={hideAppleRequests} onChange={setHideAppleRequests} />
                <ToggleField label="隐藏 UDP 请求" description="hideUDP" checked={hideUDP} onChange={setHideUDP} />
              </div>

              <label className="block space-y-1.5 text-xs text-text-secondary">
                <span className="font-medium text-text-primary">匹配模式</span>
                <select
                  aria-label="抓包匹配模式"
                  value={filterType}
                  onChange={(event) => setFilterType(event.target.value as CaptureFilterType)}
                  className="touch-target h-9 w-full rounded-[10px] border border-border bg-surface px-3 text-xs text-text-primary"
                >
                  <option value="off">关闭关键字过滤（off）</option>
                  <option value="with-keywords">仅记录包含关键字的 URL（with-keywords）</option>
                  <option value="without-keywords">排除包含关键字的 URL（without-keywords）</option>
                  <option value="pattern">通配符模式（pattern，支持 * / ? 与 - 排除）</option>
                </select>
              </label>

              <label className="block space-y-1.5 text-xs text-text-secondary">
                <span className="font-medium text-text-primary">关键字 / 匹配规则（每行一条）</span>
                <Textarea
                  value={keywordsText}
                  onChange={(event) => setKeywordsText(event.target.value)}
                  placeholder={"example.com\n-*google*\n*"}
                  className="min-h-28 font-mono text-xs"
                />
              </label>

              <div className="flex items-center justify-end gap-2">
                <Button size="sm" variant="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>
                  <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
                  重新加载
                </Button>
                <Button size="sm" disabled={saveMutation.isPending} onClick={() => saveMutation.mutate()}>
                  {saveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                  保存过滤规则
                </Button>
              </div>
            </div>
          )}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function ToggleField({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="text-xs font-medium text-text-primary">{label}</p>
        <p className="mt-0.5 text-[11px] text-text-tertiary">{description}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

/**
 * Saved HTTP Capture Sessions browser (GET /v1/capture/sessions,
 * /v1/capture/sessions/requests, /v1/capture/sessions/data — Mac 6.11+ / iOS 6.0+).
 */
export function CaptureSessionsDrawer({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { client, connectionId } = useSurgeClientState();
  const [includeSize, setIncludeSize] = useState(false);
  const [selectedSession, setSelectedSession] = useState<string | null>(null);
  const [filterInput, setFilterInput] = useState("");
  const [appliedFilter, setAppliedFilter] = useState("");
  const [offset, setOffset] = useState(0);
  const [activeRequest, setActiveRequest] = useState<CaptureSessionRequest | null>(null);
  const [bodyType, setBodyType] = useState<"request" | "response">("response");
  const pageSize = 50;

  const sessionsQuery = useQuery({
    queryKey: surgeKeys.captureSessions(connectionId, includeSize),
    queryFn: ({ signal }) => client!.getCaptureSessions(includeSize, signal),
    enabled: open && !!client && typeof client.getCaptureSessions === "function",
    staleTime: 15_000,
    retry: false,
  });

  const requestsQuery = useQuery({
    queryKey: surgeKeys.captureSessionRequests(connectionId, selectedSession ?? "", appliedFilter, offset),
    queryFn: ({ signal }) =>
      client!.getCaptureSessionRequests(selectedSession!, { offset, limit: pageSize, filter: appliedFilter }, signal),
    enabled: open && Boolean(selectedSession) && !!client && typeof client.getCaptureSessionRequests === "function",
    staleTime: 15_000,
    retry: false,
  });

  const bodyMutation = useMutation({
    mutationFn: ({ session, key, type }: { session: string; key: string; type: "request" | "response" }) =>
      client!.getCaptureSessionData(session, key, type, { offset: 0, length: 256 * 1024 }),
    onError: (error) => {
      toast.error(error instanceof SurgeError ? error.message : "读取抓包 Body 失败");
    },
  });

  const sessions = sessionsQuery.data ?? [];
  const sessionReqData = requestsQuery.data;
  const totalCount = sessionReqData?.matched ?? sessionReqData?.total ?? 0;

  const selectSession = (name: string) => {
    setSelectedSession(name);
    setOffset(0);
    setFilterInput("");
    setAppliedFilter("");
    setActiveRequest(null);
    bodyMutation.reset();
  };

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent side="right" className="w-[min(860px,100vw)]">
        <DrawerHeader className="pr-12">
          <div className="flex flex-wrap items-center gap-2">
            <Archive className="h-4 w-4 text-text-secondary" />
            <DrawerTitle>已保存抓包会话</DrawerTitle>
            {selectedSession && <Badge variant="info" className="font-mono">{selectedSession}</Badge>}
          </div>
          <DrawerDescription>
            浏览 Surge 持久化到磁盘的 HTTP Capture 会话与请求列表，支持服务端筛选与按需读取请求/响应体。
          </DrawerDescription>
        </DrawerHeader>
        <DrawerBody className="space-y-4">
          {!selectedSession ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-text-secondary">
                  <Switch checked={includeSize} onCheckedChange={setIncludeSize} aria-label="计算磁盘占用" />
                  <span>计算会话磁盘体积（include_size=true）</span>
                </label>
                <Button size="sm" variant="secondary" disabled={sessionsQuery.isFetching} onClick={() => void sessionsQuery.refetch()}>
                  <RefreshCw className={`h-3.5 w-3.5 ${sessionsQuery.isFetching ? "animate-spin" : ""}`} />
                  刷新会话
                </Button>
              </div>
              {sessionsQuery.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-16 w-full" />
                  <Skeleton className="h-16 w-full" />
                </div>
              ) : sessionsQuery.isError ? (
                <ErrorStateView error={sessionsQuery.error} api="/v1/capture/sessions" compact onRetry={() => void sessionsQuery.refetch()} />
              ) : sessions.length === 0 ? (
                <DataEmpty
                  title="暂无已保存抓包会话"
                  description="在设置中开启 HTTP Capture 后，捕获的会话会自动持久化并展示在此处。"
                  compact
                />
              ) : (
                <div className="divide-y divide-border/50 rounded-[12px] border border-border/60">
                  {sessions.map((session) => (
                    <button
                      key={session.name}
                      type="button"
                      onClick={() => selectSession(session.name)}
                      className="flex w-full items-center justify-between gap-4 px-3.5 py-3 text-left transition-colors duration-hover hover:bg-elevated/50"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold text-text-primary">{session.name}</span>
                          <Badge variant={session.active ? "warning" : "muted"}>
                            {session.active ? "录制中" : "已结束"}
                          </Badge>
                          {session.endReason && <Badge variant="muted">{session.endReason}</Badge>}
                        </div>
                        <p className="text-[11px] text-text-tertiary">
                          {session.requestCount !== undefined ? `${session.requestCount} 条请求` : "请求数未知"}
                          {session.size !== undefined ? ` · ${formatBytes(session.size)}` : ""}
                          {session.createdDate ? ` · ${new Date(session.createdDate * 1000).toLocaleString()}` : ""}
                        </p>
                      </div>
                      <ChevronRight className="h-4 w-4 shrink-0 text-text-tertiary" />
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setSelectedSession(null);
                    setActiveRequest(null);
                    bodyMutation.reset();
                  }}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  返回会话列表
                </Button>
                <div className="relative min-w-[200px] flex-1">
                  <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
                  <Input
                    className="h-8 pl-8 text-xs"
                    placeholder="服务端筛选 URL / Host / 策略 / 规则 / 状态…"
                    value={filterInput}
                    onChange={(event) => setFilterInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        setOffset(0);
                        setAppliedFilter(filterInput.trim());
                      }
                    }}
                  />
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setOffset(0);
                    setAppliedFilter(filterInput.trim());
                  }}
                >
                  筛选
                </Button>
              </div>

              {requestsQuery.isPending ? (
                <div className="space-y-2">
                  <Skeleton className="h-12 w-full" />
                  <Skeleton className="h-12 w-full" />
                </div>
              ) : requestsQuery.isError ? (
                <ErrorStateView error={requestsQuery.error} api="/v1/capture/sessions/requests" compact onRetry={() => void requestsQuery.refetch()} />
              ) : !sessionReqData || sessionReqData.requests.length === 0 ? (
                <DataEmpty title="没有匹配的抓包请求" description="调整筛选条件或切换其他会话。" compact />
              ) : (
                <>
                  <div className="flex items-center justify-between text-xs text-text-tertiary">
                    <span>
                      显示第 {offset + 1}–{offset + sessionReqData.returned} 条 · 共 {totalCount} 条
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={offset === 0}
                        onClick={() => setOffset((prev) => Math.max(0, prev - pageSize))}
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        上一页
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={offset + sessionReqData.returned >= totalCount}
                        onClick={() => setOffset((prev) => prev + pageSize)}
                      >
                        下一页
                        <ChevronRight className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>

                  <div className="max-h-[300px] divide-y divide-border/50 overflow-y-auto rounded-[12px] border border-border/60">
                    {sessionReqData.requests.map((req) => {
                      const isCurrent = activeRequest?.key === req.key;
                      return (
                        <button
                          key={req.key}
                          type="button"
                          onClick={() => {
                            setActiveRequest(req);
                            bodyMutation.reset();
                          }}
                          className={`flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left transition-colors duration-hover hover:bg-elevated/50 ${isCurrent ? "bg-accent/10" : ""}`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <Badge variant="muted" className="font-mono text-[11px]">{req.method || "REQ"}</Badge>
                              <span className="truncate font-mono text-xs text-text-primary">{req.URL}</span>
                            </div>
                            <p className="mt-1 truncate text-[11px] text-text-tertiary">
                              {req.policyName || "—"} · {req.rule || "—"} · {formatBytes((req.inBytes ?? 0) + (req.outBytes ?? 0))}
                            </p>
                          </div>
                          <Badge variant={req.failed ? "danger" : "success"} className="shrink-0">
                            {req.status || (req.failed ? "失败" : "完成")}
                          </Badge>
                        </button>
                      );
                    })}
                  </div>

                  {activeRequest && (
                    <div className="space-y-3 rounded-[12px] border border-border/60 bg-surface-tertiary/35 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-mono text-xs font-medium text-text-primary">{activeRequest.URL}</p>
                          <p className="mt-0.5 text-[11px] text-text-tertiary">
                            提示：请求/响应体可能包含敏感凭据，仅在手动点击后按需读取（单次上限 256 KB）。
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <SegmentedControl
                            aria-label="Body 类型"
                            value={bodyType}
                            onChange={(value: "request" | "response") => setBodyType(value)}
                            options={[
                              { value: "response" as const, label: "Response" },
                              { value: "request" as const, label: "Request" },
                            ]}
                          />
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={bodyMutation.isPending}
                            onClick={() =>
                              bodyMutation.mutate({
                                session: selectedSession,
                                key: activeRequest.key,
                                type: bodyType,
                              })
                            }
                          >
                            {bodyMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileCode className="h-3.5 w-3.5" />}
                            读取 Body
                          </Button>
                        </div>
                      </div>

                      {bodyMutation.data && (
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-text-tertiary">
                            <span>总长度：{formatBytes(bodyMutation.data.length)}</span>
                            <span>偏移：{bodyMutation.data.offset}</span>
                            {bodyMutation.data.truncated && <Badge variant="warning">已截断（仅预览首段）</Badge>}
                          </div>
                          <pre className="max-h-[260px] overflow-auto rounded-[10px] border border-border/60 bg-surface p-3 font-mono text-[11px] leading-5 text-text-primary whitespace-pre-wrap break-all">
                            {decodeBase64Preview(bodyMutation.data.data).text || "（空内容）"}
                          </pre>
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
