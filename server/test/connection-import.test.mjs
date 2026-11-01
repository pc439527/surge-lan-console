import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionService } from "../dist/connection-service.js";
import { AppDatabase } from "../dist/database.js";
import { SecretVault } from "../dist/secret-vault.js";

function legacyItem(index) {
  return {
    id: `legacy-${String(index).padStart(3, "0")}`,
    name: `Router ${index}`,
    protocol: "http",
    host: "192.168.50.10",
    port: 6171,
    platform: "ios",
    apiKey: `key-${index}`,
  };
}

test("importLegacy maps legacy payloads, preserves ids and stores the key in the Vault", () => {
  const db = new AppDatabase(":memory:");
  const service = new ConnectionService(db, new SecretVault(db));
  const vaultKey = Buffer.alloc(32, 5);
  try {
    const result = service.importLegacy([
      legacyItem(1),
      { id: "legacy-no-key", name: "No Key", protocol: "https", host: "192.168.50.11", port: 6171, platform: null },
    ], vaultKey);
    assert.deepEqual(result, { imported: 2, skipped: 0 });

    const list = service.list();
    assert.equal(list.length, 2);
    const first = list.find((item) => item.id === "legacy-001");
    assert.ok(first, "the legacy id is preserved for a one-time migration");
    assert.equal(first.name, "Router 1");
    assert.equal(first.protocol, "http");
    assert.equal(first.host, "192.168.50.10");
    assert.equal(first.port, 6171);
    assert.equal(first.platform, "ios");
    assert.equal(first.hasApiKey, true);
    const keyless = list.find((item) => item.id === "legacy-no-key");
    assert.equal(keyless.hasApiKey, false);
    assert.equal(service.getCredentials("legacy-001", vaultKey).apiKey, "key-1");
  } finally {
    db.close();
  }
});

test("importLegacy enforces the 100-item cap and skips already-imported ids", () => {
  const db = new AppDatabase(":memory:");
  const service = new ConnectionService(db, new SecretVault(db));
  const vaultKey = Buffer.alloc(32, 5);
  try {
    const bulk = Array.from({ length: 105 }, (_, index) => legacyItem(index));
    const result = service.importLegacy(bulk, vaultKey);
    assert.equal(result.imported, 100, "only the first 100 legacy entries are imported");
    assert.equal(result.skipped, 0);
    assert.equal(service.list().length, 100);

    const again = service.importLegacy([legacyItem(0), legacyItem(1)], vaultKey);
    assert.deepEqual(again, { imported: 0, skipped: 2 });
    assert.equal(service.list().length, 100);
  } finally {
    db.close();
  }
});

test("importLegacy rejects malformed legacy entries", () => {
  const db = new AppDatabase(":memory:");
  const service = new ConnectionService(db, new SecretVault(db));
  const vaultKey = Buffer.alloc(32, 5);
  try {
    assert.throws(
      () => service.importLegacy([{ ...legacyItem(1), name: "   " }], vaultKey),
      (error) => error?.code === "invalid_connection",
    );
    assert.throws(
      () => service.importLegacy([{ ...legacyItem(1), port: 99_999 }], vaultKey),
      (error) => error?.code === "invalid_connection",
    );
    assert.equal(service.list().length, 0);
  } finally {
    db.close();
  }
});
