import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/Card";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/Dialog";
import { DataEmpty, DataLoading, ErrorStateView } from "@/components/data-state";
import { surgeKeys } from "@/lib/surge-keys";
import { coreApi } from "@/lib/core-api";
import { useMacQuery, useMacScope } from "./mac-queries";

export function MacProfiles() {
  const { scope, enabled } = useMacScope();
  return enabled ? <ProfileManager key={scope} /> : null;
}
function ProfileManager() {
  const { client, connectionId, demoMode } = useMacScope();
  const qc = useQueryClient();
  const query = useMacQuery("profiles", (client, signal) => client.getProfiles(signal));
  const [selected, setSelected] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [checked, setChecked] = useState("");
  const check = useMutation({ mutationFn: (name: string) => client!.checkProfile(name), retry: false,
    onSuccess: (_, name) => setChecked(name) });
  const change = useMutation({ mutationFn: async (name: string) => {
    // Recheck at the actual write boundary; a previous manual check may be stale.
    await client!.checkProfile(name);
    await client!.switchProfile(name);
    let snapshotFailed = false;
    if (connectionId && !demoMode) {
      try { await coreApi.captureProfileSnapshot(connectionId); } catch { snapshotFailed = true; }
    }
    return { snapshotFailed };
  }, retry: false, onSuccess: async ({ snapshotFailed }) => {
    setConfirm(false); setChecked("");
    await Promise.all([qc.invalidateQueries({ queryKey: surgeKeys.root(connectionId) }),
      qc.invalidateQueries({ queryKey: ["core", "profile-history", connectionId] })]);
    toast.success("已切换配置");
    if (snapshotFailed) toast.warning("切换成功，但配置历史快照创建失败");
  } });
  const busy = change.isPending || check.isPending || query.isFetching;
  const validSelection = !!selected && !!query.data?.includes(selected) && !query.isError;
  return <Card><CardHeader className="flex-row flex-wrap items-center justify-between gap-3"><CardTitle>Mac 配置管理</CardTitle>
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => { check.reset(); change.reset(); setChecked(""); void query.refresh(); }}>重新检测配置列表</Button></CardHeader>
    <CardContent className="space-y-4">
      {query.isPending ? <DataLoading compact /> : query.isError ? <ErrorStateView error={query.error} compact /> : !query.data?.length ? <DataEmpty title="没有可用配置" compact /> : <>
        <label className="block space-y-2 text-sm"><span>目标配置</span><select aria-label="目标配置" className="touch-target h-10 w-full min-w-0 rounded-sm border border-border bg-surface px-3 text-sm" value={selected} disabled={busy}
          onChange={(event) => { setSelected(event.target.value); setChecked(""); check.reset(); change.reset(); }}>
          <option value="">请选择配置</option>{query.data.map((name) => <option key={name} value={name}>{name}</option>)}
        </select></label>
        <div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={!validSelection || busy} onClick={() => check.mutate(selected)}>校验配置</Button>
          <Button disabled={!validSelection || busy} onClick={() => setConfirm(true)}>切换配置</Button></div>
        {checked === selected && checked && !check.isError && <p role="status" className="text-sm text-success">配置校验通过</p>}
      </>}
      {check.isError && <ErrorStateView compact error={check.error} />}
      {change.isError && <ErrorStateView compact error={change.error} />}
      <p className="text-xs leading-5 text-text-secondary">仅切换 Mac 上已有的配置。当前脱敏文本与历史快照用于查看和比较。</p>
    </CardContent>
    <Dialog open={confirm} onOpenChange={(open) => { if (!change.isPending) setConfirm(open); }}><DialogContent>
      <DialogTitle>切换配置？</DialogTitle><DialogDescription className="break-all">将校验并切换到 {selected}，网络连接可能短暂中断。</DialogDescription>
      {change.isError && <ErrorStateView compact error={change.error} />}
      <DialogFooter><Button variant="secondary" disabled={change.isPending} onClick={() => setConfirm(false)}>取消</Button><Button disabled={change.isPending || !validSelection} onClick={() => change.mutate(selected)}>{change.isPending ? "切换中…" : "确认切换"}</Button></DialogFooter>
    </DialogContent></Dialog>
  </Card>;
}
