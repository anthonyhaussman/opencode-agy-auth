import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AGY_ACP_PROVIDER_ID } from "./constants";
import type { AcpModelInfo } from "./process";
import type { OpenCodeV2Registration } from "./types";


export const AGY_ACP_PROVIDER_NAME = "Antigravity CLI (ACP)";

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
function sameModels(a: readonly AcpModelInfo[], b: readonly AcpModelInfo[]): boolean {
  if (a.length !== b.length) return false;
  const names = new Map(a.map((m) => [m.modelId, m.name]));
  return names.size === b.length && b.every((m) => names.has(m.modelId) && names.get(m.modelId) === m.name);
}

/**
 * In-memory list of the models agy reports. The catalog transform reads it on
 * every run; `set` asks the host to re-run the transform when the list changes.
 * Nothing is persisted: when agy cannot be asked, the provider has no models.
 */
export class ModelRegistry {
  private models: AcpModelInfo[] = [];

  constructor(
    private readonly reload: () => Promise<void> | void,
    private readonly log: (level: "warn", msg: string) => void,
  ) {}

  list(): AcpModelInfo[] {
    return this.models;
  }

  /** Replaces the list; reloads the catalog only when ids or names changed. Returns whether it changed. */
  async set(models: AcpModelInfo[]): Promise<boolean> {
    if (sameModels(this.models, models)) return false;
    this.models = models.map((m) => ({ ...m }));
    try {
      await this.reload();
    } catch (err) {
      this.log("warn", `agy-acp: catalog reload failed: ${err instanceof Error ? err.message : String(err)}`);
    }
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
}

/**
 * Mutates an OpenCode model record. No variants: agy model ids already carry the
 * thinking level (`gemini-4-neon-low`), and selecting one sets agy's
 * `thought_level`. Cost is zero: agy bills the Google account, not OpenCode.
 */
export function applyModelRecord(m: any, model: AcpModelInfo): void {
  m.id = model.modelId;
  m.modelID = model.modelId;
  m.providerID = AGY_ACP_PROVIDER_ID;
  m.name = model.name ?? model.modelId;
  m.family = family(model.modelId);
  m.capabilities = { tools: true, input: ["text", "image"], output: ["text"] };
  m.limit = { context: 1_048_576, output: 65_536 };
  m.cost = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }];
  m.variants = [];
  m.status = "active";
  m.enabled = true;
}

export function isRegistration(value: unknown): value is OpenCodeV2Registration {
  return typeof value === "object" && value !== null && typeof (value as OpenCodeV2Registration).dispose === "function";
}

/** Registers the provider and its models with whichever catalog API the host exposes. */
export async function registerCatalog(
  ctx: any,
  pkg: string,
  models: () => AcpModelInfo[],
): Promise<OpenCodeV2Registration[]> {
  const provider = (editor: any) => editor?.update?.(AGY_ACP_PROVIDER_ID, (p: any) => applyProviderRecord(p, pkg));
  const model = (editor: any) => {
    for (const info of models()) editor?.update?.(AGY_ACP_PROVIDER_ID, info.modelId, (m: any) => applyModelRecord(m, info));
  };
  const handles: unknown[] = [];
  if (ctx.provider?.transform && ctx.model?.transform) {
    const providerHandle = await ctx.provider.transform(provider);
    handles.push(providerHandle);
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
  } else {
    handles.push(
      await ctx.catalog?.transform?.((draft: any) => {
        provider(draft?.provider);
        model(draft?.model);
      }),
    );
  }
  return handles.filter(isRegistration);
}
