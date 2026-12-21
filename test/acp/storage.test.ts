import { describe, expect, it, vi } from "vitest";
import type { SessionRecord } from "../../src/acp/session-sync";
import { CatalogCache, StorageSessionStore } from "../../src/acp/storage";
import type { OpenCodeV2StorageDomain } from "../../src/acp/types";

function memoryStorage(initial: Record<string, string> = {}): {
  storage: OpenCodeV2StorageDomain;
  map: Map<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial));
  const storage: OpenCodeV2StorageDomain = {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
    remove: async (key) => {
      map.delete(key);
    },
    scan: async (prefix = "") => {
      const out: Record<string, string> = {};
      for (const [k, v] of map.entries()) {
        if (k.startsWith(prefix)) out[k] = v;
      }
      return out;
    },
  };
  return { storage, map };
}

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    agySessionId: "agy-1",
    fingerprint: "fp-1",
    messageHashes: ["h1", "h2"],
    interrupted: false,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("StorageSessionStore", () => {
  it("reads, writes, expires records past 30 days, and deletes under sessions/<id>", async () => {
    let now = 1_700_000_000_000;
    const { storage, map } = memoryStorage();
    const store = new StorageSessionStore(storage, () => now);

    const full = makeRecord({
      authKey: "oauth-personal:none",
      submittedHashes: ["h1"],
      pendingTurn: true,
      deliveredCount: 1,
      updatedAt: now,
    });
    await store.set("ses-1", full);
    expect(map.has("sessions/ses-1")).toBe(true);
    await expect(store.get("ses-1")).resolves.toEqual(full);
    await expect(store.get("missing")).resolves.toBeUndefined();

    // Still valid right at the 30-day boundary.
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    now = full.updatedAt + thirtyDaysMs;
    await expect(store.get("ses-1")).resolves.toEqual(full);

    // Expired past 30 days: returns undefined and cleans up the key.
    now = full.updatedAt + thirtyDaysMs + 1;
    await expect(store.get("ses-1")).resolves.toBeUndefined();
    expect(map.has("sessions/ses-1")).toBe(false);

    // Explicit delete removes under sessions/<id>.
    const fresh = makeRecord({ updatedAt: now });
    await store.set("ses-2", fresh);
    expect(map.has("sessions/ses-2")).toBe(true);
    await store.delete("ses-2");
    expect(map.has("sessions/ses-2")).toBe(false);
    await expect(store.get("ses-2")).resolves.toBeUndefined();
  });

  it("works with synchronous OpenCodeV2StorageDomain implementations", async () => {
    const map = new Map<string, string>();
    const syncStorage: OpenCodeV2StorageDomain = {
      get: (k) => map.get(k),
      set: (k, v) => {
        map.set(k, v);
      },
      remove: (k) => {
        map.delete(k);
      },
    };
    const now = 1_700_000_000_000;
    const store = new StorageSessionStore(syncStorage, () => now);
    const rec = makeRecord({ updatedAt: now });
    await store.set("s1", rec);
    await expect(store.get("s1")).resolves.toEqual(rec);
    await store.delete("s1");
    await expect(store.get("s1")).resolves.toBeUndefined();
  });

  it("degrades gracefully on corrupt JSON, invalid shapes, or storage errors", async () => {
    const now = 1_700_000_000_000;
    const invalidPayloads: Record<string, string> = {
      "sessions/bad-json": "{not json",
      "sessions/array": "[]",
      "sessions/null": "null",
      "sessions/empty-id": JSON.stringify(makeRecord({ agySessionId: "" })),
      "sessions/bad-fp": JSON.stringify({ ...makeRecord(), fingerprint: 123 }),
      "sessions/bad-hashes": JSON.stringify({ ...makeRecord(), messageHashes: [123] }),
      "sessions/bad-interrupted": JSON.stringify({ ...makeRecord(), interrupted: "no" }),
      "sessions/bad-updated": JSON.stringify({ ...makeRecord(), updatedAt: "soon" }),
      "sessions/bad-authKey": JSON.stringify({ ...makeRecord(), authKey: 42 }),
      "sessions/bad-submitted": JSON.stringify({ ...makeRecord(), submittedHashes: [null] }),
      "sessions/bad-pending": JSON.stringify({ ...makeRecord(), pendingTurn: 1 }),
      "sessions/bad-delivered": JSON.stringify({ ...makeRecord(), deliveredCount: -1 }),
      "sessions/bad-delivered-float": JSON.stringify({ ...makeRecord(), deliveredCount: 1.5 }),
    };
    const { storage } = memoryStorage(invalidPayloads);
    const store = new StorageSessionStore(storage, () => now);

    for (const key of Object.keys(invalidPayloads)) {
      const id = key.slice("sessions/".length);
      await expect(store.get(id)).resolves.toBeUndefined();
    }

    // Async rejection errors degrade cleanly.
    const rejecting: OpenCodeV2StorageDomain = {
      get: vi.fn(async () => {
        throw new Error("storage read failed");
      }),
      set: vi.fn(async () => {
        throw new Error("storage write failed");
      }),
      remove: vi.fn(async () => {
        throw new Error("storage remove failed");
      }),
    };
    const brokenAsync = new StorageSessionStore(rejecting, () => now);
    await expect(brokenAsync.get("s1")).resolves.toBeUndefined();
    await expect(brokenAsync.set("s1", makeRecord({ updatedAt: now }))).resolves.toBeUndefined();
    await expect(brokenAsync.delete("s1")).resolves.toBeUndefined();

    // Synchronous throw errors degrade cleanly.
    const throwing: OpenCodeV2StorageDomain = {
      get: () => {
        throw new Error("sync get boom");
      },
      set: () => {
        throw new Error("sync set boom");
      },
      remove: () => {
        throw new Error("sync remove boom");
      },
    };
    const brokenSync = new StorageSessionStore(throwing, () => now);
    await expect(brokenSync.get("s1")).resolves.toBeUndefined();
    await expect(brokenSync.set("s1", makeRecord({ updatedAt: now }))).resolves.toBeUndefined();
    await expect(brokenSync.delete("s1")).resolves.toBeUndefined();

    // Expired record whose remove() throws still returns undefined without failing.
    const removeFails: OpenCodeV2StorageDomain = {
      get: async () => JSON.stringify(makeRecord({ updatedAt: 0 })),
      set: async () => {},
      remove: async () => {
        throw new Error("remove boom");
      },
    };
    const expiredBroken = new StorageSessionStore(removeFails, () => now);
    await expect(expiredBroken.get("s1")).resolves.toBeUndefined();
  });
});

describe("CatalogCache", () => {
  it("saves and loads per-identity model lists including contextLimit and hidden flags", async () => {
    const { storage, map } = memoryStorage();
    const cache = new CatalogCache(storage);

    await expect(cache.load("none")).resolves.toBeUndefined();

    const accountA = [
      { modelId: "gemini-4-neon-high", name: "Gemini 4", contextLimit: 1_048_576 },
      { modelId: "gemini-3-old", name: "Gemini 3", contextLimit: 500_000, hidden: true },
      { modelId: "m-minimal" },
    ];
    const accountB = [{ modelId: "claude-sonnet-4-6", name: "Claude", contextLimit: 1_000_000 }];

    await cache.save("none", accountA);
    await cache.save("credential:c1#key:abc", accountB);

    expect(map.has("catalog/none")).toBe(true);
    expect(map.has("catalog/credential:c1#key:abc")).toBe(true);

    await expect(cache.load("none")).resolves.toEqual(accountA);
    await expect(cache.load("credential:c1#key:abc")).resolves.toEqual(accountB);
  });

  it("degrades gracefully on corrupt JSON, invalid shapes, or storage errors", async () => {
    const invalidPayloads: Record<string, string> = {
      "catalog/bad-json": "{broken",
      "catalog/object": JSON.stringify({ modelId: "m1" }),
      "catalog/null": "null",
      "catalog/non-object-entry": JSON.stringify(["m1"]),
      "catalog/empty-id": JSON.stringify([{ modelId: "" }]),
      "catalog/missing-id": JSON.stringify([{ name: "No ID" }]),
      "catalog/bad-name": JSON.stringify([{ modelId: "m1", name: 123 }]),
      "catalog/bad-limit-zero": JSON.stringify([{ modelId: "m1", contextLimit: 0 }]),
      "catalog/bad-limit-float": JSON.stringify([{ modelId: "m1", contextLimit: 1.5 }]),
      "catalog/bad-hidden": JSON.stringify([{ modelId: "m1", hidden: "yes" }]),
      "catalog/duplicate-id": JSON.stringify([{ modelId: "m1" }, { modelId: "m1" }]),
    };
    const { storage } = memoryStorage(invalidPayloads);
    const cache = new CatalogCache(storage);

    for (const key of Object.keys(invalidPayloads)) {
      const identity = key.slice("catalog/".length);
      await expect(cache.load(identity)).resolves.toBeUndefined();
    }

    const throwing: OpenCodeV2StorageDomain = {
      get: async () => {
        throw new Error("boom");
      },
      set: async () => {
        throw new Error("boom");
      },
      remove: async () => {},
    };
    const broken = new CatalogCache(throwing);
    await expect(broken.load("none")).resolves.toBeUndefined();
    await expect(broken.save("none", [{ modelId: "m1" }])).resolves.toBeUndefined();
  });
});
