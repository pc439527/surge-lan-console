import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, FolderKanban, Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import { DataEmpty, ErrorStateView } from "@/components/data-state";
import { useSurgeClientState } from "@/app/surge-client-context";
import { SurgeError } from "@/api/errors";
import { surgeKeys } from "@/lib/surge-keys";

const TYPE_LABEL: Record<string, string> = {
  ruleset: "规则集",
  domainset: "域名集",
  script: "脚本",
  "policy-group": "外部策略组",
  data: "数据",
};

/**
 * External Resources inventory & updater (GET /v1/external_resources,
 * POST /v1/external_resources/update, Mac 6.10.0+ / iOS 5.23.0+).
 */
export function ExternalResourcesCard() {
  const { client, connectionId } = useSurgeClientState();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [updatingKey, setUpdatingKey] = useState<string | null>(null);

  const query = useQuery({
    queryKey: surgeKeys.externalResources(connectionId),
    queryFn: ({ signal }) => client!.getExternalResources(signal),
    enabled: !!client && typeof client.getExternalResources === "function",
    staleTime: 30_000,
    retry: false,
  });

  const updateMutation = useMutation({
    mutationFn: (key: string) => client!.updateExternalResources(key),
    onMutate: (key) => setUpdatingKey(key),
    onSuccess: async (result, key) => {
      await queryClient.invalidateQueries({ queryKey: surgeKeys.externalResources(connectionId) });
      const entries = Object.entries(result);
      const failed = entries.filter(([, status]) => status !== "success");
      if (failed.length > 0) {
        toast.warning(
          key === "all"
            ? `外部资源更新完成，但有 ${failed.length} 项失败`
            : `更新失败：${failed[0]?.[1] ?? "未知错误"}`,
        );
      } else {
        toast.success(key === "all" ? `已更新 ${entries.length || "全部"} 个远程资源` : "外部资源已更新");
      }
    },
    onError: (error) => {
      toast.error(error instanceof SurgeError ? error.message : "更新外部资源失败");
    },
    onSettled: () => setUpdatingKey(null),
  });

  const resources = useMemo(() => query.data ?? [], [query.data]);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return resources;
    return resources.filter((item) =>
      [item.path, item.type, item.fromModule ?? "", item.error ?? ""]
        .some((field) => field.toLowerCase().includes(q)),
    );
  }, [resources, search]);

  if (!client || typeof client.getExternalResources !== "function") return null;

  const unsupported = query.error instanceof SurgeError && query.error.kind === "unsupported";
  if (unsupported) return null;

  const remoteCount = resources.filter((item) => !item.local).length;
  const errorCount = resources.filter((item) => Boolean(item.error)).length;

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <FolderKanban className="h-4 w-4 text-text-secondary" />
            <CardTitle>外部资源</CardTitle>
            <Badge variant="muted">{resources.length} 项</Badge>
            {errorCount > 0 && <Badge variant="danger">{errorCount} 异常</Badge>}
          </div>
          <p className="mt-1 text-xs text-text-tertiary">
            当前配置与已启用模块引用的规则集、域名集、脚本和外部策略组（/v1/external_resources）。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={query.isFetching || updateMutation.isPending}
            onClick={() => void query.refetch()}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
            刷新状态
          </Button>
          {remoteCount > 0 && (
            <Button
              size="sm"
              disabled={updateMutation.isPending}
              onClick={() => updateMutation.mutate("all")}
            >
              {updatingKey === "all" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              更新全部远程
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {query.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : query.isError ? (
          <ErrorStateView error={query.error} api="/v1/external_resources" compact onRetry={() => void query.refetch()} />
        ) : resources.length === 0 ? (
          <DataEmpty title="暂无外部资源" description="当前配置与启用模块未引用外部规则集或订阅资源。" compact />
        ) : (
          <>
            <Input
              aria-label="筛选外部资源"
              placeholder="搜索资源路径、类型、来源模块或错误…"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
            {filtered.length === 0 ? (
              <p className="py-4 text-center text-sm text-text-tertiary">没有匹配的外部资源。</p>
            ) : (
              <div className="max-h-[420px] divide-y divide-border/50 overflow-y-auto">
                {filtered.map((item) => {
                  const busy = item.updating || updatingKey === item.key || updatingKey === "all";
                  return (
                    <div key={item.key} className="flex items-start justify-between gap-3 py-3 first:pt-1 last:pb-1">
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="break-all font-mono text-xs text-text-primary">{item.path}</p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-text-tertiary">
                          <Badge variant="muted">{TYPE_LABEL[item.type] ?? item.type}</Badge>
                          <Badge variant={item.local ? "muted" : "info"}>{item.local ? "本地" : "远程"}</Badge>
                          {item.error ? (
                            <Badge variant="danger">失败</Badge>
                          ) : item.ready ? (
                            <Badge variant="success">
                              <CheckCircle2 className="mr-1 h-3 w-3" />
                              就绪
                            </Badge>
                          ) : (
                            <Badge variant="warning">未就绪</Badge>
                          )}
                          {item.fromModule && <span>模块：{item.fromModule}</span>}
                          {!item.local && item.updatedAt !== undefined && (
                            <span>
                              {item.updatedAt > 0
                                ? `更新于 ${new Date(item.updatedAt * 1000).toLocaleString()}`
                                : "尚未下载"}
                            </span>
                          )}
                        </div>
                        {item.error && (
                          <p className="flex items-start gap-1 text-xs text-danger">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span className="break-words">{item.error}</span>
                          </p>
                        )}
                      </div>
                      {!item.local && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="shrink-0"
                          disabled={updateMutation.isPending}
                          onClick={() => updateMutation.mutate(item.key)}
                        >
                          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                          更新
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
