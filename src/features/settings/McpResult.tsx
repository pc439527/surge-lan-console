import { useState } from "react";
import { Code2, LayoutList } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";

type DataObject = Record<string, unknown>;
function object(value: unknown): DataObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as DataObject : null;
}
const LABELS: Record<string, string> = {
  network: "网络", interface: "网络接口", type: "类型", status: "状态", version: "Surge 版本", uptime: "运行时间（秒）",
  profile: "当前配置", name: "名称", features: "功能开关", enabled: "已启用", disabled: "已关闭",
  "ipv4-address": "IPv4 地址", "ipv4-router": "默认路由器", "ipv6-address": "IPv6 地址", ipv4: "IPv4", ipv6: "IPv6",
  ssid: "Wi-Fi 名称", "encrypted-dns": "加密 DNS", address: "IP 地址", country: "国家 / 地区", asn: "自治系统编号（ASN）",
  organization: "网络运营组织", domain: "域名", addresses: "解析地址", policy: "策略", rule: "匹配规则", result: "结果",
  latency: "延迟", duration: "耗时", filters: "抓取过滤器", active: "当前生效范围", "in-memory": "内存记录", "on-disk": "磁盘捕获",
  keywords: "关键词", disabledKeywords: "已停用的关键词", httpOnly: "仅记录 HTTP / HTTPS", hideUDP: "隐藏 UDP",
  hideAppleRequests: "隐藏 Apple 请求", hideCrashReporterRequests: "隐藏崩溃报告请求", content: "内容", title: "标题",
};

export function McpResult({ result }: { result: DataObject }) {
  const [view, setView] = useState<"readable" | "raw">("readable");
  return <section aria-label="诊断结果" className="min-w-0 space-y-3 border-t border-border pt-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-sm font-semibold text-text-primary">诊断结果</h3>
      <div role="group" aria-label="结果视图" className="flex flex-wrap gap-2">
        <Button size="sm" className="min-h-11" variant={view === "readable" ? "secondary" : "ghost"} aria-pressed={view === "readable"} onClick={() => setView("readable")}><LayoutList className="h-4 w-4" />易读视图</Button>
        <Button size="sm" className="min-h-11" variant={view === "raw" ? "secondary" : "ghost"} aria-pressed={view === "raw"} onClick={() => setView("raw")}><Code2 className="h-4 w-4" />原始数据</Button>
      </div>
    </div>
    {view === "raw" ? <><p className="text-xs leading-5 text-text-tertiary">完整 MCP 工具响应，保留 content、text 等原始字段，便于排查。</p><pre aria-label="原始 MCP 数据" className="max-h-[36rem] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-surface-tertiary p-3 font-mono text-xs text-text-primary">{JSON.stringify(result, null, 2)}</pre></> : <div className="max-h-[36rem] space-y-4 overflow-y-auto rounded-lg border border-border p-3 sm:p-4"><ReadableResult result={result} /></div>}
  </section>;
}

function ReadableResult({ result }: { result: DataObject }) {
  const blocks = Array.isArray(result.content) ? result.content : [];
  return <>
    {result.isError === true && <p role="alert" className="text-sm text-danger">工具报告执行失败，请查看下面的说明。</p>}
    {object(result.structuredContent) && <DataValue value={result.structuredContent} depth={0} />}
    {blocks.map((value, index) => {
      const block = object(value);
      if (block?.type !== "text" || typeof block.text !== "string") return <p key={index} className="text-xs text-text-secondary">此内容类型请在原始数据中查看。</p>;
      let parsed: unknown;
      try { parsed = JSON.parse(block.text); } catch { parsed = block.text; }
      return <DataValue key={index} value={parsed} depth={0} />;
    })}
    {blocks.length === 0 && !object(result.structuredContent) && <DataValue value={result} depth={0} />}
  </>;
}

function NetworkResult({ data }: { data: DataObject }) {
  const network = object(data.network);
  const sections = data.sections as Array<{ section: string; lines: Array<{ title: string; content: string }> }>;
  const wifi = network?.type === "wifi";
  return <div className="space-y-4">
    <div className="rounded-lg bg-surface-tertiary p-3 sm:p-4">
      <p className="text-sm font-semibold text-text-primary">网络概览</p>
      <p className="mt-1 break-words text-sm leading-6 text-text-secondary">{wifi ? "当前使用 Wi-Fi" : "当前网络配置快照"}{wifi && typeof network?.ssid === "string" ? `：${network.ssid}` : ""}。</p>
      {network && <div className="mt-3 flex flex-wrap gap-2">{typeof network.ipv4 === "boolean" && <Badge>IPv4 {network.ipv4 ? "已配置" : "未配置"}</Badge>}{typeof network.ipv6 === "boolean" && <Badge>IPv6 {network.ipv6 ? "已配置" : "未配置"}</Badge>}{(network["encrypted-dns"] === 1 || network["encrypted-dns"] === true) && <Badge variant="info">已配置加密 DNS</Badge>}</div>}
      <p className="mt-3 text-xs leading-5 text-text-tertiary">这是配置快照，不能单凭它判断互联网连通性或网速。“不适用”表示本次未提供该指标，不等于网络故障。</p>
    </div>
    <div className="grid min-w-0 items-start gap-3 md:grid-cols-2">
      {sections.map((section, index) => <section key={index} className="min-w-0 rounded-lg border border-border p-3">
        <h4 className="mb-3 text-sm font-semibold text-text-primary">{section.section}</h4>
        <dl className="space-y-3">{section.lines.map((line, lineIndex) => <div key={lineIndex} className="min-w-0"><dt className="text-xs text-text-tertiary">{line.title}</dt><dd className="mt-1 whitespace-pre-wrap break-all text-sm leading-6 text-text-primary">{line.content || "未提供"}</dd></div>)}</dl>
      </section>)}
    </div>
    <p className="text-xs leading-5 text-text-tertiary">接口名称说明：en0 通常是 Wi-Fi；pdp_ip 是蜂窝数据接口；NR 表示 5G。接口出现在列表中，不代表当前流量正在使用它。</p>
  </div>;
}
function isNetworkReport(value: DataObject): boolean {
  return object(value.network) !== null && Array.isArray(value.sections) && value.sections.length > 0 && value.sections.every((entry) => {
    const section = object(entry);
    return typeof section?.section === "string" && Array.isArray(section.lines) && section.lines.every((line) => { const item = object(line); return typeof item?.title === "string" && typeof item.content === "string"; });
  });
}
function DataValue({ value, depth }: { value: unknown; depth: number }) {
  if (value === null || value === undefined) return <span className="text-sm text-text-tertiary">未提供</span>;
  if (typeof value === "boolean") return <Badge>{value ? "是" : "否"}</Badge>;
  if (typeof value !== "object") return <p className="whitespace-pre-wrap break-all text-sm leading-6 text-text-primary">{String(value) || "空值"}</p>;
  const record = object(value);
  if (record && depth === 0 && isNetworkReport(record)) return <NetworkResult data={record} />;
  if (depth >= 4) return <p className="text-xs text-text-secondary">更深层的数据请在原始数据中查看。</p>;
  const entries = Array.isArray(value) ? value.map((item, index) => [String(index + 1), item] as const) : Object.entries(record ?? {});
  if (entries.length === 0) return <p className="text-sm text-text-tertiary">暂无条目</p>;
  return <dl className="min-w-0 space-y-3">{entries.slice(0, 100).map(([key, item]) => <div key={key} className="min-w-0 rounded-lg bg-surface-tertiary/50 p-3"><dt className="mb-1 break-all text-xs font-medium text-text-secondary">{LABELS[key] ?? key}</dt><dd className="min-w-0"><DataValue value={item} depth={depth + 1} /></dd></div>)}{entries.length > 100 && <div className="text-xs text-text-secondary">易读视图展示前 100 项，完整内容请查看原始数据。</div>}</dl>;
}
