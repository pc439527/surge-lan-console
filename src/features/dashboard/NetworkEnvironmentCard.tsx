import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { useSurgeClientState } from "@/app/surge-client-context";
import { surgeKeys } from "@/lib/surge-keys";
import { parseNetworkEnvironment, type NetworkEnvironment } from "./network-environment";

/**
 * MCP calls run a full JSON-RPC handshake server-side (inspect + call) — far
 * heavier than ordinary endpoints, so this card refreshes on a low-frequency
 * 5-minute cadence plus an explicit manual refresh, and NEVER polls faster.
 *
 * The card is supplementary: demo mode, missing connection, tool missing /
 * unsupported / unauthorized and unparseable payloads all render nothing —
 * no error banner, no stuck skeleton.
 */
const REFRESH_MS = 5 * 60_000;

export function NetworkEnvironmentCard() {
  const { client, connectionId, missingKey, demoMode } = useSurgeClientState();
  // Demo mode has no Core MCP surface; calling it there would only throw.
  const enabled = !!client && !!connectionId && !missingKey && !demoMode;
  const query = useQuery({
    queryKey: [...surgeKeys.root(connectionId), "mcp-network-summary"] as const,
    queryFn: () => client!.callMcp("get_network_summary", {}),
    enabled,
    staleTime: REFRESH_MS,
    refetchInterval: REFRESH_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });

  if (!enabled) return null;

  if (query.isPending) {
    return (
      <Card className="overflow-hidden">
        <CardHeader>
          <CardTitle>网络环境</CardTitle>
          <p className="mt-1 text-xs text-text-tertiary">Surge MCP · 每 5 分钟刷新</p>
        </CardHeader>
        <CardContent className="space-y-2">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </CardContent>
      </Card>
    );
  }

  const environment = query.data ? parseNetworkEnvironment(query.data.result) : null;
  // Error handling: a first load that fails or never parses hides the card
  // (supplementary info). A background refresh that fails keeps the last good
  // snapshot instead of flickering the card away between 5-minute ticks.
  if (!environment) return null;

  return (
    <Card className="overflow-hidden">
      <CardHeader className="flex-row items-start justify-between gap-4">
        <div>
          <CardTitle>网络环境</CardTitle>
          <p className="mt-1 text-xs text-text-tertiary">Surge MCP 配置快照 · 每 5 分钟刷新 · “不适用”表示本次未提供该指标</p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void query.refetch()}
          disabled={query.isFetching}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
          刷新
        </Button>
      </CardHeader>
      <CardContent>
        <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {environmentFields(environment).map((field) => (
            <div key={field.label} className="flex min-w-0 items-center justify-between gap-3 rounded-[14px] bg-surface-tertiary/65 px-3.5 py-3">
              <span className="shrink-0 text-xs text-text-tertiary">{field.label}</span>
              <span className="min-w-0 truncate font-mono text-xs text-text-primary" title={field.value}>
                {field.value}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

/** Missing facts show as "—": N/A ≠ 故障, and the six-tile layout stays stable. */
function environmentFields(environment: NetworkEnvironment): { label: string; value: string }[] {
  const encryptedDns = environment.encryptedDns
    ?? (environment.encryptedDnsEnabled === true ? "已启用" : environment.encryptedDnsEnabled === false ? "未启用" : null);
  return [
    { label: "SSID", value: environment.ssid },
    { label: "NAT 类型", value: environment.natType },
    { label: "外部 IPv4", value: environment.externalIp },
    { label: "下行带宽", value: environment.downloadBandwidth },
    { label: "上行带宽", value: environment.uploadBandwidth },
    { label: "加密 DNS", value: encryptedDns },
  ].map((field) => ({ label: field.label, value: field.value ?? "—" }));
}
