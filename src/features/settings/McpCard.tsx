import visualNetworkResult from "@/api/fixtures/mcp-network-summary-redacted.json";
import { McpResult } from "./McpResult";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Network, Play, RefreshCw } from "lucide-react";
import { useSurgeClientState } from "@/app/surge-client-context";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Textarea } from "@/components/ui/Textarea";
import { CoreApiError } from "@/lib/core-api";

export function McpCard() {
  const { connectionId, demoMode } = useSurgeClientState();
  // Remount on connection changes so tool lists and results never cross devices.
  return <McpConnectionCard key={connectionId ?? "demo"} connectionId={connectionId} demoMode={demoMode} />;
}
function McpConnectionCard({ connectionId, demoMode }: { connectionId: string | null; demoMode: boolean }) {
  const { client } = useSurgeClientState();
  const [selected, setSelected] = useState("");
  const [args, setArgs] = useState("{}");
  const inspect = useMutation({ mutationFn: () => client!.inspectMcp(), onSuccess: () => { setSelected(""); call.reset(); } });
  const call = useMutation({ mutationFn: async () => {
    let parsed: unknown;
    try { parsed = JSON.parse(args); } catch { throw new Error("参数不是有效 JSON。"); }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("参数必须为 JSON 对象。");
    return client!.callMcp(selected, parsed as Record<string, unknown>);
  } });
  const message = (error: Error) => error instanceof CoreApiError ? error.message : error.message;
  const tools = inspect.data?.tools ?? [];
  const tool = tools.find((item) => item.name === selected);
  return <Card><CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><CardTitle><span className="inline-flex items-center gap-2"><Network className="h-4 w-4" />MCP 诊断</span></CardTitle><Button size="sm" variant="secondary" disabled={!client || !connectionId || demoMode || inspect.isPending || call.isPending} onClick={() => inspect.mutate()}><RefreshCw className="h-4 w-4" />{inspect.isPending ? "检测中…" : "检测 MCP"}</Button></div><p className="text-xs leading-5 text-text-tertiary">读取当前设备的工具能力；仅开放已验证的只读诊断工具，点击运行后执行。</p></CardHeader>
    <CardContent className="space-y-4">
      {!connectionId || demoMode ? <p className="text-sm text-text-secondary">选择真实连接后可检测 MCP。旧版设备仍可使用原有 HTTP API。</p> : !inspect.data && !inspect.isPending && !inspect.isError ? <p className="text-sm text-text-secondary">尚未检测。需在 Surge 当前配置 [General] 中设置 http-api-mcp = true 并重新载入。</p> : null}
      {inspect.isPending && <p role="status" className="text-sm text-text-secondary">正在协商协议并读取工具列表…</p>}
      {inspect.isError && <p role="alert" className="break-words text-sm text-text-secondary">{message(inspect.error)}</p>}
      {inspect.data && <><div className="flex flex-wrap gap-2"><Badge variant="success">已连接</Badge><Badge>协议 {inspect.data.protocol}</Badge><Badge>{tools.length} 个工具</Badge></div>
        <div className="max-h-72 space-y-2 overflow-y-auto">{tools.length === 0 && <p className="text-sm text-text-secondary">设备未提供工具。</p>}{tools.map((item) => <div key={item.name} className="rounded-lg border border-border p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0 break-all font-mono text-xs text-text-primary">{item.name}</span><Button size="sm" variant="secondary" disabled={!item.callable || call.isPending} onClick={() => { setSelected(item.name); setArgs("{}"); call.reset(); }}>{item.callable ? "选择诊断" : "仅展示"}</Button></div><p className="mt-1 break-words text-xs leading-5 text-text-secondary">{item.description}</p></div>)}</div>
      </>}
      {tool?.callable && <div className="space-y-3 border-t border-border pt-4"><p className="break-all text-sm font-medium text-text-primary">{tool.name}</p><details className="text-xs text-text-secondary"><summary className="cursor-pointer py-2">参数格式</summary><pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(tool.inputSchema, null, 2)}</pre></details><label className="block space-y-2 text-xs text-text-secondary"><span>JSON 参数</span><Textarea value={args} onChange={(event) => setArgs(event.target.value)} className="min-h-24 font-mono" /></label><Button size="sm" disabled={call.isPending || inspect.isPending} onClick={() => call.mutate()}><Play className="h-4 w-4" />{call.isPending ? "运行中…" : "运行只读诊断"}</Button>{call.isError && <p role="alert" className="text-sm text-danger">{message(call.error)}</p>}{call.data && <McpResult result={call.data.result} />}</div>}
      {import.meta.env.MODE === "visual" && <McpResult result={visualNetworkResult} />}
    </CardContent></Card>;
}
