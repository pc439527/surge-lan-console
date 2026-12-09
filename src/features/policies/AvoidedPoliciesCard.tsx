import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, RefreshCw, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { useSurgeClientState } from "@/app/surge-client-context";
import { SurgeError } from "@/api/errors";
import { surgeKeys } from "@/lib/surge-keys";

/**
 * Temporary policy avoidance (GET / POST /v1/policies/avoided, Mac 6.11+ / iOS 6.0+).
 * Automatic groups (url-test / fallback / load-balance / smart) skip avoided
 * policies as long as another member is usable.
 */
export function AvoidedPoliciesCard() {
  const { client, connectionId } = useSurgeClientState();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: surgeKeys.policyAvoided(connectionId),
    queryFn: ({ signal }) => client!.getAvoidedPolicies(signal),
    enabled: !!client && typeof client.getAvoidedPolicies === "function",
    staleTime: 30_000,
    retry: false,
  });

  const removeOne = useMutation({
    mutationFn: (policyName: string) => client!.setPolicyAvoided(policyName, false),
    onSuccess: (res, policyName) => {
      queryClient.setQueryData(surgeKeys.policyAvoided(connectionId), res.policies);
      toast.success(`已恢复自动选路：${policyName}`);
    },
    onError: () => toast.error("取消策略避让失败"),
  });

  const clearAll = useMutation({
    mutationFn: () => client!.clearAvoidedPolicies(),
    onSuccess: (res) => {
      queryClient.setQueryData(surgeKeys.policyAvoided(connectionId), res.policies);
      toast.success("已清空全部临时避让策略");
    },
    onError: () => toast.error("清空避让策略失败"),
  });

  if (!client || typeof client.getAvoidedPolicies !== "function") return null;

  const unsupported = query.error instanceof SurgeError && query.error.kind === "unsupported";
  if (unsupported) return null;

  const policies = query.data ?? [];

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Ban className="h-4 w-4 text-text-secondary" />
            <CardTitle>临时避让策略</CardTitle>
            {policies.length > 0 && <Badge variant="warning">{policies.length}</Badge>}
          </div>
          <div className="flex items-center gap-2">
            {policies.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                disabled={clearAll.isPending || removeOne.isPending}
                onClick={() => clearAll.mutate()}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                全部恢复
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={query.isFetching}
              onClick={() => void query.refetch()}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
              刷新
            </Button>
          </div>
        </div>
        <p className="text-xs leading-5 text-text-tertiary">
          自动策略组（url-test / fallback / load-balance / smart）将优先跳过以下节点；仅当无其他可用节点时才兜底使用。可在策略组详情中将异常节点加入避让。
        </p>
      </CardHeader>
      <CardContent>
        {query.isPending ? (
          <p role="status" className="text-sm text-text-secondary">正在读取避让列表…</p>
        ) : query.isError ? (
          <p role="alert" className="text-sm text-text-secondary">
            {query.error instanceof SurgeError ? query.error.message : "读取临时避让策略失败。"}
          </p>
        ) : policies.length === 0 ? (
          <p className="text-sm text-text-secondary">当前没有临时避让的策略节点。</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {policies.map((name) => (
              <div
                key={name}
                className="flex items-center gap-2 rounded-[10px] border border-warning/35 bg-warning/8 px-3 py-1.5 text-xs"
              >
                <span className="font-medium text-text-primary">{name}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-1.5 text-[11px]"
                  disabled={removeOne.isPending || clearAll.isPending}
                  onClick={() => removeOne.mutate(name)}
                >
                  恢复
                </Button>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
