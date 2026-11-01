import type { AppDatabase } from "./database.js";
import { AuthError } from "./errors.js";
import type { RuntimeVault } from "./runtime-vault.js";
import {
  createPasswordMaterial,
  rotatePasswordMaterial,
  unlockVault,
  type PasswordRecord,
  type VaultEnvelope,
} from "./security.js";
import type { SessionStore } from "./session-store.js";

export { AuthError } from "./errors.js";

/** 数据保护凭据固定为 4 位数字 PIN。 */
const PIN_PATTERN = /^\d{4}$/;

const PASSWORD_META_KEY = "auth.password.v1";
const VAULT_META_KEY = "auth.vault-envelope.v1";
const INITIALIZED_AT_KEY = "auth.initialized-at";

export interface AuthState {
  initialized: boolean;
  authenticated: boolean;
  sessionExpiresAt: string | null;
}

export class AuthService {
  private generation = 0;
  constructor(
    private readonly database: AppDatabase,
    private readonly sessions: SessionStore,
    private readonly runtimeVault: RuntimeVault,
  ) {}

  isInitialized(): boolean {
    return Boolean(this.database.getMeta(PASSWORD_META_KEY) && this.database.getMeta(VAULT_META_KEY));
  }

  state(token: string | null): AuthState {
    const initialized = this.isInitialized();
    const session = initialized ? this.sessions.get(token) : null;
    return {
      initialized,
      authenticated: Boolean(session),
      sessionExpiresAt: session ? new Date(session.expiresAt).toISOString() : null,
    };
  }

  async setup(password: string, confirmPassword: string, ip = "unknown"): Promise<{ token: string; expiresAt: number }> {
    if (this.isInitialized()) throw new AuthError("already_initialized", 409, "数据保护 PIN 已经初始化。");
    this.validatePin(password, confirmPassword);

    const generation = this.generation;
    const material = await createPasswordMaterial(password);
    try {
      this.requireGeneration(generation);
      this.database.transaction(() => {
        if (this.isInitialized()) throw new AuthError("already_initialized", 409, "数据保护 PIN 已经初始化。");
        this.database.setMeta(PASSWORD_META_KEY, JSON.stringify(material.passwordRecord));
        this.database.setMeta(VAULT_META_KEY, JSON.stringify(material.vaultEnvelope));
        this.database.setMeta(INITIALIZED_AT_KEY, new Date().toISOString());
      });
      this.runtimeVault.unlock(material.vaultKey);
      return this.sessions.create(material.vaultKey, ip);
    } finally {
      material.vaultKey.fill(0);
    }
  }

  async unlock(password: string, ip = "unknown"): Promise<{ token: string; expiresAt: number }> {
    if (!this.isInitialized()) throw new AuthError("not_initialized", 409, "请先创建数据保护 PIN。");
    // 格式不合法直接拒绝，避免无谓的 scrypt 计算；不计入解锁失败限速。
    if (!PIN_PATTERN.test(password)) throw new AuthError("pin_format", 400, "请输入 4 位数字 PIN。");

    const generation = this.generation;
    const passwordRecord = this.parseMeta<PasswordRecord>(PASSWORD_META_KEY);
    const vaultEnvelope = this.parseMeta<VaultEnvelope>(VAULT_META_KEY);
    const vaultKey = await unlockVault(password, passwordRecord, vaultEnvelope);
    if (!vaultKey) {
      this.requireGeneration(generation);
      throw new AuthError("invalid_password", 401, "PIN 错误，请重试。");
    }

    try {
      this.requireGeneration(generation);
      this.runtimeVault.unlock(vaultKey);
      return this.sessions.create(vaultKey, ip);
    } finally {
      vaultKey.fill(0);
    }
  }

  /**
   * Rotate the data PIN WITHOUT rotating the DEK: the current password is
   * verified exactly like unlock, then a fresh salt/verifier/KEK re-wraps the
   * same vault key. Sessions, the runtime lease and encrypted secrets survive.
   */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    if (!this.isInitialized()) throw new AuthError("not_initialized", 409, "请先创建数据保护 PIN。");
    // 与 unlock 相同：格式不合法直接拒绝，不消耗解锁失败限速。
    if (!PIN_PATTERN.test(currentPassword) || !PIN_PATTERN.test(newPassword)) {
      throw new AuthError("pin_format", 400, "请输入 4 位数字 PIN。");
    }

    const generation = this.generation;
    const passwordRecord = this.parseMeta<PasswordRecord>(PASSWORD_META_KEY);
    const vaultEnvelope = this.parseMeta<VaultEnvelope>(VAULT_META_KEY);
    const vaultKey = await unlockVault(currentPassword, passwordRecord, vaultEnvelope);
    if (!vaultKey) {
      this.requireGeneration(generation);
      throw new AuthError("invalid_password", 401, "PIN 错误，请重试。");
    }

    try {
      const rotated = await rotatePasswordMaterial(newPassword, vaultKey);
      this.requireGeneration(generation);
      this.database.transaction(() => {
        this.database.setMeta(PASSWORD_META_KEY, JSON.stringify(rotated.passwordRecord));
        this.database.setMeta(VAULT_META_KEY, JSON.stringify(rotated.vaultEnvelope));
      });
    } finally {
      vaultKey.fill(0);
    }
  }

  /** Manual lock is global: revoke every browser session and wipe the runtime DEK lease. */
  lock(): void {
    this.generation += 1;
    this.sessions.clear();
    this.runtimeVault.lock();
  }

  private requireGeneration(generation: number): void {
    if (generation !== this.generation) {
      throw new AuthError("auth_cancelled", 409, "控制台已锁定，请重新解锁。");
    }
  }

  private validatePin(password: string, confirmPassword: string): void {
    if (!PIN_PATTERN.test(password)) throw new AuthError("pin_format", 400, "数据保护 PIN 需要恰好 4 位数字。");
    if (password !== confirmPassword) throw new AuthError("password_mismatch", 400, "两次输入的 PIN 不一致。");
  }

  private parseMeta<T>(key: string): T {
    const raw = this.database.getMeta(key);
    if (!raw) throw new AuthError("vault_corrupt", 500, "本地安全数据不完整。");
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new AuthError("vault_corrupt", 500, "本地安全数据无法解析。");
    }
  }
}
