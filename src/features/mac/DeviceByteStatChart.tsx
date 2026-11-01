import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";
import { BarChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import { useThemeSync } from "@/lib/theme";
import { formatBytes } from "@/lib/format";

echarts.use([BarChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

/** Read a CSS custom property from :root (theme-aware, same approach as TrafficChart). */
function cssVar(name: string, fallback: string): string {
  if (typeof document === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

interface DeviceByteStatChartProps {
  /** Bucket labels, display order top → bottom. */
  labels: string[];
  /** In/out bytes per bucket; null renders as an absent bar ("—" in tooltip). */
  inbound: (number | null)[];
  outbound: (number | null)[];
}

/**
 * Horizontal byte-count bars across the /v1/devices ten-tier time buckets.
 * Colors reuse the traffic tokens: 入站 = download, 出站 = upload.
 */
export function DeviceByteStatChart({ labels, inbound, outbound }: DeviceByteStatChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);

  // Re-render when theme changes (axis/text colors differ between modes)
  useThemeSync();

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    chartRef.current = echarts.init(element);
    let frame = 0;
    const onResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => chartRef.current?.resize());
    };
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
    observer?.observe(element);
    window.addEventListener("resize", onResize);

    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;

    // Business colors come from tokens.css, not hardcoded hex (Fix 12).
    const inboundColor = cssVar("--chart-download", "#bf5af2");
    const outboundColor = cssVar("--chart-upload", "#0a84ff");
    const axisColor = cssVar("--chart-axis", "#98a2b3");
    const splitColor = cssVar("--chart-grid", "rgba(15,23,42,.05)");

    chart.setOption({
      animationDuration: 120,
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "shadow" },
        backgroundColor: "var(--glass)",
        borderColor: "var(--glass-border)",
        textStyle: { color: "var(--text-primary)", fontSize: 12 },
        valueFormatter: (value: unknown) => (value == null ? "—" : formatBytes(Number(value))),
      },
      legend: { top: 0, right: 0, textStyle: { color: axisColor, fontSize: 11 } },
      grid: { left: 8, right: 16, top: 26, bottom: 8, containLabel: true },
      xAxis: {
        type: "value",
        axisLabel: { color: axisColor, fontSize: 11, formatter: (value: number) => formatBytes(value) },
        splitLine: { lineStyle: { color: splitColor } },
      },
      yAxis: {
        type: "category",
        data: labels,
        inverse: true,
        axisLine: { lineStyle: { color: splitColor } },
        axisTick: { show: false },
        axisLabel: { color: axisColor, fontSize: 11 },
        splitLine: { show: false },
      },
      series: [
        {
          name: "入站",
          type: "bar",
          data: inbound,
          barMaxWidth: 10,
          itemStyle: { color: inboundColor, borderRadius: [0, 3, 3, 0] },
        },
        {
          name: "出站",
          type: "bar",
          data: outbound,
          barMaxWidth: 10,
          itemStyle: { color: outboundColor, borderRadius: [0, 3, 3, 0] },
        },
      ],
    });
  }, [labels, inbound, outbound]);

  return <div ref={ref} className="h-72 w-full" role="img" aria-label="设备流量分段图表" />;
}
