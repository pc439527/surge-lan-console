import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSurgeClientState } from "@/app/surge-client-context";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { SurgeError } from "@/api/errors";
import { surgeKeys } from "@/lib/surge-keys";

export function ExternalPoliciesCard() {
  const { client, connectionId } = useSurgeClientState();
  const [search, setSearch] = useState("");
  const query = useQuery({ queryKey: [...surgeKeys.root(connectionId), "policy-inventory"], queryFn: ({ signal }) => client!.getPolicies(signal), enabled: !!client, staleTime: 30_000, retry: false });
  const nodes = query.data?.["external-policies"];
  const filtered = nodes?.filter((node) => `${node.name} ${node.group}`.toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  return <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle>外部策略节点</CardTitle><Button size="sm" variant="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>刷新列表</Button></div><p className="text-xs leading-5 text-text-tertiary">外部订阅节点保留独立标识；同名节点不会合并，也不会作为普通节点直接切换。</p></CardHeader><CardContent className="space-y-3">
    {query.isPending ? <p role="status" className="text-sm text-text-secondary">正在读取节点…</p> : query.isError ? <p role="alert" className="text-sm text-text-secondary">{query.error instanceof SurgeError ? query.error.message : "读取失败，请重试。"}</p> : nodes === undefined ? <p className="text-sm text-text-secondary">设备未返回外部节点字段，可能尚未支持此参数。现有策略组功能继续可用。</p> : <><Input aria-label="搜索外部节点" placeholder="搜索节点名称或所属组…" value={search} onChange={(event) => setSearch(event.target.value)} /><p className="text-xs text-text-tertiary">{filtered.length} / {nodes.length} 个外部节点</p><div className="max-h-80 space-y-2 overflow-y-auto">{filtered.length === 0 && <p className="py-4 text-sm text-text-secondary">没有符合条件的外部节点。</p>}{filtered.map((node) => <div key={JSON.stringify([node.group, node.identifier])} className="min-w-0 rounded-lg border border-border p-3"><p className="break-words text-sm font-medium text-text-primary">{node.name}</p><p className="mt-1 break-words text-xs text-text-secondary">{node.group}</p></div>)}</div></>}
  </CardContent></Card>;
}
