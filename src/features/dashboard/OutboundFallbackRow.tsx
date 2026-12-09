import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ENDPOINTS } from "@/api/endpoints";
import { useSurgeClientState } from "@/app/surge-client-context";
import { surgeKeys } from "@/lib/surge-keys";
import { useCapabilitiesQuery } from "@/features/shared/capability";

/**
 * Global outbound default policy (GET / POST /v1/outbound/global).
 * Gated on the capability probe confirming the endpoint (no avoidable 404s)
 * and renders nothing when unsupported or unreadable.
 */
export function OutboundFallbackRow() {
  const { client, missingKey, connectionId } = useSurgeClientState();
  const queryClient = useQueryClient();
  const capability = useCapabilitiesQuery();
  // "unknown" (probe pending / endpoint not probed) never triggers a fetch.
  const probeStatus = capability.data?.probes[ENDPOINTS.outboundGlobal]?.status ?? "unknown";
  const policyQuery = useQuery({
    queryKey: surgeKeys.outboundGlobal(connectionId),
    queryFn: ({ signal }) => client!.getGlobalOutboundPolicy(signal),
    enabled: !!client && !missingKey && probeStatus === "supported",
    staleTime: 60_000,
    refetchInterval: false,
    retry: false,
  });

  const policiesQuery = useQuery({
    queryKey: [...surgeKeys.root(connectionId), "outbound-global-options"] as const,
    queryFn: ({ signal }) => client!.getPolicies(signal),
    enabled:
      !!client &&
      !missingKey &&
      probeStatus === "supported" &&
      typeof client.getPolicies === "function" &&
      typeof client.setGlobalOutboundPolicy === "function",
    staleTime: 60_000,
    refetchInterval: false,
    retry: false,
  });

  const setPolicy = useMutation({
    mutationFn: (nextPolicy: string) => client!.setGlobalOutboundPolicy(nextPolicy),
    onSuccess: (_data, nextPolicy) => {
      queryClient.setQueryData(surgeKeys.outboundGlobal(connectionId), nextPolicy);
      toast.success(`全局默认策略已切换至 ${nextPolicy}`);
    },
    onError: () => toast.error("修改全局默认策略失败"),
  });

  const policy = policyQuery.data?.trim();
  const options = useMemo(() => {
    if (!policy) return [];
    const raw = policiesQuery.data;
    if (!raw) return [];
    const set = new Set<string>([
      policy,
      "DIRECT",
      ...(raw["policy-groups"] ?? []),
      ...(raw.proxies ?? []),
    ]);
    return [...set];
  }, [policy, policiesQuery.data]);

  if (!policy) return null;
  const editable = options.length > 1 && typeof client?.setGlobalOutboundPolicy === "function";

  return (
    <div className="flex items-center justify-between gap-3">
      <span
        className="text-[13px] text-text-secondary"
        title="全局出站模式（Global Proxy）使用的默认策略（/v1/outbound/global）"
      >
        Final 回退
      </span>
      {editable ? (
        <select
          aria-label="全局出站默认策略"
          value={policy}
          disabled={setPolicy.isPending}
          onChange={(event) => setPolicy.mutate(event.target.value)}
          className="h-7 max-w-[180px] rounded-[8px] border border-border bg-surface px-2 font-mono text-xs text-text-primary outline-none transition-colors duration-hover hover:border-accent/40 focus-visible:ring-2 focus-visible:ring-accent/50"
        >
          {options.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      ) : (
        <span className="font-mono text-xs text-text-secondary">{policy}</span>
      )}
    </div>
  );
}
