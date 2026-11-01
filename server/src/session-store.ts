import { randomBytes } from "node:crypto";
import { hashSessionToken, newSessionToken } from "./security.js";

interface SessionRecord {
  vaultKey: Buffer;
  /** Public per-session handle for the session manager; never the auth token. */
  sid: string;
  ip: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface SessionInfo {
  authenticated: true;
  expiresAt: number;
  vaultKey: Buffer;
}

export interface SessionSummary {
  sid: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string;
  current: boolean;
}

export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(
    private readonly idleMs: number,
    private readonly absoluteMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  create(vaultKey: Buffer, ip = "unknown"): { token: string; expiresAt: number } {
    this.prune();
    const token = newSessionToken();
    const createdAt = this.now();
    const expiresAt = createdAt + this.absoluteMs;
    this.sessions.set(hashSessionToken(token), {
      vaultKey: Buffer.from(vaultKey),
      sid: randomBytes(8).toString("hex"),
      ip,
      createdAt,
      lastSeenAt: createdAt,
      expiresAt,
    });
    return { token, expiresAt };
  }

  get(token: string | null): SessionInfo | null {
    if (!token) return null;
    const key = hashSessionToken(token);
    const session = this.sessions.get(key);
    if (!session) return null;

    const now = this.now();
    if (now >= session.expiresAt || now - session.lastSeenAt >= this.idleMs) {
      session.vaultKey.fill(0);
      this.sessions.delete(key);
      return null;
    }

    session.lastSeenAt = now;
    return {
      authenticated: true,
      expiresAt: session.expiresAt,
      vaultKey: session.vaultKey,
    };
  }

  /** Public view of every live session; the secret token never leaves the store. */
  list(currentToken: string | null = null): SessionSummary[] {
    this.prune();
    const currentKey = currentToken ? hashSessionToken(currentToken) : null;
    return [...this.sessions.entries()]
      .map(([key, session]) => ({
        sid: session.sid,
        createdAt: new Date(session.createdAt).toISOString(),
        lastSeenAt: new Date(session.lastSeenAt).toISOString(),
        ip: session.ip,
        current: key === currentKey,
      }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.sid.localeCompare(b.sid));
  }

  sidForToken(token: string | null): string | null {
    if (!token) return null;
    return this.sessions.get(hashSessionToken(token))?.sid ?? null;
  }

  revokeBySid(sid: string): boolean {
    for (const [key, session] of this.sessions) {
      if (session.sid !== sid) continue;
      session.vaultKey.fill(0);
      this.sessions.delete(key);
      return true;
    }
    return false;
  }

  revoke(token: string | null): void {
    if (!token) return;
    const key = hashSessionToken(token);
    const session = this.sessions.get(key);
    if (session) session.vaultKey.fill(0);
    this.sessions.delete(key);
  }

  clear(): void {
    for (const session of this.sessions.values()) session.vaultKey.fill(0);
    this.sessions.clear();
  }

  private prune(): void {
    const now = this.now();
    for (const [key, session] of this.sessions) {
      if (now >= session.expiresAt || now - session.lastSeenAt >= this.idleMs) {
        session.vaultKey.fill(0);
        this.sessions.delete(key);
      }
    }
  }
}
