import type { ConnectorStat } from "@/api/types";

/**
 * Aggregated connection quality for one connector. Surge may report several
 * statistics entries (one per remote peer); RTT figures average across them
 * and the retransmit ratio is weighted by sent packets.
 */
export interface ConnectorQuality {
  /** Mean smoothed RTT (ms); undefined when the connector has no statistics. */
  srtt: number | undefined;
  /** Mean RTT jitter (ms). */
  rttvar: number | undefined;
  /** Σtxretransmitpackets ÷ Σtxpackets; undefined when no packets were sent. */
  retransmitRatio: number | undefined;
}

/** Merge every per-remote statistics entry of a connector into display figures. */
export function aggregateConnectorStats(statistics: ConnectorStat[] | undefined): ConnectorQuality {
  if (!statistics || statistics.length === 0) {
    return { srtt: undefined, rttvar: undefined, retransmitRatio: undefined };
  }
  const tx = statistics.reduce((sum, entry) => sum + (entry.txpackets ?? 0), 0);
  const retransmit = statistics.reduce((sum, entry) => sum + (entry.txretransmitpackets ?? 0), 0);
  return {
    srtt: statistics.reduce((sum, entry) => sum + (entry.srtt ?? 0), 0) / statistics.length,
    rttvar: statistics.reduce((sum, entry) => sum + (entry.rttvar ?? 0), 0) / statistics.length,
    retransmitRatio: tx > 0 ? retransmit / tx : undefined,
  };
}
