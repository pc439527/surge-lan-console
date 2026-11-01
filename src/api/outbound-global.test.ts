import { describe, expect, it } from "vitest";
import { globalOutboundSchema, parseOrThrow } from "./schemas";

describe("globalOutboundSchema (raw GET /v1/outbound/global)", () => {
  it("parses the documented payload", () => {
    const parsed = globalOutboundSchema.parse({ policy: "DIRECT" });
    expect(parsed.policy).toBe("DIRECT");
  });

  it("keeps unmodelled platform fields via passthrough (build drift safety)", () => {
    const parsed = globalOutboundSchema.parse({ policy: "Proxy", extra: { future: true } });
    expect(parsed.policy).toBe("Proxy");
    expect((parsed as { extra?: unknown }).extra).toEqual({ future: true });
  });

  it("keeps an empty policy string parseable — the display layer hides it", () => {
    expect(globalOutboundSchema.parse({ policy: "" }).policy).toBe("");
  });

  it("rejects a missing policy through parseOrThrow as parse-error (never a default)", () => {
    expect(() => parseOrThrow(globalOutboundSchema, {}, "/v1/outbound/global")).toThrowError(/parse-error|无法识别/);
  });

  it("rejects non-string policy values", () => {
    expect(() => parseOrThrow(globalOutboundSchema, { policy: 42 }, "/v1/outbound/global")).toThrowError(/policy/);
  });
});
