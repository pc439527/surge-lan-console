import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fixture from "./fixtures/surge-mac611-redacted.json";
import { SurgeClient } from "./surge-client";
import { MAC_ENDPOINTS, parseGatewayDevices, parseMacProfiles, parseSurgeBuildInfo } from "./mac";
import { devicePatch } from "@/features/mac/device-edit";
import { probeCapabilities } from "./capability";

let mock: MockAdapter;
const makeClient = () => new SurgeClient({ protocol: "http", host: "192.0.2.1", port: 6171, apiKey: "test", proxyBaseUrl: "http://console.local:8080/api/surge/conn-1" });
beforeEach(() => { mock = new MockAdapter(axios); });
afterEach(() => mock.restore());
describe("Mac raw contracts", () => {
  it("parses the redacted Mac 6.11 capture without losing unknown fields", () => {
    expect(parseMacProfiles(fixture.profiles)).toEqual(["Test.conf", "Backup.conf"]);
    expect(parseGatewayDevices(fixture.devices)[0]).toMatchObject({ dhcpGatewayEnabled: false, physicalAddress: "02:00:00:00:00:01", dhcpDisableUDPFastPath: false });
    expect(parseGatewayDevices({ devices: [] })).toEqual([]);
  });
  it("parses the B2 extended device stats as numbers (fixture-driven)", () => {
    const device = parseGatewayDevices(fixture.devices)[0];
    expect(device.inBytesStat).toEqual({ m5: 0, m15: 0, m60: 0, h6: 0, h12: 0, h24: 0, today: 0, thisMonth: 0, lastMonth: 0, total: 0 });
    expect(device.outBytesStat?.total).toBe(0);
    expect(device.totalConnections).toBe(0);
    expect(device.currentSpeed).toBe(0);
    expect(device.topHostBySingleConnectionTraffic).toBe("example.com");
    expect(device.hasTCPConnection).toBe(false);
    expect(device.hasProxyConnection).toBe(false);
    expect(device.dhcpLastSeenTimestamp).toBe(0);
  });
  it("tolerates devices without the extended stats (older builds)", () => {
    const [device] = parseGatewayDevices({ devices: [{ physicalAddress: "02:00:00:00:00:02", identifier: "d", name: "n", displayIPAddress: "192.0.2.9", dhcpGatewayEnabled: true }] });
    expect(device.inBytesStat).toBeUndefined();
    expect(device.outBytesStat).toBeUndefined();
    expect(device.totalConnections).toBeUndefined();
    expect(device.hasTCPConnection).toBeUndefined();
    expect(device.topHostBySingleConnectionTraffic).toBeUndefined();
  });
  it("tolerates offline/saved devices with omitted or null displayIPAddress and optional fields", () => {
    const devices = parseGatewayDevices({
      devices: [
        { identifier: "offline-1", physicalAddress: "02:00:00:00:00:09", name: "Offline Mac", dhcpGatewayEnabled: true },
        { identifier: "offline-2", physicalAddress: null, name: null, displayIPAddress: null, dhcpGatewayEnabled: null, vendor: null, dhcpDevice: null },
      ],
    });
    expect(devices[0]).toMatchObject({ identifier: "offline-1", displayIPAddress: "", name: "Offline Mac", dhcpGatewayEnabled: true });
    expect(devices[1]).toMatchObject({ identifier: "offline-2", physicalAddress: "", name: "", displayIPAddress: "", dhcpGatewayEnabled: false });
  });
  it("rejects wrong stat types and truncated byte buckets instead of guessing", () => {
    const base = { physicalAddress: "02:00:00:00:00:02", identifier: "d", name: "n", displayIPAddress: "192.0.2.9", dhcpGatewayEnabled: true };
    expect(() => parseGatewayDevices({ devices: [{ ...base, inBytesStat: { m5: "12" } }] })).toThrow(expect.objectContaining({ kind: "parse-error" }));
    expect(() => parseGatewayDevices({ devices: [{ ...base, inBytesStat: { m5: 1, m15: 0, m60: 0, h6: 0, h12: 0, h24: 0, today: 0, thisMonth: 0, lastMonth: 0 } }] })).toThrow(expect.objectContaining({ kind: "parse-error" }));
    expect(() => parseGatewayDevices({ devices: [{ ...base, hasTCPConnection: "yes" }] })).toThrow(expect.objectContaining({ kind: "parse-error" }));
    expect(() => parseGatewayDevices({ devices: [{ ...base, dhcpLastSeenTimestamp: -5 }] })).toThrow(expect.objectContaining({ kind: "parse-error" }));
  });
  it.each([{}, { devices: {} }, { devices: [{}] }])("rejects unknown device shape %j instead of showing empty", (raw) => {
    expect(() => parseGatewayDevices(raw)).toThrow(expect.objectContaining({ kind: "parse-error" }));
  });
  it("requires the captured profiles wrapper", () => {
    expect(() => parseMacProfiles([])).toThrow(expect.objectContaining({ kind: "parse-error" }));
  });
  it("maps the read-side takeover flag to only the documented changed write field", () => {
    const d = parseGatewayDevices(fixture.devices)[0];
    expect(devicePatch(d, { name: d.name, address: d.displayIPAddress, handled: true })).toEqual({ physicalAddress: d.physicalAddress, shouldHandledBySurge: true });
    expect(devicePatch(d, { name: "New", address: d.displayIPAddress })).toEqual({ physicalAddress: d.physicalAddress, name: "New" });
    expect(() => devicePatch(d, { name: d.name, address: "bad", handled: false })).toThrow();
  });
  it("reads build info without inferring the platform from API support", async () => {
    const text = 'surge_build_info{version="6.11.0",build="12660",system="macOS"} 1';
    expect(parseSurgeBuildInfo(text)).toEqual({ version: "6.11.0", build: "12660", platform: "macos" });
    expect(parseSurgeBuildInfo("# no build info")).toBeUndefined();
    mock.onGet("/v1/metrics").reply(200, text); mock.onGet().reply(404, {});
    expect((await probeCapabilities(makeClient())).platform).toBe("macos");
    expect((await probeCapabilities(makeClient(), "tvos")).platform).toBe("tvos");
  });
});
describe("Mac operations", () => {
  it("reads and writes exact toggle bodies", async () => {
    mock.onGet(MAC_ENDPOINTS.systemProxy).reply(200, { enabled: true });
    mock.onPost(MAC_ENDPOINTS.systemProxy).reply(200, {});
    const client = makeClient(); expect(await client.getMacFeature("systemProxy")).toEqual({ enabled: true });
    await client.setMacFeature("systemProxy", false);
    expect(JSON.parse(mock.history.post[0].data)).toEqual({ enabled: false });
  });
  it("validates configuration check responses and does not switch on check failure", async () => {
    const client = makeClient();
    mock.onPost(MAC_ENDPOINTS.checkProfile).reply(200, { error: "Invalid rule" });
    await expect(client.checkProfile("Test.conf")).rejects.toMatchObject({ kind: "api" });
    expect(mock.history.post).toHaveLength(1);
    mock.onPost(MAC_ENDPOINTS.checkProfile).reply(200, {});
    await expect(client.checkProfile("Test.conf")).rejects.toMatchObject({ kind: "parse-error" });
  });
  it("writes a partial device patch without fields from the raw device", async () => {
    mock.onPost(MAC_ENDPOINTS.devices).reply(200, {});
    await makeClient().updateGatewayDevice({ physicalAddress: "02:00:00:00:00:01", name: "New" });
    expect(JSON.parse(mock.history.post[0].data)).toEqual({ physicalAddress: "02:00:00:00:00:01", name: "New" });
  });
  it("suppresses repeated unsupported reads per client and permits explicit rediscovery", async () => {
    mock.onGet(MAC_ENDPOINTS.devices).reply(404, {});
    const client = makeClient();
    await expect(client.getGatewayDevices()).rejects.toMatchObject({ kind: "unsupported" });
    await expect(client.getGatewayDevices()).rejects.toMatchObject({ kind: "unsupported" });
    expect(mock.history.get).toHaveLength(1);
    await expect(makeClient().getGatewayDevices()).rejects.toMatchObject({ kind: "unsupported" });
    expect(mock.history.get).toHaveLength(2);
    client.resetMacCapabilities(); mock.onGet(MAC_ENDPOINTS.devices).reply(200, fixture.devices);
    expect(await client.getGatewayDevices()).toHaveLength(1);
  });
  it("does not replay failed writes or keep retrying an unsupported write", async () => {
    mock.onPost(MAC_ENDPOINTS.switchProfile).reply(404, {}); const client = makeClient();
    await expect(client.switchProfile("Test.conf")).rejects.toMatchObject({ kind: "unsupported" });
    await expect(client.switchProfile("Test.conf")).rejects.toMatchObject({ kind: "unsupported" });
    expect(mock.history.post).toHaveLength(1);
  });
  it.each([401, 500])("does not turn HTTP %s into an unsupported cache", async (status) => {
    mock.onGet(MAC_ENDPOINTS.devices).reply(status, {}); const client = makeClient();
    await expect(client.getGatewayDevices()).rejects.toBeDefined();
    await expect(client.getGatewayDevices()).rejects.toBeDefined(); expect(mock.history.get).toHaveLength(2);
  });
});
