import { describe, expect, it } from "vitest";
import networkFixture from "@/api/fixtures/mcp-network-summary-redacted.json";
import { parseNetworkEnvironment } from "./network-environment";

const payload = JSON.parse(networkFixture.content[0]!.text) as Record<string, unknown>;

describe("parseNetworkEnvironment (MCP get_network_summary)", () => {
  it("extracts the documented fields from the redacted fixture", () => {
    const env = parseNetworkEnvironment(networkFixture);
    expect(env).not.toBeNull();
    expect(env!.ssid).toBe("Example Wi-Fi");
    expect(env!.natType).toBe("不适用");
    expect(env!.externalIp).toBe("不适用");
    expect(env!.downloadBandwidth).toBe("不适用");
    expect(env!.uploadBandwidth).toBe("不适用");
    expect(env!.encryptedDns).toBe("https://dns.example/dns-query");
    expect(env!.encryptedDnsEnabled).toBe(true);
  });

  it("reads structuredContent when the host provides it directly", () => {
    const env = parseNetworkEnvironment({ structuredContent: payload });
    expect(env!.ssid).toBe("Example Wi-Fi");
  });

  it("falls back to network.ssid when no SSID line exists", () => {
    const env = parseNetworkEnvironment({
      content: [{ type: "text", text: JSON.stringify({ sections: [], network: { ssid: "Backup SSID" } }) }],
    });
    expect(env!.ssid).toBe("Backup SSID");
  });

  it("maps the encrypted-dns flag when no server line exists", () => {
    const env = parseNetworkEnvironment({
      content: [{ type: "text", text: JSON.stringify({ sections: [], network: { "encrypted-dns": 0 } }) }],
    });
    expect(env!.encryptedDns).toBeNull();
    expect(env!.encryptedDnsEnabled).toBe(false);
  });

  it("keeps the first occurrence when sections repeat a title", () => {
    const env = parseNetworkEnvironment({
      content: [{
        type: "text",
        text: JSON.stringify({
          sections: [
            { section: "Wi-Fi", lines: [{ title: "SSID", content: "First" }, { title: "SSID", content: "Second" }] },
          ],
        }),
      }],
    });
    expect(env!.ssid).toBe("First");
  });

  it("returns null for tool-level failures and unrecognizable payloads", () => {
    expect(parseNetworkEnvironment({ isError: true, content: networkFixture.content })).toBeNull();
    expect(parseNetworkEnvironment({ content: [{ type: "text", text: "not json" }] })).toBeNull();
    expect(parseNetworkEnvironment({ content: [{ type: "text", text: JSON.stringify({ foo: 1 }) }] })).toBeNull();
    expect(parseNetworkEnvironment({})).toBeNull();
  });

  it("returns null when every field is absent — the card stays hidden", () => {
    const env = parseNetworkEnvironment({
      content: [{ type: "text", text: JSON.stringify({ sections: [], network: {} }) }],
    });
    expect(env).toBeNull();
  });
});
