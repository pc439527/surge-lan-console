import { z } from "zod";
import { parseOrThrow } from "../schemas";
import type { Policies } from "../types";

export const policiesSchema = z.object({
  "policy-groups": z.array(z.string()),
  proxies: z.array(z.string()),
  "external-policies": z.array(z.object({ name: z.string(), group: z.string(), identifier: z.string() })).optional(),
});
export function normalizePolicies(raw: unknown): Policies {
  const parsed = parseOrThrow(policiesSchema, raw, "/v1/policies");
  const external = parsed["external-policies"];
  return {
    "policy-groups": [...new Set(parsed["policy-groups"])],
    proxies: [...new Set(parsed.proxies)],
    ...(external ? { "external-policies": [...new Map(external.map((policy) => [JSON.stringify([policy.group, policy.identifier]), policy])).values()] } : {}),
  };
}
