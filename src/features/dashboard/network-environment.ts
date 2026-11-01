import { z } from "zod";

/**
 * Parser for the Surge MCP `get_network_summary` tool result (Dashboard
 * 网络环境 card). The tool answers with MCP content blocks whose text payload
 * is a JSON configuration snapshot — `{ sections: [{ section, lines }],
 * network: {...} }` (see mcp-network-summary-redacted.json). Line content is
 * pre-formatted by the device ("不适用", "NR", "12.3 Mbps") and is displayed
 * verbatim: a missing metric is N/A, never an error.
 */

const summaryLineSchema = z.object({ title: z.string(), content: z.string() }).passthrough();
const summarySectionSchema = z.object({
  section: z.string(),
  lines: z.array(summaryLineSchema),
}).passthrough();
const summaryPayloadSchema = z.object({
  sections: z.array(summarySectionSchema),
  network: z.record(z.string(), z.unknown()).optional(),
}).passthrough();

export interface NetworkEnvironment {
  ssid: string | null;
  natType: string | null;
  externalIp: string | null;
  downloadBandwidth: string | null;
  uploadBandwidth: string | null;
  /** 加密 DNS 服务器地址（设备摘要给出时）。 */
  encryptedDns: string | null;
  /** network["encrypted-dns"] 布尔状态；未知为 null。 */
  encryptedDnsEnabled: boolean | null;
}

const LINE_TITLES = {
  ssid: "SSID",
  natType: "IPv4 NAT 类型",
  externalIp: "外部 IPv4 地址",
  download: "下载带宽",
  upload: "上传带宽",
  encryptedDns: "生效的加密 DNS 服务器",
} as const;

/** Pull the JSON payload out of an MCP tool result (structured or text block). */
function extractSummaryPayload(result: Record<string, unknown>): unknown {
  if (result.isError === true) return null;
  const structured = result.structuredContent;
  if (
    structured && typeof structured === "object" && !Array.isArray(structured) &&
    Array.isArray((structured as { sections?: unknown }).sections)
  ) {
    return structured;
  }
  const blocks = Array.isArray(result.content) ? result.content : [];
  for (const block of blocks) {
    const record = block !== null && typeof block === "object" ? block as Record<string, unknown> : null;
    if (record?.type === "text" && typeof record.text === "string") {
      try {
        return JSON.parse(record.text);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Flatten the summary into display fields. Returns null when nothing
 * recognizable is present — the card then stays hidden (supplementary info).
 */
export function parseNetworkEnvironment(result: Record<string, unknown>): NetworkEnvironment | null {
  const parsed = summaryPayloadSchema.safeParse(extractSummaryPayload(result));
  if (!parsed.success) return null;
  // First occurrence wins: sections may repeat a title across interfaces.
  const lines = new Map<string, string>();
  for (const section of parsed.data.sections) {
    for (const line of section.lines) {
      if (!lines.has(line.title)) lines.set(line.title, line.content);
    }
  }
  const network = parsed.data.network;
  const line = (title: string): string | null => {
    const value = lines.get(title);
    return value !== undefined && value.trim() !== "" ? value : null;
  };
  const ssidFallback = typeof network?.ssid === "string" && network.ssid.trim() !== "" ? network.ssid : null;
  const flag = network?.["encrypted-dns"];
  const environment: NetworkEnvironment = {
    ssid: line(LINE_TITLES.ssid) ?? ssidFallback,
    natType: line(LINE_TITLES.natType),
    externalIp: line(LINE_TITLES.externalIp),
    downloadBandwidth: line(LINE_TITLES.download),
    uploadBandwidth: line(LINE_TITLES.upload),
    encryptedDns: line(LINE_TITLES.encryptedDns),
    encryptedDnsEnabled: flag === 1 || flag === true ? true : flag === 0 || flag === false ? false : null,
  };
  const hasAny = Object.values(environment).some((value) => value !== null);
  return hasAny ? environment : null;
}
