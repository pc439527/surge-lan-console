import { type GatewayDevice } from "@/api/mac";
import { Badge } from "@/components/ui/Badge";
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/Drawer";
import { DataEmpty } from "@/components/data-state";
import { formatBytes, formatEventTimestamp } from "@/lib/format";
import { normalizeEpoch } from "@/api/normalize";
import { DeviceByteStatChart } from "./DeviceByteStatChart";

/** Ten-tier byte buckets of /v1/devices, in display order (5分钟 → 总计). */
const BYTE_BUCKETS = [
  "m5",
  "m15",
  "m60",
  "h6",
  "h12",
  "h24",
  "today",
  "thisMonth",
  "lastMonth",
  "total",
] as const;

const BUCKET_LABELS: Record<(typeof BYTE_BUCKETS)[number], string> = {
  m5: "5分钟",
  m15: "15分钟",
  m60: "1小时",
  h6: "6小时",
  h12: "12小时",
  h24: "24小时",
  today: "今日",
  thisMonth: "本月",
  lastMonth: "上月",
  total: "总计",
};

/** Per-bucket cell: humanized bytes or "—" when the device omits that stat side. */
function bucketValue(stat: GatewayDevice["inBytesStat"], key: (typeof BYTE_BUCKETS)[number]): string {
  const value = stat?.[key];
  return value === undefined ? "—" : formatBytes(value);
}

function SectionTitle({ children }: { children: string }) {
  return <h3 className="text-sm font-semibold text-text-primary">{children}</h3>;
}

function StatusRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2 text-sm">
      <dt className="shrink-0 text-text-secondary">{label}</dt>
      <dd className="min-w-0 break-all text-right font-medium text-text-primary">{children}</dd>
    </div>
  );
}

/** 在线/离线 badge for hasTCPConnection / hasProxyConnection; "—" when absent. */
function ConnectionBadge({ online }: { online: boolean | undefined }) {
  if (online === undefined) return <span className="text-text-tertiary">—</span>;
  return online ? <Badge variant="success">在线</Badge> : <Badge variant="muted">离线</Badge>;
}

/**
 * Per-device detail drawer (B2). Reads the already-fetched GatewayDevice
 * object — no extra polling. Shows the ten-tier in/out byte buckets, the top
 * host by single-connection traffic and the connection status rows.
 */
export function DeviceTrafficDrawer({ device, onClose }: { device: GatewayDevice; onClose: () => void }) {
  const hasByteStats = device.inBytesStat !== undefined || device.outBytesStat !== undefined;
  const labels = BYTE_BUCKETS.map((key) => BUCKET_LABELS[key]);
  const inbound = BYTE_BUCKETS.map((key) => device.inBytesStat?.[key] ?? null);
  const outbound = BYTE_BUCKETS.map((key) => device.outBytesStat?.[key] ?? null);
  const dhcpSeenMs = normalizeEpoch(device.dhcpLastSeenTimestamp);

  return (
    <Drawer open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle className="break-all">{device.name || "未命名设备"}</DrawerTitle>
          <DrawerDescription className="break-all font-mono">
            {device.physicalAddress || "MAC 未知"} · {device.displayIPAddress || "地址未知"}
          </DrawerDescription>
        </DrawerHeader>
        <DrawerBody className="space-y-6">
          <section className="space-y-3">
            <SectionTitle>流量分段</SectionTitle>
            {hasByteStats ? (
              <DeviceByteStatChart labels={labels} inbound={inbound} outbound={outbound} />
            ) : (
              <DataEmpty
                compact
                title="暂无流量分段数据"
                description="该设备未上报 in/out 字节统计，可能是旧版本 Surge 或长时间未活跃。"
              />
            )}
            <div className="overflow-hidden rounded-md border border-border">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border bg-elevated/50 text-text-tertiary">
                    <th className="px-3 py-2 text-left font-medium">时间范围</th>
                    <th className="px-3 py-2 text-right font-medium">入站</th>
                    <th className="px-3 py-2 text-right font-medium">出站</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {BYTE_BUCKETS.map((key) => (
                    <tr key={key}>
                      <td className="px-3 py-1.5 text-text-secondary">{BUCKET_LABELS[key]}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-text-primary">
                        {bucketValue(device.inBytesStat, key)}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-text-primary">
                        {bucketValue(device.outBytesStat, key)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="space-y-2">
            <SectionTitle>连接状态</SectionTitle>
            <dl className="divide-y divide-border/60 rounded-md border border-border px-3">
              <StatusRow label="总连接数">
                {device.totalConnections === undefined ? "—" : device.totalConnections}
              </StatusRow>
              <StatusRow label="TCP 连接">
                <ConnectionBadge online={device.hasTCPConnection} />
              </StatusRow>
              <StatusRow label="代理连接">
                <ConnectionBadge online={device.hasProxyConnection} />
              </StatusRow>
              <StatusRow label="最近 DHCP 活跃">
                {dhcpSeenMs === undefined ? "—" : formatEventTimestamp(dhcpSeenMs)}
              </StatusRow>
            </dl>
          </section>

          <section className="space-y-2">
            <SectionTitle>单连接流量最高主机</SectionTitle>
            <p className="break-all rounded-md border border-border px-3 py-2 font-mono text-sm text-text-primary">
              {device.topHostBySingleConnectionTraffic || "—"}
            </p>
          </section>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
