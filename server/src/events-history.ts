import type { AppDatabase } from "./database.js";
import { severityForType } from "./event-collector.js";
import { CoreError } from "./errors.js";

export type EventHistoryLevel = "info" | "warning" | "error";

export interface EventHistoryEntry {
  identifier: string | null;
  date: string;
  type: number;
  level: EventHistoryLevel;
  content: string;
  sampledAt: string;
}

export interface EventsHistoryPage {
  events: EventHistoryEntry[];
  nextCursor: string | null;
}

export interface EventsHistoryParams {
  level?: string | null;
  q?: string | null;
  limit?: string | null;
  cursor?: string | null;
}

interface SampleRow {
  id: string;
  value_json: string;
  sampled_at: string;
}

interface StoredEvent {
  identifier: string;
  date: string;
  type: number;
  content: string;
}

/** Resume position inside the sample stream: sample (t, id), raw event offset i. */
interface CursorPayload {
  t: string;
  id: string;
  i: number;
}

const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 10;
const MAX_LIMIT = 200;
const MAX_QUERY_CHARS = 100;
// Hard cap on samples inspected per page so a query can never scan the whole
// table, regardless of limit or filter selectivity.
const MAX_SCAN_SAMPLES = 400;

export class EventsHistoryService {
  constructor(private readonly database: AppDatabase) {}

  query(connectionId: string, params: EventsHistoryParams = {}): EventsHistoryPage {
    const level = parseLevel(params.level);
    const needle = parseQuery(params.q);
    const limit = parseLimit(params.limit);
    const cursor = parseCursor(params.cursor);

    const rows = this.scanSamples(connectionId, cursor);
    const events: EventHistoryEntry[] = [];

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
      const row = rows[rowIndex];
      const stored = parseStoredEvents(row.value_json);
      const resumeIndex = cursor && row.sampled_at === cursor.t && row.id === cursor.id ? cursor.i : 0;
      for (let index = resumeIndex; index < stored.length; index += 1) {
        const entry = toEntry(stored[index], row.sampled_at);
        if (!matches(entry, level, needle)) continue;
        events.push(entry);
        if (events.length >= limit) {
          // Stopped mid-sample: resume inside it. Stopped at a sample boundary:
          // continue with the next older sample, or stop when none remains.
          const nextCursor = index + 1 < stored.length
            ? { t: row.sampled_at, id: row.id, i: index + 1 }
            : this.boundaryCursor(connectionId, row, rowIndex, rows);
          return { events, nextCursor: nextCursor ? encodeCursor(nextCursor) : null };
        }
      }
    }

    // Scan bound reached without filling the limit: keep paging only when
    // older samples still exist beyond the last inspected one.
    const lastRow = rows[rows.length - 1];
    if (rows.length >= MAX_SCAN_SAMPLES && lastRow) {
      const payload = { t: lastRow.sampled_at, id: lastRow.id, i: 0 };
      if (this.hasOlderSamples(connectionId, payload)) return { events, nextCursor: encodeCursor(payload) };
    }
    return { events, nextCursor: null };
  }

  private scanSamples(connectionId: string, cursor: CursorPayload | null): SampleRow[] {
    if (!cursor) {
      return this.database.queryAll<SampleRow>(`
        SELECT id, value_json, sampled_at
        FROM collector_samples
        WHERE connection_id = ? AND kind = 'events'
        ORDER BY sampled_at DESC, id DESC
        LIMIT ?
      `, connectionId, MAX_SCAN_SAMPLES);
    }
    // Resume strictly after the cursor position. i > 0 means the previous page
    // stopped inside the anchor sample, so the anchor itself is included and
    // its already-emitted events are skipped via the resume offset.
    const anchorPredicate = cursor.i > 0 ? "id <= ?" : "id < ?";
    return this.database.queryAll<SampleRow>(`
      SELECT id, value_json, sampled_at
      FROM collector_samples
      WHERE connection_id = ? AND kind = 'events'
        AND (sampled_at < ? OR (sampled_at = ? AND ${anchorPredicate}))
      ORDER BY sampled_at DESC, id DESC
      LIMIT ?
    `, connectionId, cursor.t, cursor.t, cursor.id, MAX_SCAN_SAMPLES);
  }

  private boundaryCursor(connectionId: string, row: SampleRow, rowIndex: number, rows: SampleRow[]): CursorPayload | null {
    const payload = { t: row.sampled_at, id: row.id, i: 0 };
    // Unprocessed rows later in this scan already prove older samples exist.
    if (rowIndex < rows.length - 1) return payload;
    return this.hasOlderSamples(connectionId, payload) ? payload : null;
  }

  private hasOlderSamples(connectionId: string, cursor: CursorPayload): boolean {
    return this.database.queryOne<{ id: string }>(`
      SELECT id FROM collector_samples
      WHERE connection_id = ? AND kind = 'events'
        AND (sampled_at < ? OR (sampled_at = ? AND id < ?))
      LIMIT 1
    `, connectionId, cursor.t, cursor.t, cursor.id) !== null;
  }
}

function toEntry(event: StoredEvent, sampledAt: string): EventHistoryEntry {
  return {
    identifier: event.identifier ? event.identifier : null,
    date: event.date,
    type: event.type,
    level: severityForType(event.type) ?? "info",
    content: event.content,
    sampledAt,
  };
}

function matches(entry: EventHistoryEntry, level: EventHistoryLevel | null, needle: string): boolean {
  if (level && entry.level !== level) return false;
  if (needle && !entry.content.toLowerCase().includes(needle)) return false;
  return true;
}

function parseStoredEvents(valueJson: string): StoredEvent[] {
  let payload: unknown;
  try { payload = JSON.parse(valueJson) as unknown; } catch { return []; }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const events = (payload as { events?: unknown }).events;
  if (!Array.isArray(events)) return [];

  const parsed: StoredEvent[] = [];
  for (const raw of events) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    parsed.push({
      identifier: typeof row.identifier === "string" ? row.identifier.trim() : "",
      date: typeof row.date === "string" ? row.date : "",
      type: eventType(row.type),
      content: typeof row.content === "string" ? row.content : "",
    });
  }
  return parsed;
}

function eventType(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.trunc(parsed);
  }
  return 0;
}

function parseLevel(value: string | null | undefined): EventHistoryLevel | null {
  if (value === null || value === undefined || value === "") return null;
  if (value === "info" || value === "warning" || value === "error") return value;
  throw new CoreError("invalid_event_level", 400, "Events History level 仅支持 info、warning 或 error。");
}

function parseQuery(value: string | null | undefined): string {
  return (value ?? "").trim().slice(0, MAX_QUERY_CHARS).toLowerCase();
}

function parseLimit(value: string | null | undefined): number {
  if (value === null || value === undefined || value === "") return DEFAULT_LIMIT;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.floor(parsed)));
}

function parseCursor(value: string | null | undefined): CursorPayload | null {
  if (value === null || value === undefined || value === "") return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
  } catch {
    throw invalidCursor();
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw invalidCursor();
  const record = payload as Record<string, unknown>;
  const time = typeof record.t === "string" ? Date.parse(record.t) : Number.NaN;
  const id = typeof record.id === "string" ? record.id : "";
  const offset = record.i;
  if (!Number.isFinite(time) || !id || typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    throw invalidCursor();
  }
  return { t: new Date(time).toISOString(), id, i: offset };
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function invalidCursor(): CoreError {
  return new CoreError("invalid_cursor", 400, "Events History cursor 无效。");
}
