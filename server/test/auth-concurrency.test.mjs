import assert from "node:assert/strict";
import { test } from "node:test";
import { AppDatabase } from "../dist/database.js";
import { AuthService } from "../dist/auth-service.js";
import { SessionStore } from "../dist/session-store.js";
import { RuntimeVault } from "../dist/runtime-vault.js";
import { UnlockRateLimiter } from "../dist/unlock-rate-limiter.js";

function fixture() {
  const database = new AppDatabase(":memory:");
  const sessions = new SessionStore(60_000, 60_000);
  const vault = new RuntimeVault();
  const auth = new AuthService(database, sessions, vault);
  return { database, sessions, vault, auth };
}

test("global lock cancels pending unlock without resurrecting any session or runtime lease", async () => {
  const { database, sessions, vault, auth } = fixture();
  try {
    const first = await auth.setup("4829", "4829");
    const second = await auth.unlock("4829");
    const pending = auth.unlock("4829");
    auth.lock();
    await assert.rejects(pending, { code: "auth_cancelled" });
    assert.equal(vault.isUnlocked(), false);
    assert.equal(sessions.get(first.token), null);
    assert.equal(sessions.get(second.token), null);
    const fresh = await auth.unlock("4829");
    assert.equal(auth.state(fresh.token).authenticated, true);
  } finally { auth.lock(); database.close(); }
});

test("lock cancels pending bootstrap before credentials are persisted", async () => {
  const { database, vault, auth } = fixture();
  try {
    const pending = auth.setup("4829", "4829");
    auth.lock();
    await assert.rejects(pending, { code: "auth_cancelled" });
    assert.equal(auth.isInitialized(), false);
    assert.equal(vault.isUnlocked(), false);
  } finally { auth.lock(); database.close(); }
});

test("pending unlock can finish safely after shutdown closes SQLite", async () => {
  const { database, vault, auth } = fixture();
  await auth.setup("4829", "4829");
  const pending = auth.unlock("4829");
  auth.lock(); database.close();
  await assert.rejects(pending, { code: "auth_cancelled" });
  assert.equal(vault.isUnlocked(), false);
});

test("admission caps concurrent attempts across sources and release is idempotent", () => {
  const limiter = new UnlockRateLimiter();
  const first = limiter.acquire("a");
  assert.equal(first.accepted, true);
  for (let i = 0; i < 50; i++) assert.deepEqual(limiter.acquire(`source-${i}`), { accepted: false, reason: "busy", retryAfterSeconds: 1 });
  first.release();
  const next = limiter.acquire("b");
  assert.equal(next.accepted, true);
  first.release();
  assert.equal(limiter.acquire("c").accepted, false);
  next.release();
});

test("ban duration escalates across expired windows, caps at 30 minutes, and resets on success", () => {
  let now = 0;
  const limiter = new UnlockRateLimiter(() => now);
  for (const seconds of [300, 600, 1200, 1800, 1800]) {
    for (let i = 0; i < 5; i++) {
      const attempt = limiter.acquire("a");
      assert.equal(attempt.accepted, true);
      limiter.failure("a"); attempt.release();
    }
    assert.deepEqual(limiter.acquire("a"), { accepted: false, reason: "blocked", retryAfterSeconds: seconds });
    now += seconds * 1000;
  }
  limiter.success("a");
  for (let i = 0; i < 5; i++) limiter.failure("a");
  assert.equal(limiter.acquire("a").retryAfterSeconds, 300);
});

test("sparse failures do not accumulate and inactive source state expires", () => {
  let now = 0;
  const limiter = new UnlockRateLimiter(() => now);
  for (let i = 0; i < 10; i++) {
    const attempt = limiter.acquire("a"); assert.equal(attempt.accepted, true);
    limiter.failure("a"); attempt.release(); now += 60_001;
  }
  now += 24 * 60 * 60_000;
  const attempt = limiter.acquire("a"); assert.equal(attempt.accepted, true); attempt.release();
  for (let i = 0; i < 5; i++) limiter.failure("a");
  assert.equal(limiter.acquire("a").retryAfterSeconds, 300);
});
