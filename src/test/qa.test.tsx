import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SurgeClient } from "@/api/surge-client";
import { SurgeClientContext } from "@/app/surge-client-context";
import { ConnectionsPage } from "@/features/connection/ConnectionsPage";
import { DnsPage } from "@/features/dns/DnsPage";
import { OutboundModeControl } from "@/features/dashboard/OutboundModeControl";
import { useConnectionStore } from "@/stores/connection-store";
import { usePreferencesStore } from "@/stores/preferences-store";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderWithClient(ui: React.ReactNode, client: SurgeClient | null = null) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <SurgeClientContext.Provider
        value={{ client, missingKey: false, connectionId: null, connection: null, demoMode: false }}
      >
        {ui}
      </SurgeClientContext.Provider>
    </QueryClientProvider>,
  );
}

describe("QA scenarios", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    useConnectionStore.setState({ connections: [], activeConnectionId: null });
    usePreferencesStore.setState({ appearance: "system", demoMode: false });
  });

  it("QA-1: connection without a vaulted key surfaces a configuration error on test", async () => {
    // Phase 12+: the browser holds no key; Core Vault owns it. A connection
    // without a vaulted key surfaces a friendly message instead of a request.
    useConnectionStore.setState({
      connections: [{ id: "c1", name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, hasApiKey: false }],
      activeConnectionId: null,
    });

    const user = userEvent.setup();
    renderWithClient(<ConnectionsPage />);
    await user.click(screen.getByRole("button", { name: /测试连接/i }));
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalled();
    });
  });

  it("QA-2: DNS flush requires confirmation before clearing", async () => {
    const client = {
      getDnsCache: vi.fn().mockResolvedValue({
        local: [],
        dnsCache: [{ domain: "api.github.com", data: ["192.0.2.6"], server: "system", path: "", timeCost: 42, expiresTime: Date.now() + 42_000 }],
      }),
      flushDns: vi.fn().mockResolvedValue(undefined),
    } as unknown as SurgeClient;

    const user = userEvent.setup();
    renderWithClient(<DnsPage />, client);

    // The confirm dialog must exist before the flush call happens
    await user.click(screen.getByRole("button", { name: /清除缓存/i }));
    expect(screen.getByText("清除 DNS 缓存？")).toBeInTheDocument();
    expect(client.flushDns).not.toHaveBeenCalled();

    // Cancel does not flush
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(client.flushDns).not.toHaveBeenCalled();
  });

  it("QA-3: switching outbound mode calls client.setOutboundMode with the chosen mode", async () => {
    const client = {
      getOutboundMode: vi.fn().mockResolvedValue("rule"),
      setOutboundMode: vi.fn().mockResolvedValue(undefined),
    } as unknown as SurgeClient;

    const user = userEvent.setup();
    renderWithClient(<OutboundModeControl />, client);

    // Open the mode dialog from the trigger showing the current mode.
    await user.click(screen.getByRole("button", { name: "rule" }));
    await user.click(screen.getByRole("button", { name: /Proxy（代理）/ }));

    await vi.waitFor(() => {
      expect(client.setOutboundMode).toHaveBeenCalledWith("proxy");
      expect(toast.success).toHaveBeenCalledWith("出站模式 → proxy");
    });
  });

  it("QA-4: light/dark/system appearance cycles", () => {
    const set = usePreferencesStore.getState().setAppearance;
    set("dark");
    expect(usePreferencesStore.getState().appearance).toBe("dark");
    set("light");
    expect(usePreferencesStore.getState().appearance).toBe("light");
    set("system");
    expect(usePreferencesStore.getState().appearance).toBe("system");
  });

  it("QA-5: browser keeps only the active id — metadata and keys live in Core", () => {
    // Phase 12+: SQLite is the source of truth. The browser persists the
    // active connection id (non-sensitive UI pref) and nothing else.
    useConnectionStore.setState({
      connections: [{ id: "c1", name: "Apple TV", protocol: "http", host: "192.168.50.10", port: 6171, hasApiKey: true }],
      activeConnectionId: null,
    });
    useConnectionStore.getState().setActiveConnection("c1");
    expect(localStorage.getItem("surge-lan-console.active-connection")).toBe("c1");
    expect(localStorage.getItem("surge-lan-console.connections")).toBeNull();
    expect(localStorage.getItem("surge-lan-console.key.local.c1")).toBeNull();
    expect(sessionStorage.getItem("surge-lan-console.key.session.c1")).toBeNull();
  });
});
