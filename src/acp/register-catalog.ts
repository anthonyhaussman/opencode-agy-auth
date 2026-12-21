import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AGY_ACP_PROVIDER_ID } from "./constants";
import type { AcpModelInfo } from "./process";
import type { OpenCodeV2Registration } from "./types";


export const AGY_ACP_PROVIDER_NAME = "Antigravity CLI (ACP)";
export const DEFAULT_CONTEXT_LIMIT = 1_048_576;

export type PersistedModel = AcpModelInfo & { hidden?: boolean };
export type PriceSource = "google" | "google-vertex" | undefined;

/**
 * `aisdk:` package URL of the placeholder module. The bundle ships it as
 * `dist/sdk-placeholder.js` next to `dist/index.js`; from source (tests) the
 * sibling is `sdk-placeholder.ts`.
 */
export function placeholderPackage(base: string = import.meta.url): string {
  const js = new URL("./sdk-placeholder.js", base);
  const url = existsSync(fileURLToPath(js)) ? js : new URL("./sdk-placeholder.ts", base);
  return `aisdk:${url.href}`;
}

// Order-insensitive: `agy models` and session/new may list the same models in a
// different order, which must not churn the catalog.
export function sameModels(a: readonly PersistedModel[], b: readonly PersistedModel[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(a.map((m) => [m.modelId, m]));
  return (
    byId.size === b.length &&
    b.every((m) => {
      const existing = byId.get(m.modelId);
      return (
        existing !== undefined &&
        existing.name === m.name &&
        existing.contextLimit === m.contextLimit &&
        Boolean(existing.hidden) === Boolean(m.hidden)
      );
    })
  );
}

function validContextLimit(limit: unknown): number | undefined {
  return typeof limit === "number" && Number.isInteger(limit) && limit > 0 ? limit : undefined;
}

/**
 * In-memory list of the models agy reports (plus deprecated models retained
 * from earlier lists for the same account). The catalog transform reads it on
 * every run; `set` asks the host to re-run the transform when the list changes.
 */
export class ModelRegistry {
  private models: PersistedModel[] = [];
  private readonly contextLimits = new Map<string, number>();

  constructor(
    private readonly reload: () => Promise<void> | void,
    private readonly log: (level: "warn", msg: string) => void,
    private readonly onPersist?: (models: PersistedModel[]) => Promise<void> | void,
  ) {}

  list(): PersistedModel[] {
    return this.models;
  }

  /** Populates models and learned context limits from cache without reloading or persisting. */
  hydrate(models: readonly PersistedModel[]): void {
    this.contextLimits.clear();
    const seen = new Set<string>();
    const normalized: PersistedModel[] = [];
    for (const m of models) {
      if (!m.modelId || seen.has(m.modelId)) continue;
      seen.add(m.modelId);
      const limit = validContextLimit(m.contextLimit);
      if (limit !== undefined) this.contextLimits.set(m.modelId, limit);
      normalized.push({
        modelId: m.modelId,
        ...(m.name === undefined ? {} : { name: m.name }),
        ...(limit === undefined ? {} : { contextLimit: limit }),
        ...(m.hidden ? { hidden: true } : {}),
      });
    }
    this.models = normalized;
  }

  /** Triggers a catalog reload and logs failures instead of throwing. */
  async reloadNow(): Promise<void> {
    try {
      await this.reload();
    } catch (err) {
      this.log("warn", `agy-acp: catalog reload failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async triggerPersist(): Promise<void> {
    if (!this.onPersist || this.models.length === 0) return;
    const snapshot = this.models.map((m) => ({ ...m }));
    try {
      await this.onPersist(snapshot);
    } catch (err) {
      this.log("warn", `agy-acp: catalog persist failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Updates the list; non-empty updates retain omitted previous models as
   * `hidden: true` (deprecated), while `set([])` clears the list. Reloads only
   * when ids, names, limits, or hidden flags changed. Returns whether it changed.
   */
  async set(models: AcpModelInfo[]): Promise<boolean> {
    if (models.length === 0) {
      if (this.models.length === 0) return false;
      this.models = [];
      await this.reloadNow();
      return true;
    }
    for (const m of models) {
      const limit = validContextLimit(m.contextLimit);
      if (limit !== undefined) this.contextLimits.set(m.modelId, limit);
    }
    const incomingIds = new Set<string>();
    const normalized: PersistedModel[] = [];
    for (const m of models) {
      if (incomingIds.has(m.modelId)) continue;
      incomingIds.add(m.modelId);
      const limit = this.contextLimits.get(m.modelId);
      normalized.push({
        modelId: m.modelId,
        ...(m.name === undefined ? {} : { name: m.name }),
        ...(limit === undefined ? {} : { contextLimit: limit }),
      });
    }
    for (const prev of this.models) {
      if (incomingIds.has(prev.modelId)) continue;
      const limit = this.contextLimits.get(prev.modelId) ?? validContextLimit(prev.contextLimit);
      normalized.push({
        modelId: prev.modelId,
        ...(prev.name === undefined ? {} : { name: prev.name }),
        ...(limit === undefined ? {} : { contextLimit: limit }),
        hidden: true,
      });
    }
    if (sameModels(this.models, normalized)) return false;
    this.models = normalized;
    await this.triggerPersist();
    await this.reloadNow();
    return true;
  }

  /** Records a model's context limit; reloads only when a registered model's effective limit changes. */
  async setContextLimit(modelId: string, size: number): Promise<boolean> {
    if (typeof size !== "number" || !Number.isFinite(size)) return false;
    const limit = Math.trunc(size);
    if (limit <= 0) return false;
    const prevKnown = this.contextLimits.get(modelId);
    if (prevKnown === limit) return false;
    const prevEffective = prevKnown ?? DEFAULT_CONTEXT_LIMIT;
    this.contextLimits.set(modelId, limit);
    const match = this.models.find((m) => m.modelId === modelId);
    if (match) {
      match.contextLimit = limit;
      await this.triggerPersist();
    }
    if (!match || limit === prevEffective) return false;
    await this.reloadNow();
    return true;
  }
}

function family(id: string): string {
  if (id.startsWith("gemini")) return "gemini";
  if (id.startsWith("claude")) return "claude";
  if (id.startsWith("gpt")) return "gpt";
  return "unknown";
}

/** Mutates an OpenCode provider record into the google-agy-acp provider. */
export function applyProviderRecord(p: any, pkg: string): void {
  p.id = AGY_ACP_PROVIDER_ID;
  p.name = AGY_ACP_PROVIDER_NAME;
  p.package = pkg;
  p.activation = "auto";
  p.integrationID = AGY_ACP_PROVIDER_ID;
  p.description = "Google Antigravity models through the local agy CLI (Agent Client Protocol)";
  // agy embeds a per-session Conversation ID at the top of the prompt, so throwaway-fork
  // warming pings always miss Gemini's prompt cache and burn cold input tokens. Default
  // warming off while letting explicit provider/user settings override it.
  const cache = p.settings?.cache;
  p.settings = {
    ...p.settings,
    cache: {
      ...cache,
      ...(cache?.warming === undefined ? { warming: false } : {}),
    },
  };
}

function cloneValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cloneValue);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) out[key] = cloneValue(entry);
    return out;
  }
  return value;
}

function lookupModelCost(upstream: unknown, modelId: string): unknown {
  if (!upstream || typeof upstream !== "object") return undefined;
  const record =
    typeof (upstream as { get?: unknown }).get === "function"
      ? (upstream as { get: (id: string) => any }).get(modelId)
      : Object.prototype.hasOwnProperty.call(upstream, modelId)
        ? (upstream as Record<string, any>)[modelId]
        : undefined;
  return record?.cost;
}

/**
 * Mutates an OpenCode model record. No variants: agy model ids already carry the
 * thinking level (`gemini-4-neon-low`), and selecting one sets agy's
 * `thought_level`. Cost defaults to zero for OAuth subscriptions and uses the
 * upstream billed cost when a non-empty cost array is supplied.
 */
export function applyModelRecord(m: any, model: PersistedModel, cost?: unknown): void {
  m.id = model.modelId;
  m.modelID = model.modelId;
  m.providerID = AGY_ACP_PROVIDER_ID;
  m.name = model.name ?? model.modelId;
  m.family = family(model.modelId);
  m.capabilities = { tools: true, temperature: false, input: ["text", "image", "audio", "video", "pdf"], output: ["text"] };
  m.limit = { context: model.contextLimit ?? DEFAULT_CONTEXT_LIMIT, output: 65_536 };
  m.cost =
    Array.isArray(cost) && cost.length > 0
      ? cloneValue(cost)
      : [{ input: 0, output: 0, cache: { read: 0, write: 0 } }];
  m.variants = [];
  m.status = model.hidden ? "deprecated" : "active";
  m.enabled = true;
}

export function isRegistration(value: unknown): value is OpenCodeV2Registration {
  return typeof value === "object" && value !== null && typeof (value as OpenCodeV2Registration).dispose === "function";
}

/** Registers the provider and its models with whichever catalog API the host exposes. */
export async function registerCatalog(
  ctx: any,
  pkg: string,
  models: () => PersistedModel[],
  priceSource?: () => PriceSource,
): Promise<OpenCodeV2Registration[]> {
  const applyModels = (target: any, upstream?: unknown): boolean => {
    if (typeof target?.update !== "function") return false;
    for (const info of models()) {
      const cost = lookupModelCost(upstream, info.modelId);
      target.update(AGY_ACP_PROVIDER_ID, info.modelId, (m: any) => applyModelRecord(m, info, cost));
    }
    return true;
  };
  // Register models in provider.transform (`editor.models.update`, OpenCode >= 2.4.0) so built-in
  // pre-plugin model transforms (e.g. `opencode.provider.claude-context-caps`) and config aliases see
  // them, falling back to model.transform only when the provider editor lacks `models.update`.
  let modelsRegisteredInProvider = false;
  let upstreamModels: unknown;
  const provider = (editor: any) => {
    editor?.update?.(AGY_ACP_PROVIDER_ID, (p: any) => applyProviderRecord(p, pkg));
    const source = priceSource?.();
    upstreamModels = source ? editor?.get?.(source)?.models : undefined;
    modelsRegisteredInProvider = applyModels(editor?.models, upstreamModels);
  };
  const model = (editor: any) => {
    if (modelsRegisteredInProvider) return;
    applyModels(editor, upstreamModels);
  };
  const handles: unknown[] = [];
  if (ctx.provider?.transform) {
    const providerHandle = await ctx.provider.transform(provider);
    handles.push(providerHandle);
    if (ctx.model?.transform) {
      try {
        handles.push(await ctx.model.transform(model));
      } catch (error) {
        if (isRegistration(providerHandle)) {
          try {
            await providerHandle.dispose();
          } catch {
            // Ignore disposer failure so the original transform error propagates.
          }
        }
        throw error;
      }
    }
  } else {
    handles.push(
      await ctx.catalog?.transform?.((draft: any) => {
        provider(draft?.provider);
        if (!modelsRegisteredInProvider) applyModels(draft?.model, upstreamModels);
      }),
    );
  }
  return handles.filter(isRegistration);
}
