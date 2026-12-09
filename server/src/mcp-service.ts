import { CoreError } from "./errors.js";
import type { ConnectionCredentials } from "./connection-service.js";
import type { SurgeTransport } from "./surge-transport.js";

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  callable: boolean;
}
// Only known read-only diagnostic tools can execute. Never expose write/script/body tools.
export const DIAGNOSTIC_TOOLS = new Set([
  "get_status",
  "get_network_summary",
  "match_rule",
  "dns_lookup",
  "geoip_lookup",
  "get_capture_filters",
  "dump_traffic_stat_records",
  "list_modules",
  "get_module",
  "list_capture_sessions",
  "get_diagnostic_settings",
  "list_external_resources",
  "list_policies",
  "list_policy_groups",
  "get_avoided_policies",
  "list_profile_sections",
]);
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CoreError("mcp_invalid_response", 502, "MCP 响应格式无法识别。");
  return value as Record<string, unknown>;
}
export function parseMcpResponse(text: string, id: number): Record<string, unknown> {
  let messages: unknown[];
  try {
    const trimmed = text.trim();
    messages = trimmed.startsWith("{") ? [JSON.parse(trimmed)] : trimmed.split(/\r?\n\r?\n/).flatMap((event) => {
      const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
      return data && data !== "[DONE]" ? [JSON.parse(data)] : [];
    });
  } catch { throw new CoreError("mcp_invalid_response", 502, "MCP 响应格式无法识别。"); }
  for (const message of messages) {
    const root = record(message);
    if (root.id !== id || root.jsonrpc !== "2.0") continue;
    if (root.error) throw new CoreError("mcp_rpc_error", 502, "Surge MCP 拒绝了请求，请检查工具参数或设备状态。");
    return record(root.result);
  }
  throw new CoreError("mcp_invalid_response", 502, "MCP 响应缺少对应请求的结果。");
}

export class McpService {
  constructor(private readonly transport: Pick<SurgeTransport, "request">) {}

  private async rpc(credentials: ConnectionCredentials, method: string, params: Record<string, unknown>, protocol?: string) {
    const result = await this.transport.request(credentials, "POST", "/v1/mcp", Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })), {
      contentType: "application/json", accept: "application/json, text/event-stream", mcpProtocolVersion: protocol,
    });
    const bodyText = result.body.toString();
    if (result.statusCode === 404 || result.statusCode === 405) throw new CoreError("mcp_unsupported", 409, "当前设备不支持 MCP，现有 HTTP API 功能仍可使用。");
    if (result.statusCode === 403 && /MCP endpoint is disabled/i.test(bodyText)) throw new CoreError("mcp_disabled", 409, "MCP 未启用：请在当前配置 [General] 中设置 http-api-mcp = true 并重新载入。");
    if (result.statusCode === 403 && /subscription|locked|feature|license/i.test(bodyText)) throw new CoreError("mcp_subscription_locked", 409, "当前设备的 MCP 功能订阅未解锁，现有 HTTP API 功能仍可使用。");
    if (result.statusCode === 403) throw new CoreError("mcp_authentication", 502, "MCP 拒绝访问（HTTP 403）：请检查 API Key，或确认 Surge 设备已开启 http-api-mcp 且功能订阅有效。");
    if (result.statusCode === 401) throw new CoreError("mcp_authentication", 502, "MCP 认证失败，请检查连接的 API Key。");
    if (result.statusCode < 200 || result.statusCode >= 300) throw new CoreError("mcp_http_error", 502, "Surge MCP 请求失败。");
    return parseMcpResponse(bodyText, 1);
  }

  async inspect(credentials: ConnectionCredentials) {
    const initialized = await this.rpc(credentials, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "surge-lan-console", version: "0.6.0" } });
    const protocol = initialized.protocolVersion;
    if (typeof protocol !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(protocol)) throw new CoreError("mcp_invalid_response", 502, "MCP 协议版本无法识别。");
    const tools: McpTool[] = [];
    const names = new Set<string>();
    let cursor: string | undefined;
    const seen = new Set<string>();
    for (let page = 0; page < 10; page += 1) {
      const result = await this.rpc(credentials, "tools/list", cursor ? { cursor } : {}, protocol);
      if (!Array.isArray(result.tools)) throw new CoreError("mcp_invalid_response", 502, "MCP 工具列表无法识别。");
      for (const value of result.tools) {
        const tool = record(value), annotations = tool.annotations ? record(tool.annotations) : {};
        if (typeof tool.name !== "string" || names.has(tool.name) || tools.length >= 500) throw new CoreError("mcp_invalid_response", 502, "MCP 工具列表超出限制或格式无效。");
        names.add(tool.name);
        tools.push({ name: tool.name, description: typeof tool.description === "string" ? tool.description : "", inputSchema: record(tool.inputSchema), callable: DIAGNOSTIC_TOOLS.has(tool.name) && annotations.readOnlyHint === true && annotations.destructiveHint !== true });
      }
      if (result.nextCursor === undefined) return { protocol, tools };
      if (typeof result.nextCursor !== "string" || seen.has(result.nextCursor)) break;
      cursor = result.nextCursor; seen.add(cursor);
    }
    throw new CoreError("mcp_invalid_response", 502, "MCP 工具分页未完成，请稍后重试。");
  }

  async call(credentials: ConnectionCredentials, name: string, args: unknown) {
    if (!DIAGNOSTIC_TOOLS.has(name)) throw new CoreError("mcp_tool_forbidden", 403, "控制台仅允许运行已验证的只读诊断工具。");
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new CoreError("mcp_invalid_arguments", 400, "工具参数必须为 JSON 对象。");
    const overview = await this.inspect(credentials);
    const tool = overview.tools.find((tool) => tool.name === name && tool.callable);
    if (!tool) throw new CoreError("mcp_tool_forbidden", 403, "该工具未声明为可用的只读诊断工具。");
    validateArguments(args as Record<string, unknown>, tool.inputSchema);
    const result = await this.rpc(credentials, "tools/call", { name, arguments: args }, overview.protocol);
    if (result.isError === true) throw new CoreError("mcp_tool_error", 502, "诊断工具执行失败，请检查参数与设备状态。");
    return { result };
  }
}

/** Reviewed diagnostic tools accept only scalar fields; reject extra fields locally. */
function validateArguments(args: Record<string, unknown>, schema: Record<string, unknown>): void {
  const properties = schema.properties ? record(schema.properties) : {};
  const invalid = () => { throw new CoreError("mcp_invalid_arguments", 400, "诊断参数不符合工具声明的格式，请检查必填项、类型和取值范围。"); };
  if (Array.isArray(schema.required) && schema.required.some((key) => typeof key !== "string" || !(key in args))) invalid();
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) invalid();
    const field = record(properties[key]);
    if (field.type === "string" && (typeof value !== "string" || value.length > 4096)) invalid();
    if (field.type === "boolean" && typeof value !== "boolean") invalid();
    if (field.type === "integer" && (typeof value !== "number" || !Number.isSafeInteger(value))) invalid();
    if (typeof value === "number" && ((typeof field.minimum === "number" && value < field.minimum) || (typeof field.maximum === "number" && value > field.maximum))) invalid();
    if (Array.isArray(field.enum) && !field.enum.includes(value)) invalid();
  }
}
