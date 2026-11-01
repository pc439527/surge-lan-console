import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SurgeClientContext } from "@/app/surge-client-context";
import { coreApi, CoreApiError } from "@/lib/core-api";
import { SurgeClient } from "@/api/surge-client";
import { McpCard } from "./McpCard";

function wrap(id: string | null) {
  return <QueryClientProvider client={new QueryClient()}><SurgeClientContext.Provider value={{ client: id ? new SurgeClient({ protocol: "http", host: "192.168.1.2", port: 6171, apiKey: "", coreConnectionId: id, proxyBaseUrl: "http://console.local:8080/api/surge/c1" }) : null, missingKey: false, connectionId: id, connection: null, demoMode: !id }}><McpCard /></SurgeClientContext.Provider></QueryClientProvider>;
}
beforeEach(() => {
  vi.spyOn(coreApi, "inspectMcp").mockResolvedValue({ protocol: "2025-03-26", tools: [{ name: "get_status", description: "Read status", inputSchema: {}, callable: true }, { name: "restart_engine", description: "Restart", inputSchema: {}, callable: false }] });
  vi.spyOn(coreApi, "callMcp").mockResolvedValue({ result: { content: [{ type: "text", text: "diagnostic result" }] } });
});
afterEach(() => vi.restoreAllMocks());
it("detects only on request and requires explicit selection and execution", async () => {
  const user = userEvent.setup(); render(wrap("c1"));
  expect(coreApi.inspectMcp).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "检测 MCP" }));
  expect(await screen.findByText("get_status")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "仅展示" })).toBeDisabled();
  expect(coreApi.callMcp).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "选择诊断" }));
  await user.click(screen.getByRole("button", { name: "运行只读诊断" }));
  expect(await screen.findByText(/diagnostic result/)).toBeInTheDocument();
  expect(coreApi.callMcp).toHaveBeenCalledWith("c1", "get_status", {});
});
it("shows disabled or unsupported MCP as a recoverable state", async () => {
  vi.mocked(coreApi.inspectMcp).mockRejectedValue(new CoreApiError("mcp_disabled", 409, "MCP 未启用"));
  render(wrap("c1")); await userEvent.click(screen.getByRole("button", { name: "检测 MCP" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("MCP 未启用");
  expect(coreApi.callMcp).not.toHaveBeenCalled();
});
it("clears results on device switches and disables real requests in demo mode", async () => {
  const view = render(wrap("c1")); await userEvent.click(screen.getByRole("button", { name: "检测 MCP" }));
  await screen.findByText("get_status");
  view.rerender(wrap("c2")); expect(screen.queryByText("get_status")).not.toBeInTheDocument();
  view.rerender(wrap(null)); expect(screen.getByRole("button", { name: "检测 MCP" })).toBeDisabled();
});

it("renders JSON text blocks as readable diagnostic data", async () => {
  vi.mocked(coreApi.callMcp).mockResolvedValue({ result: { content: [{ type: "text", text: JSON.stringify({ status: "online", nested: { latency: 12 } }) }] } });
  render(wrap("c1")); await userEvent.click(screen.getByRole("button", { name: "检测 MCP" }));
  await userEvent.click(await screen.findByRole("button", { name: "选择诊断" }));
  await userEvent.click(screen.getByRole("button", { name: "运行只读诊断" }));
  const output = await screen.findByText("online");
  expect(await screen.findByText("12")).toBeInTheDocument();
  expect(output.textContent).not.toContain('\\"');
});
