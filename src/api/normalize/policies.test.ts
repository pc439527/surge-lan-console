import { describe, it, expect } from "vitest";
import fixture from "../fixtures/surge-ios6-redacted.json";
import { normalizePolicies } from "./policies";

describe("Surge 5/6 policy inventory", () => {
  it("preserves the redacted real iOS 6 external identifiers and groups", () => {
    const result = normalizePolicies(fixture.policies);
    expect(result["external-policies"]).toEqual(fixture.policies["external-policies"]);
    expect(result.proxies).toEqual(fixture.policies.proxies);
  });
  it("keeps legacy payloads without inventing external support", () => {
    expect(normalizePolicies({ proxies: ["Local"], "policy-groups": ["Proxy"] })).toEqual({ proxies: ["Local"], "policy-groups": ["Proxy"] });
  });
  it("retains same-name nodes with distinct external identities", () => {
    const a = { name: "Same", group: "Group", identifier: "POLICY::one" };
    const b = { ...a, identifier: "POLICY::two" };
    expect(normalizePolicies({ proxies: [], "policy-groups": [], "external-policies": [a, b, a] })["external-policies"]).toEqual([a, b]);
  });
  it("rejects malformed external records instead of hiding them", () => {
    expect(() => normalizePolicies({ proxies: [], "policy-groups": [], "external-policies": [{ name: "Missing identity" }] })).toThrow();
  });
});
