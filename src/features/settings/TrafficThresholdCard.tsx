import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Skeleton } from "@/components/ui/Skeleton";
import { ErrorStateView } from "@/components/data-state";
import { CoreApiError, coreApi } from "@/lib/core-api";
import { useConnectionStore } from "@/stores/connection-store";

const TRAFFIC_THRESHOLDS_KEY = ["core", "traffic-thresholds"] as const;
const BYTES_PER_GB = 1024 ** 3;

/** Raw byte figure → editable GB string (≤2 decimals, no trailing zeros). */
function formatGb(bytesPerDay: number): string {
  return String(Number((bytesPerDay / BYTES_PER_GB).toFixed(2)));
}

/**
 * Wave-3: per-connection daily traffic alert thresholds
 * (GET/PUT /api/traffic-thresholds). Empty input clears the threshold
 * (bytesPerDay=null) — clearing is not destructive, so no confirm dialog.
 * Usage figures are deliberately not shown here (would need extra polling).
 */
export function TrafficThresholdCard() {
  const connections = useConnectionStore((state) => state.connections);
  const queryClient = useQueryClient();
  const thresholds = useQuery({ queryKey: TRAFFIC_THRESHOLDS_KEY, queryFn: coreApi.listTrafficThresholds, staleTime: 30_000 });

  const onChanged = async () => {
    await queryClient.invalidateQueries({ queryKey: TRAFFIC_THRESHOLDS_KEY });
  };

  const byConnection = useMemo(
    () => new Map((thresholds.data?.thresholds ?? []).map((threshold) => [threshold.connectionId, threshold.bytesPerDay])),
    [thresholds.data],
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>流量阈值告警</CardTitle>
        <p className="text-xs text-text-tertiary">每个连接的每日累计流量上限（GB/天，支持小数）；Core 按日聚合判断并在超限后发布 traffic-threshold 事件。留空表示关闭该连接的阈值告警。</p>
      </CardHeader>
      <CardContent className="space-y-2">
        {thresholds.isLoading ? (
          <div className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>
        ) : thresholds.isError ? (
          <ErrorStateView error={thresholds.error} api="/api/traffic-thresholds" compact onRetry={() => thresholds.refetch()} />
        ) : connections.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-secondary">暂无连接，请先在「连接」页添加。</p>
        ) : (
          connections.map((connection) => (
            <ThresholdRow
              key={connection.id}
              connectionId={connection.id}
              name={connection.name}
              bytesPerDay={byConnection.get(connection.id) ?? null}
              onChanged={onChanged}
            />
          ))
        )}
      </CardContent>
    </Card>
  );
}

function ThresholdRow({
  connectionId,
  name,
  bytesPerDay,
  onChanged,
}: {
  connectionId: string;
  name: string;
  bytesPerDay: number | null;
  onChanged: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => (bytesPerDay === null ? "" : formatGb(bytesPerDay)));
  // Keep the editor in sync with refetched server state (e.g. after save).
  useEffect(() => {
    setDraft(bytesPerDay === null ? "" : formatGb(bytesPerDay));
  }, [bytesPerDay]);

  const trimmed = draft.trim();
  const parsedGb = trimmed === "" ? null : Number(trimmed);
  const invalid = parsedGb !== null && (!Number.isFinite(parsedGb) || parsedGb <= 0);
  const save = useMutation({
    mutationFn: (bytes: number | null) => coreApi.updateTrafficThreshold(connectionId, bytes),
    onSuccess: async () => {
      toast.success(parsedGb === null ? "已关闭该连接的流量阈值告警" : "流量阈值告警已保存");
      await onChanged();
    },
    onError: (error) => toast.error(error instanceof CoreApiError ? error.message : "保存流量阈值失败"),
  });

  return (
    <div className="rounded-[12px] border border-border/50 px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate text-[13px] font-medium text-text-primary" title={name}>{name}</span>
          {bytesPerDay === null ? <Badge variant="muted">关闭</Badge> : <Badge variant="success">已启用</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <Input
            className="h-8 w-28"
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="如 2.5"
            aria-label={`${name} 每日流量阈值（GB）`}
          />
          <span className="text-xs text-text-tertiary">GB/天</span>
          <Button
            size="sm"
            variant="secondary"
            disabled={invalid || save.isPending}
            onClick={() => save.mutate(parsedGb === null ? null : Math.round(parsedGb * BYTES_PER_GB))}
            aria-label={`保存 ${name} 流量阈值`}
          >
            {save.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}保存
          </Button>
        </div>
      </div>
      {invalid && <p className="mt-1.5 text-[11px] text-warning">阈值需为正数（GB/天），留空表示关闭。</p>}
    </div>
  );
}
