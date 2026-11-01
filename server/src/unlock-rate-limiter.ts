interface AttemptBucket {
  failures: number;
  lastFailureAt: number;
  blockedUntil: number;
  banLevel: number;
}

type Admission =
  | { accepted: true; release: () => void }
  | { accepted: false; reason: "blocked" | "busy"; retryAfterSeconds: number };

/** Reserve immediately before the KDF. One outstanding attempt bounds Core KDF work. */
export class UnlockRateLimiter {
  private readonly buckets = new Map<string, AttemptBucket>();
  private busy = false;

  constructor(private readonly now: () => number = Date.now) {}

  acquire(key: string): Admission {
    const now = this.now();
    // Expire old source records without losing escalation during a ban.
    for (const [source, bucket] of this.buckets) {
      if (now - bucket.lastFailureAt >= 24 * 60 * 60_000 && now >= bucket.blockedUntil) {
        this.buckets.delete(source);
      }
    }
    const bucket = this.buckets.get(key);
    if (bucket && bucket.blockedUntil > now) {
      return { accepted: false, reason: "blocked", retryAfterSeconds: Math.ceil((bucket.blockedUntil - now) / 1000) };
    }
    if (this.busy) return { accepted: false, reason: "busy", retryAfterSeconds: 1 };
    this.busy = true;
    let released = false;
    return { accepted: true, release: () => {
      if (released) return;
      released = true;
      this.busy = false;
    } };
  }

  failure(key: string): void {
    const now = this.now();
    const bucket = this.buckets.get(key) ?? { failures: 0, lastFailureAt: now, blockedUntil: 0, banLevel: 0 };
    if (now - bucket.lastFailureAt > 60_000) bucket.failures = 0;
    bucket.failures += 1;
    bucket.lastFailureAt = now;
    if (bucket.failures >= 5) {
      bucket.blockedUntil = now + Math.min(30 * 60_000, 5 * 60_000 * (2 ** bucket.banLevel));
      bucket.banLevel = Math.min(3, bucket.banLevel + 1);
      bucket.failures = 0;
    }
    this.buckets.set(key, bucket);
  }

  success(key: string): void { this.buckets.delete(key); }
}
