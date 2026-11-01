import { useQuery } from "@tanstack/react-query";
import { ENDPOINTS } from "@/api/endpoints";
import { useSurgeClientState } from "@/app/surge-client-context";
import { surgeKeys } from "@/lib/surge-keys";
import { useCapabilitiesQuery } from "@/features/shared/capability";

/**
 * "Final 回退" — read-only display of GET /v1/outbound/global, the fallback
 * policy Surge applies when no rule matched. Supplementary info: the fetch is
 * gated on the capability probe confirming the endpoint (no avoidable 404s)
 * and any failure renders nothing — never an error banner.
 */
export function OutboundFallbackRow() {
  const { client, missingKey, connectionId } = useSurgeClientState();
  const capability = useCapabilitiesQuery();
  // "unknown" (probe pending / endpoint not probed) never triggers a fetch.
  const probeStatus = capability.data?.probes[ENDPOINTS.outboundGlobal]?.status ?? "unknown";
  const policyQuery = useQuery({
    queryKey: [...surgeKeys.root(connectionId), "outbound-global"] as const,
    queryFn: ({ signal }) => client!.getGlobalOutboundPolicy(signal),
    enabled: !!client && !missingKey && probeStatus === "supported",
    staleTime: 60_000,
    refetchInterval: false,
    retry: false,
  });

  const policy = policyQuery.data?.trim();
  if (!policy) return null;
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[13px] text-text-secondary">Final 回退</span>
      <span className="font-mono text-xs text-text-secondary">{policy}</span>
    </div>
  );
}
