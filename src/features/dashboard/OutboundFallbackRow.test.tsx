import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { SurgeClientContext, type SurgeClientContextValue } from "@/app/surge-client-context";
import type { SurgeClient } from "@/api/surge-client";
import { SurgeError } from "@/api/errors";
import { OutboundFallbackRow } from "./OutboundFallbackRow";

type ProbeResult = { status: number | null; latencyMs: number | null; raw: unknown; error?: unknown };

function clientWith(options: { probe?: ProbeResult; policy?: () => Promise<string> }): SurgeClient {
  const probe: ProbeResult = options.probe ?? { status: 200, latencyMs: 1, raw: { policy: "DIRECT" } };
  return {
    probeEndpoint: vi.fn(async (endpoint: string) =>
      endpoint === "/v1/outbound/global" ? probe : { status: 404, latencyMs: 1, raw: null, error: new SurgeError("unsupported", "404", { status: 404 }) },
    ),
    getMetrics: vi.fn(async () => 'surge_build_info{version="6.11.0",build="12660",system="macOS"} 1\n'),
    getGlobalOutboundPolicy: options.policy ?? vi.fn(async () => "DIRECT"),
  } as unknown as SurgeClient;
}

function renderRow(client: SurgeClient | null) {
  const value: SurgeClientContextValue = {
    client,
    missingKey: false,
    connectionId: client ? "conn-1" : null,
    connection: null,
    demoMode: false,
  };
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SurgeClientContext.Provider value={value}>
        <OutboundFallbackRow />
      </SurgeClientContext.Provider>
    </QueryClientProvider>,
  );
}

describe("OutboundFallbackRow", () => {
  it("shows the fallback policy once the capability probe confirms the endpoint", async () => {
    const client = clientWith({});
    renderRow(client);
    await waitFor(() => expect(screen.getByText("Final 回退")).toBeInTheDocument());
    expect(screen.getByText("DIRECT")).toBeInTheDocument();
    expect(client.getGlobalOutboundPolicy).toHaveBeenCalled();
  });

  it("hides the row and never fetches when the probe says unsupported (no 404 spam)", async () => {
    const client = clientWith({ probe: { status: 404, latencyMs: 1, raw: null, error: new SurgeError("unsupported", "404", { status: 404 }) } });
    const { container } = renderRow(client);
    await waitFor(() => expect(client.probeEndpoint).toHaveBeenCalled());
    // Give any wrongly-enabled query a chance to fire before asserting.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.childElementCount).toBe(0);
    expect(client.getGlobalOutboundPolicy).not.toHaveBeenCalled();
  });

  it("renders nothing when the fetch fails — supplementary info, never an error banner", async () => {
    const client = clientWith({ policy: vi.fn(async () => { throw new SurgeError("parse-error", "boom"); }) });
    const { container } = renderRow(client);
    await waitFor(() => expect(client.getGlobalOutboundPolicy).toHaveBeenCalled());
    expect(container.childElementCount).toBe(0);
  });

  it("renders nothing and never fetches while the capability probe is unsettled", async () => {
    const client = {
      probeEndpoint: vi.fn(() => new Promise<ProbeResult>(() => { /* never settles */ })),
      getGlobalOutboundPolicy: vi.fn(async () => "DIRECT"),
    } as unknown as SurgeClient;
    const { container } = renderRow(client);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.childElementCount).toBe(0);
    expect(client.getGlobalOutboundPolicy).not.toHaveBeenCalled();
  });
});
