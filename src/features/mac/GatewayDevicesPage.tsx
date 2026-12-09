import { useEffect, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { MonitorSmartphone } from "lucide-react";
import { z } from "zod";
import { type GatewayDevice, type GatewayDevicePatch } from "@/api/mac";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { Card, CardContent } from "@/components/ui/Card";
import { PageHeader } from "@/components/ui/PageHeader";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/Dialog";
import { DataEmpty, DataLoading, DataUnsupported, ErrorStateView } from "@/components/data-state";
import { NoClientNotice } from "@/features/shared/NoClientNotice";
import { formatBytes } from "@/lib/format";
import { devicePatch, type DeviceDraft } from "./device-edit";
import { DeviceTrafficDrawer } from "./DeviceTrafficDrawer";
import { useMacQuery, useMacScope } from "./mac-queries";

export function GatewayDevicesPage() {
  const { client, scope } = useMacScope();
  return client ? <GatewayDevices key={scope} /> : <NoClientNotice page="网关设备" />;
}
function GatewayDevices() {
  const { enabled } = useMacScope();
  const query = useMacQuery("devices", (client, signal) => client.getGatewayDevices(signal));
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<GatewayDevice | null>(null);
  const [detail, setDetail] = useState<GatewayDevice | null>(null);
  const devices = useMemo(() => (query.data ?? []).filter((device) => [device.name, device.displayIPAddress, device.physicalAddress, device.vendor].join(" ").toLowerCase().includes(search.toLowerCase().trim())), [query.data, search]);
  const edit = (device: GatewayDevice) => <Button size="sm" variant="secondary" disabled={!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(device.physicalAddress)} onClick={() => setEditing(device)}>编辑<span className="sr-only"> {device.name}</span></Button>;
  const detailButton = (device: GatewayDevice) => <Button size="sm" variant="secondary" onClick={() => setDetail(device)}>详情<span className="sr-only"> {device.name}</span></Button>;
  return <div className="space-y-5">
    <PageHeader title="网关设备" description="当前 Surge Mac 网关发现及保存的客户端设备" actions={<Button variant="secondary" disabled={!enabled || query.isFetching} onClick={() => void query.refresh()}>重新检测设备列表</Button>} />
    <Card><CardContent className="space-y-4 p-4 sm:p-5">
      {!enabled ? <DataUnsupported title="网关设备管理适用于 Surge Mac" /> : <>
        <Input aria-label="搜索网关设备" placeholder="搜索名称、IP、MAC 或厂商" value={search} onChange={(event) => setSearch(event.target.value)} className="touch-target" />
        {query.isPending ? <DataLoading /> : query.isError ? <ErrorStateView error={query.error} /> : devices.length === 0 ? <DataEmpty title={search ? "没有匹配设备" : "尚无网关设备"} description="请在 Surge Mac 中启用网关模式并检查设备连接。" /> : <>
          <div className="space-y-3 md:hidden">{devices.map((device) => <article key={device.identifier} className="space-y-3 rounded-md border border-border p-4">
            <div className="flex items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2.5"><DeviceIcon iconId={device.dhcpDevice?.icon} /><h2 className="min-w-0 break-all text-sm font-semibold">{device.name || "未命名设备"}</h2></div><div className="flex shrink-0 gap-2">{detailButton(device)}{edit(device)}</div></div>
            <div className="space-y-1 break-all text-xs text-text-secondary"><p>{device.displayIPAddress || "地址未知"}</p><p className="font-mono">{device.physicalAddress || "MAC 未知"}</p><p>{device.vendor}</p></div>
            <div className="flex flex-wrap gap-2"><Badge variant={device.dhcpGatewayEnabled ? "success" : "muted"}>{device.dhcpGatewayEnabled ? "Surge 接管" : "未接管"}</Badge><span className="text-xs text-text-secondary">累计 {device.totalBytes === undefined ? "N/A" : formatBytes(device.totalBytes)}</span></div>
          </article>)}</div>
          <div className="hidden md:block"><table className="w-full table-fixed text-left text-[13px]"><thead className="text-xs text-text-secondary"><tr><th className="w-[22%] p-2">设备</th><th className="w-[26%] p-2">地址</th><th className="w-[15%] p-2">接管</th><th className="w-[17%] p-2">累计流量</th><th className="w-[20%] p-2"><span className="sr-only">操作</span></th></tr></thead>
            <tbody className="divide-y divide-border">{devices.map((device) => <tr key={device.identifier}><td className="break-all p-2"><div className="flex items-center gap-2.5"><DeviceIcon iconId={device.dhcpDevice?.icon} /><div className="min-w-0"><span className="font-medium">{device.name || "未命名设备"}</span><span className="mt-1 block text-xs text-text-secondary">{device.vendor}</span></div></div></td><td className="break-all p-2 font-mono text-xs">{device.displayIPAddress || "N/A"}<span className="mt-1 block text-text-secondary">{device.physicalAddress || "MAC 未知"}</span></td><td className="p-2">{device.dhcpGatewayEnabled ? "Surge 接管" : "未接管"}</td><td className="p-2 tabular-nums">{device.totalBytes === undefined ? "N/A" : formatBytes(device.totalBytes)}</td><td className="p-2"><div className="flex gap-2">{detailButton(device)}{edit(device)}</div></td></tr>)}</tbody></table></div>
        </>}
      </>}
    </CardContent></Card>
    <Card><CardContent className="space-y-2 p-5 text-sm text-text-secondary"><h2 className="font-medium text-text-primary">Mac 网关设置</h2><p>网关总开关、Gateway VM、IPv6 RA Override、Ponte 多通道和 UDP Fast Path 请在 Surge Mac 原生应用中设置。</p><p>UDP Fast Path 转发会绕过代理引擎，相关流量无法匹配规则或 MitM。</p><a href="https://manual.nssurge.com/features/gateway.html" target="_blank" rel="noreferrer" className="touch-target inline-flex items-center text-accent underline">查看官方网关说明</a></CardContent></Card>
    {detail && <DeviceTrafficDrawer key={detail.identifier} device={detail} onClose={() => setDetail(null)} />}
    {editing && <DeviceEditor key={editing.identifier} device={editing} onClose={() => setEditing(null)} onSaved={async () => { setEditing(null); await query.invalidate(); }} />}
  </div>;
}
function DeviceIcon({ iconId }: { iconId?: string }) {
  const { client } = useMacScope();
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    if (!iconId || !client || typeof client.getDeviceIconBlob !== "function") {
      setSrc(null);
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    client
      .getDeviceIconBlob(iconId, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted || !blob || blob.size === 0) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setSrc(null);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [client, iconId]);

  if (src) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden="true"
        className="h-7 w-7 shrink-0 rounded-[8px] border border-border/60 bg-surface-tertiary object-contain p-0.5"
        onError={() => setSrc(null)}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-surface-tertiary text-text-tertiary"
    >
      <MonitorSmartphone className="h-4 w-4" />
    </span>
  );
}

function DeviceEditor({ device, onClose, onSaved }: { device: GatewayDevice; onClose: () => void; onSaved: () => Promise<void> }) {
  const { client } = useMacScope();
  const [draft, setDraft] = useState<DeviceDraft>({ name: device.name, address: device.displayIPAddress, handled: undefined });
  const [confirmation, setConfirmation] = useState<GatewayDevicePatch | null>(null);
  const [validationError, setValidationError] = useState("");
  const mutation = useMutation({ mutationFn: (patch: GatewayDevicePatch) => client!.updateGatewayDevice(patch), retry: false, onSuccess: onSaved });
  const updateDraft = (patch: Partial<DeviceDraft>) => { setDraft((previous) => ({ ...previous, ...patch })); setConfirmation(null); setValidationError(""); mutation.reset(); };
  const submit = () => {
    try {
      const patch = devicePatch(device, draft);
      if (!confirmation && (patch.address !== undefined || patch.shouldHandledBySurge !== undefined)) { setConfirmation(patch); return; }
      mutation.mutate(confirmation ?? patch);
    } catch (error) { setValidationError(error instanceof z.ZodError ? "请修改至少一项；名称不能为空，新地址须为有效 IPv4 地址。" : "设备信息无法保存。"); }
  };
  return <Dialog open onOpenChange={(open) => { if (!open && !mutation.isPending) onClose(); }}><DialogContent className="max-h-[90dvh] overflow-y-auto">
    <DialogTitle>编辑网关设备</DialogTitle><DialogDescription className="break-all">{device.physicalAddress}</DialogDescription>
    <fieldset disabled={mutation.isPending} className="mt-4 space-y-4">
      <label className="block space-y-2 text-sm"><span>设备名称</span><Input className="touch-target" aria-label="设备名称" value={draft.name} onChange={(event) => updateDraft({ name: event.target.value })} /></label>
      <label className="block space-y-2 text-sm"><span>IPv4 地址</span><Input className="touch-target" aria-label="IPv4 地址" value={draft.address} onChange={(event) => updateDraft({ address: event.target.value })} /></label>
      <label className="block space-y-2 text-sm"><span>接管设置</span><select aria-label="接管设置" className="touch-target h-10 w-full rounded-sm border border-border bg-surface px-3" value={draft.handled === undefined ? "unchanged" : String(draft.handled)} onChange={(event) => updateDraft({ handled: event.target.value === "unchanged" ? undefined : event.target.value === "true" })}><option value="unchanged">保持不变</option><option value="true">由 Surge 接管</option><option value="false">不由 Surge 接管</option></select></label>
    </fieldset>
    {validationError && <p role="alert" className="mt-3 text-sm text-danger">{validationError}</p>}
    {mutation.isError && <ErrorStateView compact error={mutation.error} />}
    {confirmation && <p role="alert" className="mt-4 text-sm text-warning">即将更改设备地址或接管状态，可能中断该设备的网络连接。请确认保存。</p>}
    <DialogFooter><Button variant="secondary" disabled={mutation.isPending} onClick={onClose}>取消</Button><Button disabled={mutation.isPending} onClick={submit}>{mutation.isPending ? "保存中…" : confirmation ? "确认保存" : "保存更改"}</Button></DialogFooter>
  </DialogContent></Dialog>;
}
