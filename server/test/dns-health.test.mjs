import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_DNS_HEALTH_CONFIG,
  dnsHealthConfigFromJob,
  parseDnsDelayMs,
  validateDnsHealthConfig,
} from "../dist/dns-health.js";
import { AppDatabase } from "../dist/database.js";
import { SchedulerService } from "../dist/scheduler-service.js";

test("parseDnsDelayMs accepts milliseconds and fractional seconds", () => {
  assert.equal(parseDnsDelayMs(Buffer.from('{"delay":42}')), 42);
  assert.equal(parseDnsDelayMs(Buffer.from('{"latency":0.125}')), 125);
  assert.equal(parseDnsDelayMs(Buffer.from('{"result":"88ms"}')), 88);
  assert.equal(parseDnsDelayMs(Buffer.from('{"data":{"timeCost":"0.2s"}}')), 200);
});

test("parseDnsDelayMs ignores unrelated numeric fields", () => {
  assert.throws(
    () => parseDnsDelayMs(Buffer.from('{"code":0,"status":200}')),
    (error) => error?.code === "dns_delay_parse_error",
  );
});

test("validateDnsHealthConfig accepts a valid config verbatim", () => {
  assert.deepEqual(validateDnsHealthConfig({ domains: ["a.example.com", "b.example.com"], thresholdMs: 1200 }), {
    domains: ["a.example.com", "b.example.com"],
    thresholdMs: 1200,
  });
});

test("validateDnsHealthConfig rejects out-of-policy operator input", () => {
  const cases = [
    null,
    "x",
    [],
    { domains: [], thresholdMs: 500 },
    { domains: ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"], thresholdMs: 500 },
    { domains: ["https://a.com"], thresholdMs: 500 },
    { domains: ["a.com/path"], thresholdMs: 500 },
    { domains: ["a b.com"], thresholdMs: 500 },
    { domains: [42], thresholdMs: 500 },
    { domains: ["a.com"] },
    { domains: ["a.com"], thresholdMs: 49 },
    { domains: ["a.com"], thresholdMs: 5001 },
    { domains: ["a.com"], thresholdMs: 12.5 },
    { domains: ["a.com"], thresholdMs: "500" },
  ];
  for (const input of cases) {
    assert.throws(() => validateDnsHealthConfig(input), (error) => error?.code === "invalid_job_config", JSON.stringify(input));
  }
});

test("dnsHealthConfigFromJob falls back to defaults for absent or corrupt rows", () => {
  assert.deepEqual(dnsHealthConfigFromJob("{}"), DEFAULT_DNS_HEALTH_CONFIG);
  assert.deepEqual(dnsHealthConfigFromJob("{broken"), DEFAULT_DNS_HEALTH_CONFIG);
  assert.deepEqual(dnsHealthConfigFromJob('{"domains":["https://x.com"],"thresholdMs":500}'), DEFAULT_DNS_HEALTH_CONFIG);
  assert.deepEqual(dnsHealthConfigFromJob('{"domains":["a.com"],"thresholdMs":100000}'), { domains: ["a.com"], thresholdMs: DEFAULT_DNS_HEALTH_CONFIG.thresholdMs });
});

function seedDnsJob(db) {
  const now = new Date().toISOString();
  db.execute(`
    INSERT INTO connections(id, name, protocol, host, port, platform, secret_id, created_at, updated_at)
    VALUES ('conn-dns', 'DNS Test', 'http', '192.168.50.10', 6171, 'tvos', NULL, ?, ?)
  `, now, now);
  db.execute(`
    INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at)
    VALUES ('job-dns', 'dns-health', 'conn-dns', 1, 600, '{}', ?, NULL, ?, ?)
  `, now, now, now);
  db.execute(`
    INSERT INTO scheduled_jobs(id, type, connection_id, enabled, interval_seconds, config_json, next_run_at, last_run_at, created_at, updated_at)
    VALUES ('job-digest', 'daily-digest', NULL, 1, 86400, '{}', ?, NULL, ?, ?)
  `, now, now, now);
}

function harness(delayMs, events = []) {
  const db = new AppDatabase(":memory:");
  seedDnsJob(db);
  const requests = [];
  const surge = {
    async request(credentials, method, path, body) {
      requests.push({ method, path, body: body ? body.toString("utf8") : null });
      if (path === "/v1/dns") return { statusCode: 200, contentType: "application/json", body: Buffer.from("{}"), latencyMs: 1 };
      if (path === "/v1/test/dns_delay") {
        return { statusCode: 200, contentType: "application/json", body: Buffer.from(JSON.stringify({ delay: delayMs })), latencyMs: 2 };
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
  const scheduler = new SchedulerService(
    db,
    { list: () => [], getCredentials: () => ({ connection: { id: "conn-dns", name: "DNS Test" } }) },
    surge,
    { publish: (event) => events.push(event) },
    { isUnlocked: () => true, getKey: () => Buffer.alloc(32, 7) },
  );
  return { db, scheduler, requests, events };
}

function dnsSample(db) {
  const row = db.queryOne("SELECT value_json FROM collector_samples WHERE kind = 'dns-health' ORDER BY sampled_at DESC LIMIT 1");
  return JSON.parse(row.value_json);
}

test("dns-health job without config keeps the built-in domain and threshold", async () => {
  const harness1 = harness(1000);
  const { db, scheduler, requests, events } = harness1;
  try {
    const job = scheduler.listJobs().find((item) => item.type === "dns-health");
    assert.deepEqual(job.config, DEFAULT_DNS_HEALTH_CONFIG);

    await scheduler.runNow("job-dns");
    assert.equal(requests.filter((item) => item.path === "/v1/test/dns_delay").length, 1);
    assert.match(requests.find((item) => item.path === "/v1/test/dns_delay").body, /www\.apple\.com/);
    assert.equal(dnsSample(db).domain, "www.apple.com");
    // 1000ms exceeds the default 500ms threshold -> high latency warning.
    assert.ok(events.some((event) => event.type === "dns-high-latency" && event.fingerprint === "dns:conn-dns:www.apple.com"));
  } finally {
    db.close();
  }
});

test("custom dns-health config changes the probed domain and the warning threshold", async () => {
  const events = [];
  const harness1 = harness(1000);
  const { db, scheduler, requests } = harness1;
  try {
    scheduler.updateJob("job-dns", { config: { domains: ["example.org", "example.net"], thresholdMs: 5000 } });
    const job = scheduler.listJobs().find((item) => item.type === "dns-health");
    assert.deepEqual(job.config, { domains: ["example.org", "example.net"], thresholdMs: 5000 });

    await scheduler.runNow("job-dns");
    const delayRequests = requests.filter((item) => item.path === "/v1/test/dns_delay");
    assert.equal(delayRequests.length, 2);
    assert.match(delayRequests[0].body, /example\.org/);
    assert.match(delayRequests[1].body, /example\.net/);
    // 1000ms is above the default threshold but below the configured 5000ms.
    const events1 = harness1.events;
    assert.ok(events1.some((event) => event.type === "dns-recovery" && event.fingerprint === "dns:conn-dns:example.org"));
    assert.ok(events1.some((event) => event.type === "dns-recovery" && event.fingerprint === "dns:conn-dns:example.net"));
    assert.ok(!events.some((event) => event.type === "dns-high-latency"));
  } finally {
    db.close();
  }
});

test("lowering the threshold below the measured delay flips the result to a warning", async () => {
  const harness1 = harness(300);
  const { db, scheduler, events } = harness1;
  try {
    await scheduler.runNow("job-dns");
    assert.ok(events.some((event) => event.type === "dns-recovery"));
    scheduler.updateJob("job-dns", { config: { domains: ["www.apple.com"], thresholdMs: 200 } });
    await scheduler.runNow("job-dns");
    assert.ok(events.some((event) => event.type === "dns-high-latency" && event.fingerprint === "dns:conn-dns:www.apple.com"));
  } finally {
    db.close();
  }
});

test("dns-health rejects config updates on other job types", () => {
  const harness1 = harness(100);
  const { db, scheduler } = harness1;
  try {
    assert.throws(
      () => scheduler.updateJob("job-digest", { config: { domains: ["a.com"], thresholdMs: 500 } }),
      (error) => error?.code === "invalid_job_config",
    );
  } finally {
    db.close();
  }
});
