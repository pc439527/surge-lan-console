import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, FileText, Search } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Drawer, DrawerBody, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/Drawer";
import { Input } from "@/components/ui/Input";
import { MetricStrip } from "@/components/ui/MetricStrip";
import { PageHeader } from "@/components/ui/PageHeader";
import { Skeleton } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/Dialog";
import { useSurgeClient, useSurgeClientState } from "@/app/surge-client-context";
import { surgeKeys } from "@/lib/surge-keys";
import { DataEmpty, ErrorStateView } from "@/components/data-state";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";
import { NoClientNotice } from "@/features/shared/NoClientNotice";
import { CapabilityNotice } from "@/features/shared/CapabilityNotice";
import { useCapabilityFeature } from "@/features/shared/capability";
import type { ModuleInfo } from "@/api/types";

function moduleTypeLabel(type: string | undefined): string | null {
  if (!type) return null;
  if (type === "internal") return "内置";
  if (type === "local") return "本地";
  if (type === "installed") return "已安装";
  return type;
}

export function ModulesPage() {
  const { client, connectionId } = useSurgeClientState();
  const surgeClient = useSurgeClient();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [pendingToggle, setPendingToggle] = useState<{ name: string; enabled: boolean } | null>(null);
  const [detailTarget, setDetailTarget] = useState<ModuleInfo | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useKeyboardShortcuts({ "/": () => searchRef.current?.focus() });

  const capModules = useCapabilityFeature("modules");
  const capUnsupported = capModules === "unsupported";

  const modulesQuery = useQuery({
    queryKey: surgeKeys.modules(connectionId),
    queryFn: () => surgeClient!.getModuleList(),
    enabled: !!surgeClient && !capUnsupported,
  });

  const detailQuery = useQuery({
    queryKey: surgeKeys.moduleDetail(connectionId, detailTarget?.name ?? ""),
    queryFn: ({ signal }) => surgeClient!.getModuleDetail(detailTarget!.name, signal),
    enabled: !!surgeClient && detailTarget !== null && typeof surgeClient.getModuleDetail === "function",
    staleTime: 60_000,
    retry: false,
  });

  const toggle = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) =>
      surgeClient!.updateModule(name, enabled),
    onSuccess: (_d, { name, enabled }) => {
      queryClient.setQueryData(
        surgeKeys.modules(connectionId),
        (prev: ModuleInfo[] | undefined) =>
          prev?.map((m) => (m.name === name ? { ...m, enabled } : m)) ?? prev,
      );
      toast.success(`${name} 已${enabled ? "启用" : "停用"}`);
      setPendingToggle(null);
    },
    onError: () => {
      toast.error("更新模块失败");
      setPendingToggle(null);
    },
  });

  if (!client) return <NoClientNotice page="模块" />;

  const modules = modulesQuery.data ?? [];
  const query = search.trim().toLowerCase();
  const filtered = modules.filter((module) =>
    [module.name, module.description ?? "", module.category ?? "", module.type ?? ""]
      .some((part) => part.toLowerCase().includes(query)),
  );
  const enabledCount = modules.filter((module) => module.enabled).length;
  const disabledCount = modules.length - enabledCount;
  const errorCount = modules.filter((module) => Boolean(module.loadError)).length;

  return (
    <div className="space-y-5 lg:space-y-6">
      <PageHeader
        eyebrow="Surge"
        title="模块"
        description="查看当前实例的已安装模块元数据、加载状态与定义详情，并控制启用状态。"
      />

      {capUnsupported ? (
        <CapabilityNotice feature="modules" api="/v1/modules" />
      ) : (
        <>
          <MetricStrip
            items={[
              { label: "模块总数", value: modules.length, detail: "当前实例", tone: "accent" },
              { label: "已启用", value: enabledCount, detail: "正在生效", tone: enabledCount > 0 ? "success" : "muted" },
              { label: "已停用", value: disabledCount, detail: "当前关闭", tone: disabledCount > 0 ? "warning" : "muted" },
              errorCount > 0
                ? { label: "加载异常", value: errorCount, detail: "存在 load-error", tone: "danger" }
                : { label: "当前匹配", value: filtered.length, detail: search ? `搜索：${search}` : "全部模块", tone: "muted" },
            ]}
          />

          <Card>
            <CardHeader className="flex-row items-end justify-between gap-4">
              <div>
                <CardTitle>模块列表</CardTitle>
                <p className="mt-1 text-xs text-text-tertiary">切换状态前会要求确认；Surge 6.11+ 设备支持展示元数据与模块源码。</p>
              </div>
              <div className="relative w-full max-w-sm">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-tertiary" />
                <Input
                  ref={searchRef}
                  className="pl-9"
                  placeholder="搜索模块名称、分类或说明…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
            </CardHeader>
            <CardContent className="p-2 pt-1">
              {modulesQuery.isLoading ? (
                <div className="space-y-2 p-3">
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                  <Skeleton className="h-14 w-full" />
                </div>
              ) : modulesQuery.isError ? (
                <ErrorStateView error={modulesQuery.error} api="/v1/modules" compact onRetry={() => modulesQuery.refetch()} />
              ) : filtered.length === 0 ? (
                <DataEmpty
                  title={search ? "没有匹配的模块" : "没有发现已安装模块"}
                  description={
                    search
                      ? "调整搜索词后重试。"
                      : "当前 Surge 实例没有返回模块数据。如果期望有模块，请检查平台能力与 API Diagnostics。"
                  }
                  compact
                />
              ) : (
                <div className="divide-y divide-border/50">
                  {filtered.map((module) => {
                    const typeTag = moduleTypeLabel(module.type);
                    const version = module.header?.version;
                    const sectionSummary = module.sections
                      ? Object.entries(module.sections)
                          .filter(([, count]) => count > 0)
                          .map(([section, count]) => `${section} ${count}`)
                          .join(" · ")
                      : "";
                    return (
                      <div
                        key={module.name}
                        className="flex min-h-[64px] items-center justify-between gap-4 rounded-[12px] px-3 py-3 transition-colors duration-hover hover:bg-elevated/45"
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <span className={module.loadError ? "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-pill bg-danger" : module.enabled ? "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-pill bg-success" : "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-pill bg-text-tertiary/50"} />
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-text-primary">{module.name}</p>
                            {module.description && (
                              <p className="mt-0.5 line-clamp-2 text-xs text-text-secondary">{module.description}</p>
                            )}
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <Badge variant={module.enabled ? "success" : "muted"}>{module.enabled ? "已启用" : "已停用"}</Badge>
                              {typeTag && <Badge variant="muted">{typeTag}</Badge>}
                              {module.category && <Badge variant="muted">{module.category}</Badge>}
                              {version && <Badge variant="muted" className="font-mono">v{version}</Badge>}
                              {sectionSummary && (
                                <span className="text-[11px] text-text-tertiary">{sectionSummary}</span>
                              )}
                            </div>
                            {module.loadError && (
                              <p className="mt-1.5 flex items-center gap-1 text-xs text-danger">
                                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                                <span className="break-words">{module.loadError}</span>
                              </p>
                            )}
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="touch-target"
                            aria-label={`查看 ${module.name} 详情`}
                            onClick={() => setDetailTarget(module)}
                          >
                            <FileText className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">详情</span>
                          </Button>
                          <Switch
                            checked={module.enabled}
                            onCheckedChange={(enabled) => setPendingToggle({ name: module.name, enabled })}
                            aria-label={`切换 ${module.name}`}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <Drawer open={detailTarget !== null} onOpenChange={(open) => { if (!open) setDetailTarget(null); }}>
        <DrawerContent side="right" className="w-[min(560px,100vw)]">
          <DrawerHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DrawerTitle className="truncate">{detailTarget?.name ?? "模块详情"}</DrawerTitle>
              {detailTarget && (
                <Badge variant={detailTarget.enabled ? "success" : "muted"}>
                  {detailTarget.enabled ? "已启用" : "已停用"}
                </Badge>
              )}
            </div>
            <DrawerDescription>
              {detailTarget?.description ?? "来源：GET /v1/modules/detail（Surge Mac 6.11+ / iOS 6.0+）"}
            </DrawerDescription>
          </DrawerHeader>
          <DrawerBody className="space-y-4">
            {detailQuery.isPending ? (
              <div className="space-y-2">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-64 w-full" />
              </div>
            ) : detailQuery.isError ? (
              <ErrorStateView
                error={detailQuery.error}
                api="/v1/modules/detail"
                compact
                onRetry={() => detailQuery.refetch()}
              />
            ) : detailQuery.data ? (
              <>
                <div className="grid grid-cols-2 gap-3 rounded-[12px] border border-border/60 bg-surface-tertiary/45 p-3 text-xs">
                  <div>
                    <p className="text-text-tertiary">类型</p>
                    <p className="mt-0.5 font-medium text-text-primary">{moduleTypeLabel(detailQuery.data.type) ?? "—"}</p>
                  </div>
                  <div>
                    <p className="text-text-tertiary">更新时间</p>
                    <p className="mt-0.5 font-medium text-text-primary">
                      {detailQuery.data["updated-at"] ? new Date(detailQuery.data["updated-at"] * 1000).toLocaleString() : "内置 / 未知"}
                    </p>
                  </div>
                  {detailQuery.data.path && (
                    <div className="col-span-2">
                      <p className="text-text-tertiary">路径</p>
                      <p className="mt-0.5 break-all font-mono text-[11px] text-text-secondary">{detailQuery.data.path}</p>
                    </div>
                  )}
                  {detailQuery.data.arguments && detailQuery.data.arguments.length > 0 && (
                    <div className="col-span-2">
                      <p className="text-text-tertiary">声明参数（仅参数名，不含值）</p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {detailQuery.data.arguments.map((arg) => (
                          <Badge key={arg} variant="muted" className="font-mono">{arg}</Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {detailQuery.data.header && Object.keys(detailQuery.data.header).length > 0 && (
                  <div className="rounded-[12px] border border-border/60 p-3">
                    <p className="text-xs font-medium text-text-secondary">模块 Header 字段</p>
                    <dl className="mt-2 space-y-1.5 text-xs">
                      {Object.entries(detailQuery.data.header).map(([k, v]) => (
                        <div key={k} className="flex items-start justify-between gap-3">
                          <dt className="shrink-0 font-mono text-text-tertiary">#{`!`}{k}</dt>
                          <dd className="min-w-0 break-all text-right text-text-primary">{v}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}

                <div>
                  <p className="mb-1.5 text-xs font-medium text-text-secondary">模块定义原文（只读）</p>
                  <pre className="max-h-[420px] overflow-auto rounded-[12px] border border-border/60 bg-surface-tertiary/45 p-3 font-mono text-xs leading-5 text-text-primary whitespace-pre-wrap break-all">
                    {detailQuery.data.text || "（空内容）"}
                  </pre>
                </div>
              </>
            ) : null}
          </DrawerBody>
        </DrawerContent>
      </Drawer>

      <Dialog open={pendingToggle !== null} onOpenChange={(open) => !open && setPendingToggle(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {pendingToggle?.enabled ? "启用" : "停用"} {pendingToggle?.name}？
            </DialogTitle>
            <DialogDescription>
              {pendingToggle?.enabled ? "这将启用该模块并立即影响当前 Surge 实例。" : "这将停用该模块并立即影响当前 Surge 实例。"}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPendingToggle(null)}>取消</Button>
            <Button
              variant={pendingToggle?.enabled ? "default" : "destructive"}
              onClick={() => pendingToggle && toggle.mutate(pendingToggle)}
              disabled={toggle.isPending}
            >
              确认
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
