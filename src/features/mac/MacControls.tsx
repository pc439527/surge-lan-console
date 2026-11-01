import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/Dialog";
import { DataLoading, ErrorStateView } from "@/components/data-state";
import type { MacFeature } from "@/api/mac";
import { useMacQuery, useMacScope } from "./mac-queries";

export function MacControls() {
  const { scope, enabled } = useMacScope();
  if (!enabled) return null;
  return <Card><CardHeader><CardTitle>Mac 网络接管</CardTitle></CardHeader><CardContent className="grid gap-4 md:grid-cols-2">
    <MacToggle key={`${scope}:systemProxy`} feature="systemProxy" label="系统代理" />
    <MacToggle key={`${scope}:enhancedMode`} feature="enhancedMode" label="增强模式" />
  </CardContent></Card>;
}
function MacToggle({ feature, label }: { feature: MacFeature; label: string }) {
  const { client } = useMacScope();
  const query = useMacQuery(feature, (client, signal) => client.getMacFeature(feature, signal));
  const [confirm, setConfirm] = useState(false);
  const mutation = useMutation({ mutationFn: (enabled: boolean) => client!.setMacFeature(feature, enabled), retry: false,
    onSuccess: async () => { setConfirm(false); await query.invalidate(); } });
  const busy = mutation.isPending || query.isFetching;
  return <section className="min-w-0 space-y-3 rounded-md border border-border p-4" aria-label={label}>
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-medium">{label}</h3>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { mutation.reset(); void query.refresh(); }}>重新检测{label}</Button></div>
    {query.isPending ? <DataLoading compact rows={1} /> : query.isError ? <ErrorStateView compact error={query.error} /> :
      <div className="flex items-center justify-between gap-3"><span className="text-sm text-text-secondary">{query.data?.enabled ? "已开启" : "已关闭"}</span>
        <Button size="sm" variant="secondary" disabled={busy || mutation.isError} aria-label={`${query.data?.enabled ? "关闭" : "开启"}${label}`}
          onClick={() => query.data?.enabled ? setConfirm(true) : mutation.mutate(true)}>{busy ? "处理中…" : query.data?.enabled ? "关闭" : "开启"}</Button></div>}
    {mutation.isError && <ErrorStateView compact error={mutation.error} />}
    <Dialog open={confirm} onOpenChange={(open) => { if (!mutation.isPending) setConfirm(open); }}><DialogContent>
      <DialogTitle>关闭{label}？</DialogTitle><DialogDescription>关闭后，对应流量可能不再由 Surge 接管，当前远程连接也可能中断。</DialogDescription>
      <DialogFooter><Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>取消</Button><Button variant="destructive" disabled={busy} onClick={() => mutation.mutate(false)}>确认关闭</Button></DialogFooter>
    </DialogContent></Dialog>
  </section>;
}
