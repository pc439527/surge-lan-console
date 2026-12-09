import { useMemo, useState } from "react";
import {
  type ColumnDef,
  type SortingState,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatBytes, formatDuration } from "@/lib/format";
import type { ConnectorTraffic } from "@/api/types";
import { aggregateConnectorStats } from "./connector-stats";

/**
 * One table row: a network interface or policy connector entry.
 * Kept separate from ConnectorTraffic so sort accessors stay explicit.
 */
export type TrafficStatsRow = ConnectorTraffic & { name: string };

/** Name column keeps extra room for connector names (DIRECT / 香港节点 / ...). */
const NAME_MIN_WIDTH = { interface: 160, connector: 240 } as const;

/** 0.012 → "1.2%"; undefined (no sent packets) → "—". */
function formatRetransmit(ratio: number | undefined): string {
  return ratio === undefined ? "—" : `${(ratio * 100).toFixed(1)}%`;
}

function SortableHeader({
  label,
  column,
  align = "right",
  title,
}: {
  label: string;
  /** Minimal column surface needed for toggleSorting/getIsSorted. */
  column: { toggleSorting: (desc?: boolean) => void; getIsSorted: () => false | "asc" | "desc" };
  align?: "left" | "right";
  title?: string;
}) {
  const sorted = column.getIsSorted();
  return (
    <button
      type="button"
      title={title}
      className={cn(
        "touch-target inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-text-tertiary transition-colors duration-hover hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50",
        align === "right" ? "ml-auto" : "mr-auto",
      )}
      onClick={() => column.toggleSorting()}
    >
      {label}
      {sorted === "asc" ? (
        <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
      ) : sorted === "desc" ? (
        <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
      ) : (
        <ArrowUpDown className="h-3.5 w-3.5 opacity-40" aria-hidden="true" />
      )}
    </button>
  );
}

/**
 * Shared, sortable stats table used for both network interfaces and policy
 * connectors. Desktop keeps the dense sortable table. Mobile follows the
 * project HIG rule and reflows each row into a scan-friendly card instead of
 * requiring horizontal scrolling.
 */
export function TrafficStatsTable({
  rows,
  emptyMessage,
  kind,
}: {
  rows: TrafficStatsRow[];
  emptyMessage: string;
  kind: "interface" | "connector";
}) {
  const [sorting, setSorting] = useState<SortingState>([{ id: "total", desc: true }]);

  const columns = useMemo<ColumnDef<TrafficStatsRow>[]>(
    () => [
      {
        accessorKey: "name",
        header: ({ column }) => <SortableHeader label="名称" column={column} align="left" />,
        cell: ({ row }) => (
          <span
            title={row.original.name}
            className="block max-w-[60vw] truncate text-[13px] font-medium text-text-primary"
          >
            {row.original.name}
          </span>
        ),
      },
      {
        accessorKey: "out",
        header: ({ column }) => <SortableHeader label="上传" column={column} />,
        cell: ({ getValue }) => (
          <span className="tabular-nums text-[13px] text-text-primary">{formatBytes(getValue<number>() ?? 0)}</span>
        ),
      },
      {
        accessorKey: "in",
        header: ({ column }) => <SortableHeader label="下载" column={column} />,
        cell: ({ getValue }) => (
          <span className="tabular-nums text-[13px] text-text-primary">{formatBytes(getValue<number>() ?? 0)}</span>
        ),
      },
      {
        id: "total",
        accessorFn: (row) => (row.in ?? 0) + (row.out ?? 0),
        header: ({ column }) => <SortableHeader label="总计" column={column} />,
        cell: ({ row }) => {
          const total = (row.original.out ?? 0) + (row.original.in ?? 0);
          const testBytes = kind === "connector" ? (row.original.testBytes ?? 0) : 0;
          return (
            <div className="space-y-0.5">
              <span className="block tabular-nums text-[13px] font-medium text-text-primary">
                {formatBytes(total)}
              </span>
              {testBytes > 0 && (
                <span
                  className="block tabular-nums text-[11px] text-text-tertiary"
                  title="代理测速产生的流量（testBytes）"
                >
                  含测速 {formatBytes(testBytes)}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: "currentSpeed",
        accessorFn: (row) => (row.inCurrentSpeed ?? 0) + (row.outCurrentSpeed ?? 0),
        header: ({ column }) => <SortableHeader label="当前速度" column={column} />,
        cell: ({ row }) => (
          <SpeedPair up={row.original.outCurrentSpeed ?? 0} down={row.original.inCurrentSpeed ?? 0} />
        ),
      },
      {
        id: "maxSpeed",
        accessorFn: (row) => (row.inMaxSpeed ?? 0) + (row.outMaxSpeed ?? 0),
        header: ({ column }) => <SortableHeader label="最高速度" column={column} />,
        cell: ({ row }) => (
          <SpeedPair up={row.original.outMaxSpeed ?? 0} down={row.original.inMaxSpeed ?? 0} />
        ),
      },
      // B1 per-policy connection quality: only connectors carry RTT/retransmit
      // statistics (per-remote entries, merged by aggregateConnectorStats).
      // Interfaces never render these columns, so no permanently-empty grid.
      ...(kind === "connector"
        ? ([
            {
              id: "srtt",
              accessorFn: (row) => aggregateConnectorStats(row.statistics).srtt ?? -1,
              header: ({ column }) => (
                <SortableHeader
                  label="平均 RTT"
                  column={column}
                  title="平滑平均往返时延 srtt（毫秒）；连接器有多个远端统计时取平均值"
                />
              ),
              cell: ({ row }) => (
                <span className="tabular-nums text-[13px] text-text-primary">
                  {formatDuration(aggregateConnectorStats(row.original.statistics).srtt)}
                </span>
              ),
            },
            {
              id: "rttvar",
              accessorFn: (row) => aggregateConnectorStats(row.statistics).rttvar ?? -1,
              header: ({ column }) => (
                <SortableHeader
                  label="RTT 抖动"
                  column={column}
                  title="往返时延抖动 rttvar（毫秒）；多个远端统计时取平均值"
                />
              ),
              cell: ({ row }) => (
                <span className="tabular-nums text-[13px] text-text-primary">
                  {formatDuration(aggregateConnectorStats(row.original.statistics).rttvar)}
                </span>
              ),
            },
            {
              id: "retransmit",
              accessorFn: (row) => aggregateConnectorStats(row.statistics).retransmitRatio ?? -1,
              header: ({ column }) => (
                <SortableHeader
                  label="重传率"
                  column={column}
                  title="重传率 = Σ重传包 ÷ Σ发送包；多个远端统计按发送包数加权合并，未发送数据包时显示 —"
                />
              ),
              cell: ({ row }) => (
                <span className="tabular-nums text-[13px] text-text-primary">
                  {formatRetransmit(aggregateConnectorStats(row.original.statistics).retransmitRatio)}
                </span>
              ),
            },
          ] satisfies ColumnDef<TrafficStatsRow>[])
        : []),
    ],
    [kind],
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  if (rows.length === 0) {
    return (
      <div className="rounded-sm border border-border bg-surface px-4 py-8 text-center text-sm text-text-tertiary">
        {emptyMessage}
      </div>
    );
  }

  const sortedRows = table.getRowModel().rows;

  return (
    <>
      <div className="space-y-2 md:hidden">
        {sortedRows.map((row) => (
          <TrafficStatsCard key={row.id} row={row.original} showQuality={kind === "connector"} />
        ))}
      </div>

      <div className="hidden overflow-x-auto rounded-sm border border-border bg-surface md:block">
        {/* Literal Tailwind widths (JIT scanning): connector carries three extra quality columns. */}
        <table
          className={cn(
            "w-full border-collapse text-[13px]",
            kind === "connector" ? "min-w-[920px]" : "min-w-[760px]",
          )}
        >
          <thead>
            {table.getHeaderGroups().map((headerGroup) => (
              <tr key={headerGroup.id} className="border-b border-border">
                {headerGroup.headers.map((header) => {
                  const sorted = header.column.getIsSorted();
                  return (
                    <th
                      key={header.id}
                      className="px-3 py-2.5 text-left align-middle"
                      style={header.column.id === "name" ? { minWidth: NAME_MIN_WIDTH[kind] } : undefined}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : "none"}
                    >
                      {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {sortedRows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-border/50 transition-colors duration-hover last:border-b-0 hover:bg-elevated/50"
              >
                {row.getVisibleCells().map((cell) => (
                  <td
                    key={cell.id}
                    className={cn("px-3 py-2.5 align-middle", cell.column.id === "name" ? "text-left" : "text-right")}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function TrafficStatsCard({ row, showQuality }: { row: TrafficStatsRow; showQuality: boolean }) {
  const total = (row.out ?? 0) + (row.in ?? 0);
  // Connectors only: two key quality figures keep the card compact on phones.
  const quality = showQuality ? aggregateConnectorStats(row.statistics) : undefined;

  return (
    <article className="rounded-md border border-border bg-surface p-4">
      <div className="flex min-w-0 items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-text-primary" title={row.name}>
            {row.name}
          </p>
          <p className="mt-0.5 text-xs text-text-tertiary">累计流量</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="tabular-nums text-sm font-semibold text-text-primary">{formatBytes(total)}</p>
          {showQuality && (row.testBytes ?? 0) > 0 && (
            <p className="mt-0.5 tabular-nums text-[11px] text-text-tertiary">
              含测速 {formatBytes(row.testBytes ?? 0)}
            </p>
          )}
        </div>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
        <TrafficStat label="上传" value={formatBytes(row.out ?? 0)} />
        <TrafficStat label="下载" value={formatBytes(row.in ?? 0)} />
        <div>
          <dt className="text-text-tertiary">当前速度</dt>
          <dd className="mt-1">
            <SpeedPair up={row.outCurrentSpeed ?? 0} down={row.inCurrentSpeed ?? 0} />
          </dd>
        </div>
        <div>
          <dt className="text-text-tertiary">最高速度</dt>
          <dd className="mt-1">
            <SpeedPair up={row.outMaxSpeed ?? 0} down={row.inMaxSpeed ?? 0} />
          </dd>
        </div>
        {quality && (
          <>
            <TrafficStat label="平均 RTT" value={formatDuration(quality.srtt)} />
            <TrafficStat label="重传率" value={formatRetransmit(quality.retransmitRatio)} />
          </>
        )}
      </dl>
    </article>
  );
}

function TrafficStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-text-tertiary">{label}</dt>
      <dd className="mt-1 tabular-nums text-[13px] font-medium text-text-primary">{value}</dd>
    </div>
  );
}

/** Upload/download speed pair: arrow + value per second. */
function SpeedPair({ up, down }: { up: number; down: number }) {
  return (
    <div className="space-y-0.5">
      <div className="tabular-nums text-[13px] text-chart-upload">
        ↑ {formatBytes(up)}/s
      </div>
      <div className="tabular-nums text-[13px] text-chart-download">
        ↓ {formatBytes(down)}/s
      </div>
    </div>
  );
}
