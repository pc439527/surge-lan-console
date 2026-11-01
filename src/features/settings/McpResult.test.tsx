import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";
import fixture from "@/api/fixtures/mcp-network-summary-redacted.json";
import { McpResult } from "./McpResult";

it("explains the network report without interpreting missing metrics as a fault", () => {
  render(<McpResult result={fixture} />);
  expect(screen.getByText("当前使用 Wi-Fi：Example Wi-Fi。")).toBeInTheDocument();
  expect(screen.getByText("IPv6 已配置")).toBeInTheDocument();
  expect(screen.getByText("已配置加密 DNS")).toBeInTheDocument();
  expect(screen.getByText(/不等于网络故障/)).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "可用网络接口" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "DNS 设置" })).toBeInTheDocument();
  expect(screen.getAllByText("不适用")).toHaveLength(4);
  expect(screen.queryByLabelText("原始 MCP 数据")).not.toBeInTheDocument();
});
it("preserves the complete response in raw view and switches back without refetching", async () => {
  const user = userEvent.setup(); render(<McpResult result={fixture} />);
  await user.click(screen.getByRole("button", { name: "原始数据" }));
  expect(screen.getByRole("button", { name: "原始数据" })).toHaveAttribute("aria-pressed", "true");
  expect(JSON.parse(screen.getByLabelText("原始 MCP 数据").textContent!)).toEqual(fixture);
  await user.click(screen.getByRole("button", { name: "易读视图" }));
  expect(screen.getByText("网络概览")).toBeInTheDocument();
});
it("keeps unknown fields, multiple text blocks and non-text blocks accessible", async () => {
  const result = { isError: false, future: { retained: 1 }, content: [{ type: "text", text: JSON.stringify({ futureMetric: 0, enabled: false }) }, { type: "text", text: "<script>alert('no execution')</script>" }, { type: "image", data: "sample", mimeType: "image/png" }] };
  render(<McpResult result={result} />);
  expect(screen.getByText("futureMetric")).toBeInTheDocument();
  expect(screen.getByText("0")).toBeInTheDocument();
  expect(screen.getByText("否")).toBeInTheDocument();
  expect(screen.getByText("<script>alert('no execution')</script>")).toBeInTheDocument();
  expect(document.querySelector("script")).toBeNull();
  expect(screen.getByText(/此内容类型/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "原始数据" }));
  expect(JSON.parse(screen.getByLabelText("原始 MCP 数据").textContent!)).toEqual(result);
});
it("handles unexpected network shapes, structured content, nulls and empty arrays", () => {
  render(<McpResult result={{ structuredContent: { sections: [{ unexpected: true }], missing: null, items: [] } }} />);
  expect(screen.getByText("unexpected")).toBeInTheDocument();
  expect(screen.getByText("未提供")).toBeInTheDocument();
  expect(screen.getByText("暂无条目")).toBeInTheDocument();
});
