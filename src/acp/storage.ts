import type { PersistedModel } from "./register-catalog";
import { SESSION_MAX_AGE_MS, type SessionRecord, type SessionStoreLike } from "./session-sync";
import type { OpenCodeV2StorageDomain } from "./types";

const SESSION_PREFIX = "sessions/";
const CATALOG_PREFIX = "catalog/";

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseSessionRecord(raw: string): SessionRecord | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecordObject(parsed)) return undefined;
  if (typeof parsed.agySessionId !== "string" || parsed.agySessionId.length === 0) return undefined;
  if (typeof parsed.fingerprint !== "string") return undefined;
  if (!isStringArray(parsed.messageHashes)) return undefined;
  if (typeof parsed.interrupted !== "boolean") return undefined;
  if (typeof parsed.updatedAt !== "number" || !Number.isFinite(parsed.updatedAt)) return undefined;
  if (parsed.authKey !== undefined && typeof parsed.authKey !== "string") return undefined;
  if (parsed.submittedHashes !== undefined && !isStringArray(parsed.submittedHashes)) return undefined;
  if (parsed.pendingTurn !== undefined && typeof parsed.pendingTurn !== "boolean") return undefined;
  if (
    parsed.deliveredCount !== undefined &&
    (typeof parsed.deliveredCount !== "number" || !Number.isInteger(parsed.deliveredCount) || parsed.deliveredCount < 0)
  ) {
    return undefined;
  }

  return {
    agySessionId: parsed.agySessionId,
    fingerprint: parsed.fingerprint,
    ...(parsed.authKey === undefined ? {} : { authKey: parsed.authKey }),
    messageHashes: [...parsed.messageHashes],
    interrupted: parsed.interrupted,
    ...(parsed.submittedHashes === undefined ? {} : { submittedHashes: [...parsed.submittedHashes] }),
    ...(parsed.pendingTurn === undefined ? {} : { pendingTurn: parsed.pendingTurn }),
    ...(parsed.deliveredCount === undefined ? {} : { deliveredCount: parsed.deliveredCount }),
    updatedAt: parsed.updatedAt,
  };
}

function parsePersistedModel(item: unknown): PersistedModel | undefined {
  if (!isRecordObject(item)) return undefined;
  if (typeof item.modelId !== "string" || item.modelId.length === 0) return undefined;
  if (item.name !== undefined && typeof item.name !== "string") return undefined;
  if (
    item.contextLimit !== undefined &&
    (typeof item.contextLimit !== "number" || !Number.isInteger(item.contextLimit) || item.contextLimit <= 0)
  ) {
    return undefined;
  }
  if (item.hidden !== undefined && typeof item.hidden !== "boolean") return undefined;

  return {
    modelId: item.modelId,
    ...(item.name === undefined ? {} : { name: item.name }),
    ...(item.contextLimit === undefined ? {} : { contextLimit: item.contextLimit }),
    ...(item.hidden ? { hidden: true } : {}),
  };
}

function parseCatalog(raw: string): PersistedModel[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const seen = new Set<string>();
  const out: PersistedModel[] = [];
  for (const item of parsed) {
    const model = parsePersistedModel(item);
    if (!model || seen.has(model.modelId)) return undefined;
    seen.add(model.modelId);
    out.push(model);
  }
  return out;
}

/**
 * OpenCode v2 `ctx.storage` adapter for session records. Each session lives
 * under `sessions/<id>` so concurrent locations do not clobber one another.
 */
export class StorageSessionStore implements SessionStoreLike {
  constructor(
    private readonly storage: OpenCodeV2StorageDomain,
    private readonly now: () => number = Date.now,
  ) {}

  async get(id: string): Promise<SessionRecord | undefined> {
    const key = `${SESSION_PREFIX}${id}`;
    let raw: string | undefined;
    try {
      raw = await this.storage.get(key);
    } catch {
      return undefined;
    }
    if (typeof raw !== "string") return undefined;
    const record = parseSessionRecord(raw);
    if (!record) return undefined;
    if (record.updatedAt < this.now() - SESSION_MAX_AGE_MS) {
      await this.delete(id);
      return undefined;
    }
    return record;
  }

  async set(id: string, record: SessionRecord): Promise<void> {
    try {
      await this.storage.set(`${SESSION_PREFIX}${id}`, JSON.stringify(record));
    } catch {
      // Storage failures degrade gracefully without failing turns.
    }
  }

  async delete(id: string): Promise<void> {
    try {
      await this.storage.remove(`${SESSION_PREFIX}${id}`);
    } catch {
      // Storage failures degrade gracefully without failing turns.
    }
  }
}

/**
 * Per-identity persisted model catalog (including learned context limits and
 * deprecated/hidden markers) stored under `catalog/<identity>`.
 */
export class CatalogCache {
  constructor(private readonly storage: OpenCodeV2StorageDomain) {}

  async load(identity: string): Promise<PersistedModel[] | undefined> {
    let raw: string | undefined;
    try {
      raw = await this.storage.get(`${CATALOG_PREFIX}${identity}`);
    } catch {
      return undefined;
    }
    if (typeof raw !== "string") return undefined;
    return parseCatalog(raw);
  }

  async save(identity: string, models: readonly PersistedModel[]): Promise<void> {
    try {
      await this.storage.set(`${CATALOG_PREFIX}${identity}`, JSON.stringify(models));
    } catch {
      // Storage failures degrade gracefully without failing setup or turns.
    }
  }
}
