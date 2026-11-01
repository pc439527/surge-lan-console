import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import type { CapabilityReport } from "@/api/capability";
import { CapabilityNotice } from "./CapabilityNotice";
import { useCapabilitiesQuery } from "./capability";

vi.mock("./capability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./capability")>()),
  useCapabilitiesQuery: vi.fn(),
}));

const mockCapabilities = vi.mocked(useCapabilitiesQuery);

function report(overrides: Partial<CapabilityReport>): CapabilityReport {
  return {
    platform: "macos",
    platformDetected: true,
    probes: {},
    features: { traffic: "supported", requests: "supported", policies: "supported", dns: "supported", rules: "supported", modules: "unsupported", scripts: "supported", events: "supported" },
    latencyMs: null,
    probedAt: 0,
    ...overrides,
  };
}

function renderNotice() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <CapabilityNotice feature="modules" api="/v1/modules" />
    </QueryClientProvider>,
  );
}

describe("CapabilityNotice", () => {
  it("explains a confirmed unsupported feature", () => {
    mockCapabilities.mockReturnValue({ data: report({}), isPending: false } as ReturnType<typeof useCapabilitiesQuery>);
    renderNotice();
    expect(screen.getByText(/未开放 Modules API/)).toBeInTheDocument();
  });

  it("adds the version hint only when the descriptor minimum exceeds the known device build", () => {
    // Current feature descriptors declare no minimums — no claim may appear.
    mockCapabilities.mockReturnValue({
      data: report({ buildInfo: { platform: "macos", version: "1.0.0", build: "100" } }),
      isPending: false,
    } as ReturnType<typeof useCapabilitiesQuery>);
    renderNotice();
    expect(screen.queryByText(/需要 Surge ≥/)).not.toBeInTheDocument();
  });

  it("renders nothing while unprobed or not confirmed unsupported", () => {
    mockCapabilities.mockReturnValue({ data: undefined, isPending: true } as ReturnType<typeof useCapabilitiesQuery>);
    const { container } = renderNotice();
    expect(container.childElementCount).toBe(0);
  });
});
