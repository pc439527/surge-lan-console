import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { SurgeClientContext } from "@/app/surge-client-context";
import { SurgeError } from "@/api/errors";
import { SurgeClient } from "@/api/surge-client";
import fixture from "@/api/fixtures/surge-mac611-redacted.json";
import { parseGatewayDevices } from "@/api/mac";
import { MacControls } from "./MacControls";
import { MacProfiles } from "./MacProfiles";
import { GatewayDevicesPage } from "./GatewayDevicesPage";

// jsdom has no canvas — stub the ECharts bucket chart like the Traffic page tests do.
vi.mock("./DeviceByteStatChart", () => ({
  DeviceByteStatChart: () => <div data-testid="device-byte-stat-chart" />,
}));

function fake() {
  return { getMacFeature: vi.fn().mockResolvedValue({ enabled: true }), setMacFeature: vi.fn().mockResolvedValue(undefined),
    getProfiles: vi.fn().mockResolvedValue(["Test.conf", "Backup.conf"]), checkProfile: vi.fn().mockResolvedValue(undefined), switchProfile: vi.fn().mockResolvedValue(undefined),
    getGatewayDevices: vi.fn().mockResolvedValue(parseGatewayDevices(fixture.devices)), updateGatewayDevice: vi.fn().mockResolvedValue(undefined), resetMacCapabilities: vi.fn() };
}
function wrapper(client: ReturnType<typeof fake>, children: React.ReactNode, id = "c1", platform?: "ios" | "tvos") {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><SurgeClientContext.Provider value={{ client: client as unknown as SurgeClient, connectionId: id, connection: platform ? { id, name: id, protocol: "http", host: "192.0.2.1", port: 6171, hasApiKey: true, platform } : null, demoMode: true, missingKey: false }}>{children}</SurgeClientContext.Provider></QueryClientProvider>;
}
describe("Mac management", () => {
  it("confirms takeover shutdown and re-reads after a successful write", async () => {
    const c = fake(); const user = userEvent.setup(); render(wrapper(c, <MacControls />));
    await user.click(await screen.findByRole("button", { name: "关闭系统代理" }));
    expect(c.setMacFeature).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认关闭" }));
    await waitFor(() => expect(c.setMacFeature).toHaveBeenCalledWith("systemProxy", false));
    await waitFor(() => expect(c.getMacFeature.mock.calls.filter(([f]) => f === "systemProxy")).toHaveLength(2));
  });
  it.each(["ios", "tvos"] as const)("does not request Mac UI reads on selected %s", (platform) => {
    const c = fake(); render(wrapper(c, <><MacControls /><MacProfiles /><GatewayDevicesPage /></>, "c1", platform));
    expect(c.getMacFeature).not.toHaveBeenCalled(); expect(c.getProfiles).not.toHaveBeenCalled(); expect(c.getGatewayDevices).not.toHaveBeenCalled();
  });
  it("keeps unsupported reads quiet until explicit rediscovery", async () => {
    const c = fake(); c.getProfiles.mockRejectedValue(new SurgeError("unsupported", "Unavailable"));
    render(wrapper(c, <MacProfiles />)); await screen.findByText("当前 Surge 平台不支持该接口");
    expect(c.getProfiles).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "重新检测配置列表" }));
    await waitFor(() => expect(c.getProfiles).toHaveBeenCalledTimes(2)); expect(c.resetMacCapabilities).toHaveBeenCalled();
  });
  it("blocks switch after failed validation and preserves the selected profile", async () => {
    const c = fake(); c.checkProfile.mockRejectedValue(new SurgeError("api", "配置无效"));
    const user = userEvent.setup(); render(wrapper(c, <MacProfiles />));
    await user.selectOptions(await screen.findByRole("combobox", { name: "目标配置" }), "Backup.conf");
    await user.click(screen.getByRole("button", { name: "切换配置" })); await user.click(screen.getByRole("button", { name: "确认切换" }));
    await screen.findAllByText("配置无效"); expect(c.switchProfile).not.toHaveBeenCalled();
    expect(screen.getByRole("combobox", { hidden: true })).toHaveValue("Backup.conf");
  });
  it("checks before switching", async () => {
    const c = fake(); const user = userEvent.setup(); render(wrapper(c, <MacProfiles />));
    await user.selectOptions(await screen.findByRole("combobox"), "Backup.conf");
    await user.click(screen.getByRole("button", { name: "切换配置" })); await user.click(screen.getByRole("button", { name: "确认切换" }));
    await waitFor(() => expect(c.switchProfile).toHaveBeenCalledWith("Backup.conf"));
    expect(c.checkProfile.mock.invocationCallOrder[0]).toBeLessThan(c.switchProfile.mock.invocationCallOrder[0]);
  });
  it("requires confirmation for device takeover and preserves edits on failure", async () => {
    const c = fake(); c.updateGatewayDevice.mockRejectedValue(new SurgeError("connection", "设备暂时不可达"));
    const user = userEvent.setup(); render(wrapper(c, <GatewayDevicesPage />));
    await user.click((await screen.findAllByRole("button", { name: "编辑 Test Device" }))[0]);
    const dialog = within(screen.getByRole("dialog"));
    await user.selectOptions(dialog.getByRole("combobox", { name: "接管设置" }), "true");
    await user.click(dialog.getByRole("button", { name: "保存更改" })); expect(c.updateGatewayDevice).not.toHaveBeenCalled();
    await user.click(dialog.getByRole("button", { name: "确认保存" }));
    await dialog.findByText("设备暂时不可达"); expect(dialog.getByRole("combobox", { name: "接管设置" })).toHaveValue("true");
    expect(c.updateGatewayDevice).toHaveBeenCalledWith({ physicalAddress: "02:00:00:00:00:01", shouldHandledBySurge: true });
  });
  it("drops the open editor when the active connection changes", async () => {
    const c = fake(); const user = userEvent.setup(); const view = render(wrapper(c, <GatewayDevicesPage />));
    await user.click((await screen.findAllByRole("button", { name: "编辑 Test Device" }))[0]); expect(screen.getByRole("dialog")).toBeInTheDocument();
    view.rerender(wrapper(c, <GatewayDevicesPage />, "c2")); expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("opens the B2 detail drawer with byte buckets, top host and status rows", async () => {
    const c = fake(); const user = userEvent.setup(); render(wrapper(c, <GatewayDevicesPage />));
    await user.click((await screen.findAllByRole("button", { name: "详情 Test Device" }))[0]);
    const drawer = within(screen.getByRole("dialog"));
    expect(drawer.getByText("流量分段")).toBeInTheDocument();
    expect(drawer.getByTestId("device-byte-stat-chart")).toBeInTheDocument();
    // Fixture capture: every bucket is zero; ten rows × in/out.
    expect(drawer.getAllByText("0.00 B")).toHaveLength(20);
    expect(drawer.getByText("5分钟")).toBeInTheDocument();
    expect(drawer.getByText("总计")).toBeInTheDocument();
    expect(drawer.getByText("example.com")).toBeInTheDocument();
    expect(drawer.getAllByText("离线")).toHaveLength(2); // TCP + proxy flags are false
    const connections = drawer.getByText("总连接数").closest("div")!;
    expect(connections.textContent).toBe("总连接数0");
    // dhcpLastSeenTimestamp 0 means "no data" → —
    const dhcp = drawer.getByText("最近 DHCP 活跃").closest("div")!;
    expect(dhcp.textContent).toBe("最近 DHCP 活跃—");
  });
  it("shows — fallbacks when a device omits the extended stats", async () => {
    const c = fake();
    c.getGatewayDevices.mockResolvedValue(parseGatewayDevices({ devices: [{ physicalAddress: "02:00:00:00:00:02", identifier: "dev-min", name: "Minimal", displayIPAddress: "192.0.2.11", dhcpGatewayEnabled: false }] }));
    const user = userEvent.setup(); render(wrapper(c, <GatewayDevicesPage />));
    await user.click((await screen.findAllByRole("button", { name: "详情 Minimal" }))[0]);
    const drawer = within(screen.getByRole("dialog"));
    expect(drawer.getByText("暂无流量分段数据")).toBeInTheDocument();
    expect(drawer.queryByTestId("device-byte-stat-chart")).not.toBeInTheDocument();
    expect(drawer.getByText("总连接数").closest("div")!.textContent).toBe("总连接数—");
    expect(drawer.getByText("TCP 连接").closest("div")!.textContent).toBe("TCP 连接—");
    expect(drawer.getByText("代理连接").closest("div")!.textContent).toBe("代理连接—");
    expect(drawer.getByText("最近 DHCP 活跃").closest("div")!.textContent).toBe("最近 DHCP 活跃—");
    expect(drawer.queryByText("example.com")).not.toBeInTheDocument();
  });
});

it("keeps controls disabled while a write is pending", async () => {
  const c = fake(); let finish!: () => void;
  c.setMacFeature.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  const user = userEvent.setup(); render(wrapper(c, <MacControls />));
  await user.click(await screen.findByRole("button", { name: "关闭系统代理" }));
  await user.click(screen.getByRole("button", { name: "确认关闭" }));
  expect(screen.getByRole("button", { name: "确认关闭" })).toBeDisabled();
  expect(c.setMacFeature).toHaveBeenCalledTimes(1); finish();
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
});
it("does not replay a failed switch and retains the target for explicit retry", async () => {
  const c = fake(); c.switchProfile.mockRejectedValue(new SurgeError("connection", "切换响应超时"));
  const user = userEvent.setup(); render(wrapper(c, <MacProfiles />));
  await user.selectOptions(await screen.findByRole("combobox"), "Backup.conf");
  await user.click(screen.getByRole("button", { name: "切换配置" })); await user.click(screen.getByRole("button", { name: "确认切换" }));
  await screen.findAllByText("切换响应超时"); expect(c.switchProfile).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("combobox", { hidden: true })).toHaveValue("Backup.conf");
});
it("saving a name leaves the unknown desired takeover setting unchanged", async () => {
  const c = fake(); const user = userEvent.setup(); render(wrapper(c, <GatewayDevicesPage />));
  await user.click((await screen.findAllByRole("button", { name: "编辑 Test Device" }))[0]);
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getByRole("combobox", { name: "接管设置" })).toHaveValue("unchanged");
  await user.clear(dialog.getByRole("textbox", { name: "设备名称" }));
  await user.type(dialog.getByRole("textbox", { name: "设备名称" }), "Renamed");
  await user.click(dialog.getByRole("button", { name: "保存更改" }));
  await waitFor(() => expect(c.updateGatewayDevice).toHaveBeenCalledWith({ physicalAddress: "02:00:00:00:00:01", name: "Renamed" }));
});
