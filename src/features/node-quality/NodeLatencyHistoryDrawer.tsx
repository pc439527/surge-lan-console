import { useQuery } from "@tanstack/react-query";
import { Activity } from "lucide-react";
import { Drawer, DrawerBody, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/Drawer";
import { DataEmpty, ErrorStateView } from "@/components/data-state";
import { Skeleton } from "@/components/ui/Skeleton";
import { coreApi, type NodeQualityHistoryPoint } from "@/lib/core-api";

const NODE_HISTORY_LIMIT = 200;

/**
 * Per-node latency trend drawer (GET /api/node-quality/history). The query is
 * manual/low-frequency: enabled only while the drawer is open, no polling.
 */
export function NodeLatencyHistoryDrawer({
  connectionId,
  node,
  open,
  onOpenChange,
}: {
  connectionId: string | null;
  node: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const history = useQuery({
    queryKey: ["core", "analytics", "node-quality-history", connectionId, node, NODE_HISTORY_LIMIT],
    queryFn: ({ signal }) => coreApi.getNodeQualityHistory({ connectionId: connectionId!, node: node!, limit: NODE_HISTORY_LIMIT }, { signal }),
    enabled: open && !!connectionId && !!node,
    staleTime: 60_000,
    refetchInterval: false,
  });

  const points = history.data?.points ?? [];
  const measured = points.filter((point) => point.latencyMs !== null);
  const unreachable = points.length - measured.length;
  const latest = measured.at(-1)?.latencyMs ?? null;

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle className="break-all">延迟历史 · {node}</DrawerTitle>
          <DrawerDescription>来自 Core Node Quality Collector 的历史延迟采样（GET /api/node-quality/history）。</DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          {history.isPending ? (
            <div className="space-y-3">
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : history.isError ? (
            <ErrorStateView error={history.error} api="/api/node-quality/history" compact onRetry={() => history.refetch()} />
          ) : points.length === 0 ? (
            <DataEmpty title="暂无延迟采样" description="Node Quality Collector 采样该节点后，这里会显示延迟趋势。" compact />
          ) : (
            <>
              <LatencyTrend points={points} />
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-text-tertiary">
                <span>{points.length} 个样本</span>
                {unreachable > 0 && <span>{unreachable} 次不可达（图中断开）</span>}
                <span>
                  {new Date(points[0]!.sampledAt).toLocaleString()} → {new Date(points.at(-1)!.sampledAt).toLocaleString()}
                </span>
              </div>
              <p className="mt-3 flex items-center gap-2 rounded-[12px] border border-border/50 bg-surface-tertiary/30 px-3 py-2.5 text-xs leading-5 text-text-secondary">
                <Activity className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                {latest === null ? "窗口内没有可达样本。" : `最近可达延迟 ${Math.round(latest)}ms。`}
              </p>
            </>
          )}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

/**
 * SVG sparkline following the HealthPage MetricTrend pattern, but split into
 * polyline segments: null latency (unreachable) samples break the line instead
 * of being drawn as zero.
 */
function LatencyTrend({ points }: { points: NodeQualityHistoryPoint[] }) {
  const width = 1000;
  const height = 140;
  const max = Math.max(1, ...points.flatMap((point) => (point.latencyMs === null ? [] : [point.latencyMs])));

  const segments: string[] = [];
  let current: string[] = [];
  points.forEach((point, index) => {
    if (point.latencyMs === null) {
      if (current.length > 1) segments.push(current.join(" "));
      current = [];
      return;
    }
    const x = points.length <= 1 ? width / 2 : (index / (points.length - 1)) * width;
    const y = height - (point.latencyMs / max) * (height - 12) - 6;
    current.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  });
  if (current.length > 1) segments.push(current.join(" "));

  return (
    <div className="rounded-[14px] border border-border/55 bg-surface-tertiary/20 px-3 pb-3 pt-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-text-secondary">延迟趋势</p>
        <p className="font-mono text-[11px] tabular-nums text-text-tertiary">峰值 {Math.round(max)}ms</p>
      </div>
      {segments.length === 0 ? (
        <p className="flex h-28 items-center justify-center text-xs text-text-tertiary">窗口内均不可达，暂不绘制趋势。</p>
      ) : (
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="h-32 w-full" role="img" aria-label={`延迟趋势，共 ${points.length} 个样本`}>
          {segments.map((coords, index) => (
            <polyline key={index} points={coords} fill="none" className="stroke-accent" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      )}
    </div>
  );
}
