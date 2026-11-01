import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { formatBytes } from "@/lib/format";
import { aggregateConnectorStats } from "./connector-stats";
import { TrafficStatsTable, type TrafficStatsRow } from "./TrafficStatsTable";

const ROWS: TrafficStatsRow[] = [
  {
    name: "pdp_ip0",
    out: 1_000_000_000,
    in: 5_000_000_000,
    outCurrentSpeed: 1_000,
    inCurrentSpeed: 2_000,
    outMaxSpeed: 500_000,
    inMaxSpeed: 6_000_000,
  },
  {
    name: "en0",
    out: 0,
    in: 2_000,
    outCurrentSpeed: 0,
    inCurrentSpeed: 0,
    outMaxSpeed: 0,
    inMaxSpeed: 0,
  },
  {
    name: "utun3",
    out: 500,
    in: 800,
    outCurrentSpeed: 10,
    inCurrentSpeed: 20,
    outMaxSpeed: 30,
    inMaxSpeed: 40,
  },
];

const LONG_NAME = "Test Proxy 03-extra-long-connector-name-for-ellipsis";
const LONG_NAME_ROW: TrafficStatsRow = {
  name: LONG_NAME,
  out: 100,
  in: 200,
  outCurrentSpeed: 1,
  inCurrentSpeed: 2,
  outMaxSpeed: 3,
  inMaxSpeed: 4,
};

/** The component renders a mobile card list and a desktop table; queries
 *  against the table keep these assertions focused on the tabular view. */
function getTable() {
  return within(screen.getByRole("table"));
}

describe("TrafficStatsTable", () => {
  it("renders name, upload, download and total columns", () => {
    render(<TrafficStatsTable kind="connector" rows={ROWS} emptyMessage="无数据" />);
    const table = getTable();
    expect(table.getByText("pdp_ip0")).toBeInTheDocument();
    expect(table.getByText("en0")).toBeInTheDocument();
    expect(table.getByText(formatBytes(1_000_000_000))).toBeInTheDocument(); // 上传
    expect(table.getByText(formatBytes(5_000_000_000))).toBeInTheDocument(); // 下载
    expect(table.getByText(formatBytes(5_000_000_000 + 1_000_000_000))).toBeInTheDocument(); // 总计
  });

  it("defaults to total (in + out) descending", () => {
    render(<TrafficStatsTable kind="interface" rows={ROWS} emptyMessage="无数据" />);
    const rows = screen.getAllByRole("row");
    // row[0] = header; rows[1..] follow the default total DESC order.
    const order = rows.slice(1).map((row) => within(row).getAllByText(/./)[0].textContent);
    expect(order[0]).toBe("pdp_ip0"); // 6 GB
    expect(order[1]).toBe("en0"); // 2000 B
    expect(order[2]).toBe("utun3"); // 1300 B
  });

  it("sorts by name ascending when the 名称 header is clicked, then desc", async () => {
    const user = userEvent.setup();
    render(<TrafficStatsTable kind="interface" rows={ROWS} emptyMessage="无数据" />);
    const nameHeader = screen.getByRole("button", { name: /名称/ });
    await user.click(nameHeader);
    let order = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByText(/./)[0].textContent);
    expect(order).toEqual(["en0", "pdp_ip0", "utun3"]);
    await user.click(nameHeader);
    order = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByText(/./)[0].textContent);
    expect(order).toEqual(["utun3", "pdp_ip0", "en0"]);
  });

  it("renders current and max speed as arrow + bytes/s pairs", () => {
    render(<TrafficStatsTable kind="connector" rows={ROWS} emptyMessage="无数据" />);
    const table = getTable();
    // pdp_ip0 current speed: ↑ 1000 B/s (upload loc), ↓ 2 KB/s
    expect(table.getByText("↑ " + formatBytes(1_000) + "/s")).toBeInTheDocument();
    expect(table.getByText("↓ " + formatBytes(2_000) + "/s")).toBeInTheDocument();
    // pdp_ip0 max speed
    expect(table.getByText("↑ " + formatBytes(500_000) + "/s")).toBeInTheDocument();
    expect(table.getByText("↓ " + formatBytes(6_000_000) + "/s")).toBeInTheDocument();
  });

  it("sorts by current speed using the summed rate (up + down)", async () => {
    const user = userEvent.setup();
    render(<TrafficStatsTable kind="connector" rows={ROWS} emptyMessage="无数据" />);
    const speedHeader = screen.getByRole("button", { name: /当前速度/ });
    await user.click(speedHeader); // desc
    let order = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByText(/./)[0].textContent);
    // current totals: pdp_ip0=3000, utun3=30, en0=0 -> desc: pdp_ip0, utun3, en0
    expect(order).toEqual(["pdp_ip0", "utun3", "en0"]);
    await user.click(speedHeader); // asc
    order = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByText(/./)[0].textContent);
    expect(order).toEqual(["en0", "utun3", "pdp_ip0"]);
  });

  it("keeps long connector names readable via the title tooltip", () => {
    render(<TrafficStatsTable kind="connector" rows={[LONG_NAME_ROW]} emptyMessage="无数据" />);
    const table = getTable();
    const cell = table.getByTitle(LONG_NAME);
    expect(cell).toHaveTextContent(LONG_NAME);
  });

  it("shows the empty message when there are no rows", () => {
    render(<TrafficStatsTable kind="connector" rows={[]} emptyMessage="当前 Surge 未返回连接器流量统计数据" />);
    expect(screen.getByText("当前 Surge 未返回连接器流量统计数据")).toBeInTheDocument();
  });

  it("changes name column min-width by kind (160px interface / 240px connector)", () => {
    const { container: iface, unmount } = render(
      <TrafficStatsTable kind="interface" rows={[ROWS[0]]} emptyMessage="无数据" />,
    );
    const ifaceTh = iface.querySelector("th");
    expect(ifaceTh?.getAttribute("style")).toContain("min-width: 160px");
    unmount();
    const { container: conn } = render(
      <TrafficStatsTable kind="connector" rows={[ROWS[0]]} emptyMessage="无数据" />,
    );
    const connTh = conn.querySelector("th");
    expect(connTh?.getAttribute("style")).toContain("min-width: 240px");
  });
});

describe("TrafficStatsTable · connection quality (B1)", () => {
  // Weighted retransmit ratio: (9 + 3) / (900 + 100) = 1.2%; mean srtt = 50ms.
  const STATS_ROW: TrafficStatsRow = {
    name: "HK 01",
    out: 100,
    in: 200,
    outCurrentSpeed: 1,
    inCurrentSpeed: 2,
    outMaxSpeed: 3,
    inMaxSpeed: 4,
    statistics: [
      { rttcur: 38, rttvar: 8, srtt: 40, txpackets: 900, txretransmitpackets: 9 },
      { rttcur: 55, rttvar: 12, srtt: 60, txpackets: 100, txretransmitpackets: 3 },
    ],
  };

  it("aggregates multi-remote statistics: mean srtt/rttvar and packet-weighted retransmit ratio", () => {
    const quality = aggregateConnectorStats(STATS_ROW.statistics);
    expect(quality.srtt).toBe(50);
    expect(quality.rttvar).toBe(10);
    expect(quality.retransmitRatio).toBeCloseTo(0.012, 6);
  });

  it("returns undefined quality without statistics or when no packets were sent", () => {
    expect(aggregateConnectorStats(undefined)).toEqual({
      srtt: undefined,
      rttvar: undefined,
      retransmitRatio: undefined,
    });
    expect(aggregateConnectorStats([]).srtt).toBeUndefined();
    const idle = aggregateConnectorStats([
      { rttcur: 40, rttvar: 8, srtt: 40, txpackets: 0, txretransmitpackets: 0 },
    ]);
    expect(idle.srtt).toBe(40);
    expect(idle.retransmitRatio).toBeUndefined();
  });

  it("renders 平均 RTT / RTT 抖动 / 重传率 columns for connectors", () => {
    render(<TrafficStatsTable kind="connector" rows={[STATS_ROW]} emptyMessage="无数据" />);
    const table = getTable();
    expect(table.getByText("平均 RTT")).toBeInTheDocument();
    expect(table.getByText("RTT 抖动")).toBeInTheDocument();
    expect(table.getByText("重传率")).toBeInTheDocument();
    expect(table.getByText("50ms")).toBeInTheDocument();
    expect(table.getByText("10ms")).toBeInTheDocument();
    expect(table.getByText("1.2%")).toBeInTheDocument();
  });

  it("shows — for connectors without statistics and for idle retransmit counters", () => {
    // Statistics present but nothing sent: RTT renders, retransmit falls back to —.
    const idleRow: TrafficStatsRow = {
      ...LONG_NAME_ROW,
      statistics: [{ rttcur: 14, rttvar: 4, srtt: 18, txpackets: 0, txretransmitpackets: 0 }],
    };
    render(
      <TrafficStatsTable
        kind="connector"
        rows={[STATS_ROW, ROWS[2], idleRow]}
        emptyMessage="无数据"
      />,
    );
    const table = getTable();
    // utun3 has no statistics at all → three dash cells (RTT / jitter / retransmit).
    const bare = table.getByText("utun3").closest("tr")!;
    expect((bare.textContent?.match(/—/g) ?? []).length).toBe(3);
    const idle = table.getByTitle(LONG_NAME).closest("tr")!;
    expect(idle.textContent).toContain("18ms");
    expect(idle.textContent).toContain("—");
  });

  it("does not render quality columns for interfaces", () => {
    render(<TrafficStatsTable kind="interface" rows={[ROWS[0]]} emptyMessage="无数据" />);
    const table = getTable();
    expect(table.queryByText("平均 RTT")).not.toBeInTheDocument();
    expect(table.queryByText("重传率")).not.toBeInTheDocument();
  });

  it("mirrors 平均 RTT / 重传率 into the mobile card", () => {
    render(<TrafficStatsTable kind="connector" rows={[STATS_ROW]} emptyMessage="无数据" />);
    // Both the desktop table and the md:hidden card render the two figures.
    expect(screen.getAllByText("50ms").length).toBe(2);
    expect(screen.getAllByText("1.2%").length).toBe(2);
  });

  it("sorts connectors by 平均 RTT with statistics-less rows last (desc)", async () => {
    const user = userEvent.setup();
    const highRttRow: TrafficStatsRow = {
      ...LONG_NAME_ROW,
      statistics: [{ rttcur: 190, rttvar: 30, srtt: 200, txpackets: 500, txretransmitpackets: 5 }],
    };
    render(
      <TrafficStatsTable
        kind="connector"
        rows={[STATS_ROW, ROWS[2], highRttRow]}
        emptyMessage="无数据"
      />,
    );
    await user.click(screen.getByRole("button", { name: /平均 RTT/ }));
    const order = screen
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByText(/./)[0].textContent);
    // 200ms > 50ms > no statistics (-1 sentinel)
    expect(order).toEqual([LONG_NAME, "HK 01", "utun3"]);
  });
});
