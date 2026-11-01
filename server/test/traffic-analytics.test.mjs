import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { TrafficAnalyticsService, parseTrafficSnapshot } from "../dist/traffic-analytics.js";

const NOW = Date.parse("2026-08-25T12:04:00.000Z");

function traffic({ startTime = 1000, a, b }) {
  return Buffer.from(JSON.stringify({
    startTime,
    interface: {
      en0: {
        outCurrentSpeed: a.uploadRate,
        inCurrentSpeed: a.downloadRate,
        out: a.totalUpload,
        in: a.totalDownload,
      },
      ...(b ? {
        utun0: {
          outCurrentSpeed: b.uploadRate,
          inCurrentSpeed: b.downloadRate,
          out: b.totalUpload,
          in: b.totalDownload,
        },
      } : {}),
    },
  }));
}

function addConnection(db) {
  const now = new Date(NOW).toISOString();
  db.execute(`
    INSERT INTO connections(id, name, protocol, host, port, platform, secret_id, created_at, updated_at)
    VALUES ('conn-test', 'Test', 'http', '192.168.50.2', 6171, NULL, NULL, ?, ?)
  `, now, now);
}

function seedRollup(db, bucketSeconds, bucketStart, { sampleCount, avgUp, avgDown, maxUp, maxDown, upBytes, downBytes }) {
  db.execute(`
    INSERT INTO traffic_rollups(connection_id, bucket_seconds, bucket_start, sample_count,
      avg_upload_rate, avg_download_rate, max_upload_rate, max_download_rate,
      upload_bytes_delta, download_bytes_delta, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, "conn-test", bucketSeconds, bucketStart, sampleCount, avgUp, avgDown, maxUp, maxDown, upBytes, downBytes, bucketStart);
}

test("traffic parser sums all interfaces", () => {
  const result = parseTrafficSnapshot(traffic({
    a: { uploadRate: 100, downloadRate: 200, totalUpload: 1000, totalDownload: 2000 },
    b: { uploadRate: 50, downloadRate: 75, totalUpload: 500, totalDownload: 750 },
  }));
  assert.deepEqual(result, {
    uploadRate: 150,
    downloadRate: 275,
    totalUpload: 1500,
    totalDownload: 2750,
    startTime: 1000,
  });
});

test("traffic analytics builds 5m and 1h rollups with counter deltas", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db);
    const analytics = new TrafficAnalyticsService(db, () => NOW);
    analytics.ingest("conn-test", traffic({
      a: { uploadRate: 100, downloadRate: 200, totalUpload: 1000, totalDownload: 2000 },
    }), Date.parse("2026-08-25T12:01:00.000Z"));
    analytics.ingest("conn-test", traffic({
      a: { uploadRate: 300, downloadRate: 400, totalUpload: 1600, totalDownload: 2900 },
    }), Date.parse("2026-08-25T12:02:00.000Z"));

    const fiveMinute = analytics.query("conn-test", "24h");
    assert.equal(fiveMinute.length, 1);
    assert.equal(fiveMinute[0].bucketSeconds, 300);
    assert.equal(fiveMinute[0].bucketStart, "2026-08-25T12:00:00.000Z");
    assert.equal(fiveMinute[0].sampleCount, 2);
    assert.equal(fiveMinute[0].avgUploadRate, 200);
    assert.equal(fiveMinute[0].avgDownloadRate, 300);
    assert.equal(fiveMinute[0].maxUploadRate, 300);
    assert.equal(fiveMinute[0].uploadBytesDelta, 600);
    assert.equal(fiveMinute[0].downloadBytesDelta, 900);

    const hourly = analytics.query("conn-test", "7d");
    assert.equal(hourly.length, 1);
    assert.equal(hourly[0].bucketSeconds, 3600);
    assert.equal(hourly[0].bucketStart, "2026-08-25T12:00:00.000Z");
    assert.equal(hourly[0].sampleCount, 2);
    assert.equal(hourly[0].uploadBytesDelta, 600);
  } finally {
    db.close();
  }
});

test("traffic counter reset never creates a false traffic spike", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db);
    const analytics = new TrafficAnalyticsService(db, () => NOW);
    analytics.ingest("conn-test", traffic({
      startTime: 1000,
      a: { uploadRate: 10, downloadRate: 20, totalUpload: 9000, totalDownload: 12000 },
    }), Date.parse("2026-08-25T12:01:00.000Z"));
    analytics.ingest("conn-test", traffic({
      startTime: 2000,
      a: { uploadRate: 15, downloadRate: 25, totalUpload: 100, totalDownload: 200 },
    }), Date.parse("2026-08-25T12:02:00.000Z"));

    const point = analytics.query("conn-test", "24h")[0];
    assert.equal(point.uploadBytesDelta, 0);
    assert.equal(point.downloadBytesDelta, 0);
  } finally {
    db.close();
  }
});

test("90d and 365d ranges aggregate hourly rollups into daily buckets", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db);
    // Day 1: two hours with different sample counts (weighted average).
    seedRollup(db, 3600, "2026-08-23T10:00:00.000Z", { sampleCount: 2, avgUp: 100, avgDown: 200, maxUp: 150, maxDown: 250, upBytes: 1000, downBytes: 2000 });
    seedRollup(db, 3600, "2026-08-23T11:00:00.000Z", { sampleCount: 6, avgUp: 200, avgDown: 300, maxUp: 300, maxDown: 350, upBytes: 3000, downBytes: 4000 });
    // Day 2: a partial day with a single hour bucket late in the day.
    seedRollup(db, 3600, "2026-08-24T23:00:00.000Z", { sampleCount: 1, avgUp: 50, avgDown: 60, maxUp: 55, maxDown: 66, upBytes: 100, downBytes: 120 });
    // Five-minute buckets must never leak into the daily aggregation.
    seedRollup(db, 300, "2026-08-24T12:00:00.000Z", { sampleCount: 1, avgUp: 99999, avgDown: 99999, maxUp: 99999, maxDown: 99999, upBytes: 999999, downBytes: 999999 });
    // Outside the 365d window.
    seedRollup(db, 3600, "2025-07-22T08:00:00.000Z", { sampleCount: 3, avgUp: 70, avgDown: 80, maxUp: 90, maxDown: 95, upBytes: 5000, downBytes: 6000 });

    const analytics = new TrafficAnalyticsService(db, () => NOW);
    const daily = analytics.query("conn-test", "90d");
    assert.deepEqual(daily.map((point) => point.bucketStart), [
      "2026-08-23T00:00:00.000Z",
      "2026-08-24T00:00:00.000Z",
    ]);
    assert.ok(daily.every((point) => point.bucketSeconds === 86400));

    const [day1, day2] = daily;
    assert.equal(day1.sampleCount, 8);
    assert.equal(day1.avgUploadRate, (100 * 2 + 200 * 6) / 8);
    assert.equal(day1.avgDownloadRate, (200 * 2 + 300 * 6) / 8);
    assert.equal(day1.maxUploadRate, 300);
    assert.equal(day1.maxDownloadRate, 350);
    assert.equal(day1.uploadBytesDelta, 4000);
    assert.equal(day1.downloadBytesDelta, 6000);

    assert.equal(day2.sampleCount, 1);
    assert.equal(day2.avgUploadRate, 50);
    assert.equal(day2.maxUploadRate, 55);
    assert.equal(day2.uploadBytesDelta, 100);

    const year = analytics.query("conn-test", "365d");
    assert.deepEqual(year.map((point) => point.bucketStart), [
      "2026-08-23T00:00:00.000Z",
      "2026-08-24T00:00:00.000Z",
    ], "hourly rollups older than the 365d window are excluded");
    assert.equal(year[0].sampleCount, 8);
  } finally {
    db.close();
  }
});

test("90d and 365d ranges return no points without stored rollups", () => {
  const db = new AppDatabase(":memory:");
  try {
    addConnection(db);
    const analytics = new TrafficAnalyticsService(db, () => NOW);
    assert.deepEqual(analytics.query("conn-test", "90d"), []);
    assert.deepEqual(analytics.query("conn-test", "365d"), []);
  } finally {
    db.close();
  }
});
