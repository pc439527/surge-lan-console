import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { createCoreApp } from "../dist/app.js";

async function startCore() {
  const app = createCoreApp({
    databasePath: ":memory:",
    sessionIdleMs: 30 * 60_000,
    sessionAbsoluteMs: 12 * 60 * 60_000,
  });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const address = app.address();
  assert.ok(address);
  return {
    app,
    baseUrl: `http://127.0.0.1:${address.port}`,
    async close() {
      app.server.close();
      await once(app.server, "close");
    },
  };
}

test("automation job API requires a session and enforces the core-enforced minimum interval", async () => {
  const core = await startCore();
  try {
    const anonymous = await fetch(`${core.baseUrl}/api/automation/jobs`);
    assert.equal(anonymous.status, 401);
    assert.equal((await anonymous.json()).error.code, "session_required");

    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];

    const jobs = await (await fetch(`${core.baseUrl}/api/automation/jobs`, { headers: { cookie } })).json();
    const digest = jobs.find((job) => job.type === "daily-digest");
    assert.ok(digest, "the daily-digest default job exists even without connections");

    const rejected = await fetch(`${core.baseUrl}/api/automation/jobs/${digest.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ intervalSeconds: 100 }),
    });
    assert.equal(rejected.status, 400);
    const body = await rejected.json();
    assert.equal(body.error.code, "invalid_job_interval");
    assert.ok(body.error.message.length > 0);

    const after = (await (await fetch(`${core.baseUrl}/api/automation/jobs`, { headers: { cookie } })).json())
      .find((job) => job.id === digest.id);
    assert.equal(after.intervalSeconds, digest.intervalSeconds, "a rejected update leaves the schedule untouched");
  } finally {
    await core.close();
  }
});

test("dns-health job config is validated, persisted and returned; other types reject it", async () => {
  const core = await startCore();
  try {
    const setup = await fetch(`${core.baseUrl}/api/auth/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: "4829", confirmPassword: "4829" }),
    });
    assert.equal(setup.status, 201);
    const cookie = setup.headers.get("set-cookie").split(";", 1)[0];

    const connection = await fetch(`${core.baseUrl}/api/connections`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "Console", host: "192.168.50.10", port: 6171 }),
    });
    assert.equal(connection.status, 201);

    const jobs = await (await fetch(`${core.baseUrl}/api/automation/jobs`, { headers: { cookie } })).json();
    const dnsJob = jobs.find((job) => job.type === "dns-health");
    assert.ok(dnsJob, "ensureDefaults created the per-connection dns-health job");
    assert.deepEqual(dnsJob.config, { domains: ["www.apple.com"], thresholdMs: 500 }, "jobs without config keep the defaults");
    assert.equal("config" in jobs.find((job) => job.type === "daily-digest"), false, "non-dns-health jobs omit config");

    const invalidBodies = [
      { config: { domains: [], thresholdMs: 500 } },
      { config: { domains: ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com"], thresholdMs: 500 } },
      { config: { domains: ["https://a.com"], thresholdMs: 500 } },
      { config: { domains: ["a.com/path"], thresholdMs: 500 } },
      { config: { domains: ["a.com"], thresholdMs: 49 } },
      { config: { domains: ["a.com"], thresholdMs: 5001 } },
      { config: { domains: ["a.com"], thresholdMs: 12.5 } },
      { config: { domains: ["a.com"] } },
      { config: "nope" },
    ];
    for (const body of invalidBodies) {
      const rejected = await fetch(`${core.baseUrl}/api/automation/jobs/${dnsJob.id}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(rejected.status, 400, JSON.stringify(body));
      assert.equal((await rejected.json()).error.code, "invalid_job_config");
    }

    const digest = jobs.find((job) => job.type === "daily-digest");
    const wrongType = await fetch(`${core.baseUrl}/api/automation/jobs/${digest.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ config: { domains: ["a.com"], thresholdMs: 500 } }),
    });
    assert.equal(wrongType.status, 400);
    assert.equal((await wrongType.json()).error.code, "invalid_job_config");

    const updated = await fetch(`${core.baseUrl}/api/automation/jobs/${dnsJob.id}`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ config: { domains: ["example.org", "example.net"], thresholdMs: 800 } }),
    });
    assert.equal(updated.status, 200);
    const updatedJob = await updated.json();
    assert.deepEqual(updatedJob.config, { domains: ["example.org", "example.net"], thresholdMs: 800 });

    const reread = (await (await fetch(`${core.baseUrl}/api/automation/jobs`, { headers: { cookie } })).json())
      .find((job) => job.id === dnsJob.id);
    assert.deepEqual(reread.config, { domains: ["example.org", "example.net"], thresholdMs: 800 }, "config is persisted");
  } finally {
    await core.close();
  }
});
