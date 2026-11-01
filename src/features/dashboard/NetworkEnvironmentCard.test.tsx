import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import networkFixture from "@/api/fixtures/mcp-network-summary-redacted.json";
import { CoreApiError } from "@/lib/core-api";
import { SurgeClientContext, type SurgeClientContextValue } from "@/app/surge-client-context";
import type { SurgeClient } from "@/api/surge-client";
import { NetworkEnvironmentCard } from "./NetworkEnvironmentCard";

function renderCard(client: SurgeClient | null, connectionId: string | null = "conn-1", demoMode = false) {
  const value: SurgeClientContextValue = { client, missingKey: false, connectionId, connection: null, demoMode };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SurgeClientContext.Provider value={value}>
        <NetworkEnvironmentCard />
      </SurgeClientContext.Provider>
    </QueryClientProvider>,
  );
}

function clientWith(callMcp: () => Promise<{ result: Record<string, unknown> }>): SurgeClient {
  return { callMcp: vi.fn(callMcp) } as unknown as SurgeClient;
}

describe("NetworkEnvironmentCard", () => {
  it("renders the network summary fields for a supported tool call", async () => {
    const client = clientWith(async () => ({ result: networkFixture }));
    renderCard(client);
    expect(await screen.findByText("Example Wi-Fi")).toBeInTheDocument();
    expect(screen.getByText("NAT 类型")).toBeInTheDocument();
    expect(screen.getByText("加密 DNS")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /刷新/ })).toBeEnabled();
  });

  it("re-calls the MCP tool when the manual refresh button is used", async () => {
    const client = clientWith(async () => ({ result: networkFixture }));
    const user = userEvent.setup();
    renderCard(client);
    expect(await screen.findByText("Example Wi-Fi")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /刷新/ }));
    await waitFor(() => expect(client.callMcp).toHaveBeenCalledTimes(2));
  });

  it("renders nothing when the tool is unsupported / unauthorized (no error banner)", async () => {
    const client = clientWith(async () => {
      throw new CoreApiError("mcp_unsupported", 409, "当前设备不支持 MCP。");
    });
    const { container } = renderCard(client);
    // Skeleton shows while pending, then the card disappears entirely.
    await waitFor(() => expect(container.childElementCount).toBe(0));
    expect(screen.queryByText("网络环境")).not.toBeInTheDocument();
  });

  it("renders nothing on generic failures or an unrecognizable payload", async () => {
    const client = clientWith(async () => ({ result: { content: [{ type: "text", text: "garbage" }] } }));
    const { container } = renderCard(client);
    await waitFor(() => expect(container.childElementCount).toBe(0));
  });

  it("stays hidden in demo mode and without a connection — no MCP attempt", () => {
    const client = clientWith(async () => ({ result: networkFixture }));
    const demo = renderCard(client, null, true);
    expect(demo.container.childElementCount).toBe(0);
    expect(client.callMcp).not.toHaveBeenCalled();
    demo.unmount();
    const noConnection = renderCard(client, null);
    expect(noConnection.container.childElementCount).toBe(0);
    expect(client.callMcp).not.toHaveBeenCalled();
  });
});
