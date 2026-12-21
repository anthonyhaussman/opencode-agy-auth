import { describe, expect, it, vi } from "vitest";
import { AGY_ACP_PROVIDER_ID } from "../../src/acp/constants";
import {
  applyModelRecord,
  applyProviderRecord,
  DEFAULT_CONTEXT_LIMIT,
  ModelRegistry,
  registerCatalog,
  type PriceSource,
} from "../../src/acp/register-catalog";

const A = [{ modelId: "m1", name: "Model One" }, { modelId: "m2" }];

describe("ModelRegistry", () => {
  it("list() is empty initially", () => {
    expect(new ModelRegistry(vi.fn(), vi.fn()).list()).toEqual([]);
  });

  it("set with a new list updates list() and calls reload once", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await expect(reg.set(A)).resolves.toBe(true);
    expect(reg.list()).toEqual(A);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("set with an identical list does not call reload", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    await expect(reg.set(A.map((m) => ({ ...m })))).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("set with the same models in another order does not call reload", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    await expect(reg.set([...A].reverse())).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual(A);
  });

  it("set with the same ids in another order and a changed name calls reload", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    await expect(reg.set([{ modelId: "m2" }, { modelId: "m1", name: "Renamed" }])).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("set with the same ids but a changed name calls reload", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    await expect(reg.set([{ modelId: "m1", name: "Renamed" }, { modelId: "m2" }])).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(reg.list()[0]?.name).toBe("Renamed");
  });

  it("set with an empty list after models clears them and reloads", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    await expect(reg.set([])).resolves.toBe(true);
    expect(reg.list()).toEqual([]);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("reload rejection is logged, not thrown", async () => {
    const log = vi.fn();
    const reg = new ModelRegistry(() => Promise.reject(new Error("boom")), log);
    await expect(reg.set(A)).resolves.toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toBe("warn");
    expect(log.mock.calls[0]?.[1]).toContain("catalog reload");
    expect(log.mock.calls[0]?.[1]).toContain("boom");
  });

  it("synchronous reload throw is logged, not thrown", async () => {
    const log = vi.fn();
    const reg = new ModelRegistry(() => {
      throw new Error("sync");
    }, log);
    await expect(reg.set(A)).resolves.toBe(true);
    expect(log.mock.calls[0]?.[1]).toContain("catalog reload");
  });

  it("does not hold onto the caller's array", async () => {
    const reg = new ModelRegistry(vi.fn(), vi.fn());
    const input = [...A];
    await reg.set(input);
    input.push({ modelId: "m3" });
    expect(reg.list()).toHaveLength(2);
  });

  it("setContextLimit ignores 0, negative, NaN, Infinity, non-numbers, and fractional < 1 values", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    reload.mockClear();

    for (const invalid of [
      0,
      -1,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0.5,
      "1000" as unknown as number,
    ]) {
      await expect(reg.setContextLimit("m1", invalid)).resolves.toBe(false);
    }
    expect(reload).not.toHaveBeenCalled();
    expect(reg.list()).toEqual(A);
  });

  it("setContextLimit does not reload on first call with DEFAULT_CONTEXT_LIMIT or repeated identical values", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    reload.mockClear();

    await expect(reg.setContextLimit("m1", DEFAULT_CONTEXT_LIMIT)).resolves.toBe(false);
    expect(reg.list()[0]?.contextLimit).toBe(DEFAULT_CONTEXT_LIMIT);
    await expect(reg.setContextLimit("m1", DEFAULT_CONTEXT_LIMIT)).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();

    // Subsequent set() without contextLimit preserves the recorded default without reloading.
    await expect(reg.set(A)).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("setContextLimit reloads once for a non-default size and persists across subsequent set() calls", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set([{ modelId: "claude-sonnet", name: "Claude" }]);
    reload.mockClear();

    await expect(reg.setContextLimit("claude-sonnet", 1_000_000)).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual([{ modelId: "claude-sonnet", name: "Claude", contextLimit: 1_000_000 }]);

    // Repeated identical value does not reload.
    await expect(reg.setContextLimit("claude-sonnet", 1_000_000)).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // Subsequent set() without contextLimit preserves the learned limit without reloading.
    await expect(reg.set([{ modelId: "claude-sonnet", name: "Claude" }])).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual([{ modelId: "claude-sonnet", name: "Claude", contextLimit: 1_000_000 }]);

    // Truncates fractional positive numbers and reloads only if changed.
    await expect(reg.setContextLimit("claude-sonnet", 1_000_000.9)).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    // Changing back to DEFAULT_CONTEXT_LIMIT reloads once.
    await expect(reg.setContextLimit("claude-sonnet", DEFAULT_CONTEXT_LIMIT)).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(reg.list()).toEqual([{ modelId: "claude-sonnet", name: "Claude", contextLimit: DEFAULT_CONTEXT_LIMIT }]);
  });

  it("setContextLimit records limit for an unknown model and applies it when set() later introduces it", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());

    await expect(reg.setContextLimit("claude-sonnet", 1_000_000)).resolves.toBe(false);
    await expect(reg.setContextLimit("m-unnamed", 500_000)).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();

    await expect(reg.set([{ modelId: "claude-sonnet", name: "Claude" }, { modelId: "m-unnamed" }])).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual([
      { modelId: "claude-sonnet", name: "Claude", contextLimit: 1_000_000 },
      { modelId: "m-unnamed", contextLimit: 500_000 },
    ]);
    expect("name" in reg.list()[1]!).toBe(false);
  });

  it("set() seeds contextLimits from valid incoming positive integer limits and reloads on limit changes", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());

    await expect(
      reg.set([
        { modelId: "m1", name: "M1", contextLimit: 1_000_000 },
        { modelId: "m2", contextLimit: 0 },
        { modelId: "m3", contextLimit: 1.5 },
      ]),
    ).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual([
      { modelId: "m1", name: "M1", contextLimit: 1_000_000 },
      { modelId: "m2" },
      { modelId: "m3" },
    ]);

    // Updating only contextLimit via set() triggers reload.
    await expect(
      reg.set([
        { modelId: "m1", name: "M1", contextLimit: 2_000_000 },
        { modelId: "m2" },
        { modelId: "m3" },
      ]),
    ).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(reg.list()[0]?.contextLimit).toBe(2_000_000);
  });

  it("setContextLimit logs reload failure cleanly without throwing", async () => {
    const log = vi.fn();
    const reload = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("reload boom"));
    const reg = new ModelRegistry(reload, log);
    await reg.set([{ modelId: "claude-sonnet", name: "Claude" }]);

    await expect(reg.setContextLimit("claude-sonnet", 1_000_000)).resolves.toBe(true);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toBe("warn");
    expect(log.mock.calls[0]?.[1]).toContain("catalog reload");
    expect(log.mock.calls[0]?.[1]).toContain("reload boom");
  });

  it("retains previously listed models as deprecated (hidden) when omitted from a newer non-empty agy models list", async () => {
    const reload = vi.fn();
    const onPersist = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn(), onPersist);
    await reg.set(A);
    await reg.setContextLimit("m2", 500_000);
    reload.mockClear();
    onPersist.mockClear();

    await expect(reg.set([A[0]!, { modelId: "m3", name: "Model Three" }])).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual([
      { modelId: "m1", name: "Model One" },
      { modelId: "m3", name: "Model Three" },
      { modelId: "m2", contextLimit: 500_000, hidden: true },
    ]);
    expect(onPersist).toHaveBeenCalledTimes(1);
    expect(onPersist).toHaveBeenCalledWith(reg.list());

    // Repeating the same active list keeps m2 hidden without reloading or persisting again.
    await expect(reg.set([A[0]!, { modelId: "m3", name: "Model Three" }, { modelId: "m3", name: "Dup" }])).resolves.toBe(
      false,
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onPersist).toHaveBeenCalledTimes(1);
  });

  it("clears list (including deprecated models) when set([]) is called without calling onPersist", async () => {
    const reload = vi.fn();
    const onPersist = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn(), onPersist);
    await reg.set(A);
    await reg.set([A[0]!]);
    expect(reg.list()).toEqual([A[0]!, { modelId: "m2", hidden: true }]);
    reload.mockClear();
    onPersist.mockClear();

    await expect(reg.set([])).resolves.toBe(true);
    expect(reg.list()).toEqual([]);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(onPersist).not.toHaveBeenCalled();

    // Repeated set([]) is a no-op.
    await expect(reg.set([])).resolves.toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("un-deprecates a model when it reappears in agy models", async () => {
    const reload = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn());
    await reg.set(A);
    await reg.set([A[0]!]);
    expect(reg.list()).toEqual([A[0]!, { modelId: "m2", hidden: true }]);
    reload.mockClear();

    await expect(reg.set(A)).resolves.toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reg.list()).toEqual(A);
  });

  it("hydrate populates list and contextLimits without triggering reload or onPersist, and resets prior contextLimits", async () => {
    const reload = vi.fn();
    const onPersist = vi.fn();
    const reg = new ModelRegistry(reload, vi.fn(), onPersist);

    await reg.setContextLimit("m-prior", 250_000);
    const input = [
      { modelId: "m1", name: "Model One", contextLimit: 500_000 },
      { modelId: "m2", name: "Old", hidden: true },
    ];
    reg.hydrate(input);
    input.push({ modelId: "m3", name: "Mutated" });

    expect(reload).not.toHaveBeenCalled();
    expect(onPersist).not.toHaveBeenCalled();
    expect(reg.list()).toEqual([
      { modelId: "m1", name: "Model One", contextLimit: 500_000 },
      { modelId: "m2", name: "Old", hidden: true },
    ]);

    // Matching set() preserves hydrated contextLimit and hidden model without reloading.
    await expect(reg.set([{ modelId: "m1", name: "Model One" }])).resolves.toBe(false);
    expect(reload).not.toHaveBeenCalled();

    // Prior account's contextLimit was cleared by hydrate.
    await expect(reg.set([{ modelId: "m1", name: "Model One" }, { modelId: "m-prior" }])).resolves.toBe(true);
    expect(reg.list().find((m) => m.modelId === "m-prior")?.contextLimit).toBeUndefined();
  });

  it("onPersist runs on setContextLimit and logs persist failures without throwing", async () => {
    const log = vi.fn();
    const onPersist = vi
      .fn()
      .mockRejectedValueOnce(new Error("async persist fail"))
      .mockImplementationOnce(() => {
        throw new Error("sync persist fail");
      });
    const reg = new ModelRegistry(vi.fn(), log, onPersist);

    await expect(reg.set([{ modelId: "claude-sonnet", name: "Claude" }])).resolves.toBe(true);
    await expect(reg.setContextLimit("claude-sonnet", 1_000_000)).resolves.toBe(true);
    expect(onPersist).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0]?.[1]).toContain("catalog persist");
    expect(log.mock.calls[1]?.[1]).toContain("catalog persist");
  });
});

describe("applyProviderRecord", () => {
  it("defaults settings.cache.warming to false while preserving existing settings", () => {
    const empty: any = {};
    applyProviderRecord(empty, "aisdk:x");
    expect(empty.settings).toEqual({ cache: { warming: false } });

    const withOther: any = { settings: { timeout: 60_000, cache: { ttl: "5m" } } };
    applyProviderRecord(withOther, "aisdk:x");
    expect(withOther.settings).toEqual({ timeout: 60_000, cache: { ttl: "5m", warming: false } });
  });

  it("preserves an explicit settings.cache.warming override", () => {
    const enabled: any = { settings: { cache: { warming: true } } };
    applyProviderRecord(enabled, "aisdk:x");
    expect(enabled.settings).toEqual({ cache: { warming: true } });

    const custom: any = { settings: { cache: { warming: { interval: "3m" } } } };
    applyProviderRecord(custom, "aisdk:x");
    expect(custom.settings).toEqual({ cache: { warming: { interval: "3m" } } });
  });
});

describe("applyModelRecord", () => {
  it("sets capabilities.temperature to false and defaults limit.context to DEFAULT_CONTEXT_LIMIT", () => {
    const record: any = {};
    applyModelRecord(record, { modelId: "gemini-4-neon-high", name: "Gemini 4" });
    expect(DEFAULT_CONTEXT_LIMIT).toBe(1_048_576);
    expect(record.capabilities).toEqual({
      tools: true,
      temperature: false,
      input: ["text", "image", "audio", "video", "pdf"],
      output: ["text"],
    });
    expect(record.limit).toEqual({ context: DEFAULT_CONTEXT_LIMIT, output: 65_536 });
  });

  it("uses model.contextLimit when provided", () => {
    const record: any = {};
    applyModelRecord(record, { modelId: "claude-sonnet-4-6", name: "Claude", contextLimit: 1_000_000 });
    expect(record.capabilities).toEqual({
      tools: true,
      temperature: false,
      input: ["text", "image", "audio", "video", "pdf"],
      output: ["text"],
    });
    expect(record.limit).toEqual({ context: 1_000_000, output: 65_536 });
  });

  it("sets status to deprecated when hidden is true and active otherwise", () => {
    const activeRecord: any = {};
    applyModelRecord(activeRecord, { modelId: "m1", name: "Active" });
    expect(activeRecord.status).toBe("active");

    const deprecatedRecord: any = {};
    applyModelRecord(deprecatedRecord, { modelId: "m2", name: "Deprecated", hidden: true });
    expect(deprecatedRecord.status).toBe("deprecated");
    expect(deprecatedRecord.enabled).toBe(true);
  });
});

describe("registerCatalog", () => {
  it("registers exactly registry.list()", async () => {
    let transform: ((draft: any) => void) | undefined;
    const ctx = { catalog: { transform: (fn: (draft: any) => void) => void (transform = fn) } };
    const reg = new ModelRegistry(vi.fn(), vi.fn());
    await registerCatalog(ctx, "aisdk:x", () => reg.list());

    const run = () => {
      const update = vi.fn();
      transform?.({ provider: { update: vi.fn() }, model: { update } });
      return update.mock.calls.map((c) => [c[0], c[1]]);
    };

    expect(run()).toEqual([]);
    await reg.set(A);
    expect(run()).toEqual([
      [AGY_ACP_PROVIDER_ID, "m1"],
      [AGY_ACP_PROVIDER_ID, "m2"],
    ]);
  });

  it("awaits and returns disposer handles from catalog or provider/model transforms", async () => {
    const catalogDispose = vi.fn();
    const catalogHandles = await registerCatalog(
      { catalog: { transform: async () => ({ dispose: catalogDispose }) } },
      "aisdk:x",
      () => [],
    );
    expect(catalogHandles).toHaveLength(1);
    await catalogHandles[0]!.dispose();
    expect(catalogDispose).toHaveBeenCalledTimes(1);

    const providerDispose = vi.fn();
    const modelDispose = vi.fn();
    const splitHandles = await registerCatalog(
      {
        provider: { transform: async () => ({ dispose: providerDispose }) },
        model: { transform: () => ({ dispose: modelDispose }) },
      },
      "aisdk:x",
      () => [],
    );
    expect(splitHandles).toHaveLength(2);
    for (const handle of splitHandles) await handle.dispose();
    expect(providerDispose).toHaveBeenCalledTimes(1);
    expect(modelDispose).toHaveBeenCalledTimes(1);
  });

  it("disposes the provider handle if model.transform fails", async () => {
    const providerDispose = vi.fn(async () => {});
    await expect(
      registerCatalog(
        {
          provider: { transform: async () => ({ dispose: providerDispose }) },
          model: {
            transform: async () => {
              throw new Error("model transform failed");
            },
          },
        },
        "aisdk:x",
        () => [],
      ),
    ).rejects.toThrow("model transform failed");
    expect(providerDispose).toHaveBeenCalledTimes(1);

    const throwingDispose = vi.fn(async () => {
      throw new Error("dispose failed");
    });
    await expect(
      registerCatalog(
        {
          provider: { transform: async () => ({ dispose: throwingDispose }) },
          model: {
            transform: async () => {
              throw new Error("model transform failed");
            },
          },
        },
        "aisdk:x",
        () => [],
      ),
    ).rejects.toThrow("model transform failed");
    expect(throwingDispose).toHaveBeenCalledTimes(1);
  });

  it("registers provider before models via provider editor.models.update and leaves pre-plugin model transforms untouched", async () => {
    let providerTransform: ((editor: any) => void) | undefined;
    let modelTransform: ((editor: any) => void) | undefined;
    const ctx = {
      provider: { transform: (fn: (editor: any) => void) => void (providerTransform = fn) },
      model: { transform: (fn: (editor: any) => void) => void (modelTransform = fn) },
    };
    const reg = new ModelRegistry(vi.fn(), vi.fn());
    await reg.set([
      { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    ]);
    await registerCatalog(ctx, "aisdk:x", () => reg.list());

    const order: string[] = [];
    const providers = new Map<string, any>();
    const models = new Map<string, any>();
    const modelsEditor = {
      tag: "provider-models",
      update(this: { tag: string }, pid: string, mid: string, fn: (m: any) => void) {
        expect(this.tag).toBe("provider-models");
        order.push(`model:${mid}`);
        const record: any = { id: mid, providerID: pid };
        fn(record);
        models.set(`${pid}/${mid}`, record);
      },
    };
    providerTransform?.({
      update(pid: string, fn: (p: any) => void) {
        order.push(`provider:${pid}`);
        const record: any = { id: pid };
        fn(record);
        providers.set(pid, record);
      },
      models: modelsEditor,
    });

    expect(order).toEqual([
      `provider:${AGY_ACP_PROVIDER_ID}`,
      "model:claude-opus-5-5-high",
      "model:gemini-4-neon-high",
    ]);
    expect(providers.get(AGY_ACP_PROVIDER_ID).package).toBe("aisdk:x");
    const claude = models.get(`${AGY_ACP_PROVIDER_ID}/claude-opus-5-5-high`);
    expect(claude.family).toBe("claude");
    expect(claude.limit).toEqual({ context: DEFAULT_CONTEXT_LIMIT, output: 65_536 });

    // Simulate OpenCode's built-in pre model.transform (opencode.provider.claude-context-caps).
    claude.limit = { ...claude.limit, context: 432_000 };

    const modelUpdate = vi.fn();
    modelTransform?.({ update: modelUpdate });
    expect(modelUpdate).not.toHaveBeenCalled();
    expect(claude.limit.context).toBe(432_000);
  });

  it("falls back to model.transform when provider editor lacks models.update", async () => {
    let providerTransform: ((editor: any) => void) | undefined;
    let modelTransform: ((editor: any) => void) | undefined;
    const ctx = {
      provider: { transform: (fn: (editor: any) => void) => void (providerTransform = fn) },
      model: { transform: (fn: (editor: any) => void) => void (modelTransform = fn) },
    };
    const reg = new ModelRegistry(vi.fn(), vi.fn());
    await reg.set(A);
    await registerCatalog(ctx, "aisdk:x", () => reg.list());

    const providerUpdate = vi.fn();
    providerTransform?.({ update: providerUpdate });
    expect(providerUpdate).toHaveBeenCalledTimes(1);

    const modelUpdate = vi.fn();
    modelTransform?.({ update: modelUpdate });
    expect(modelUpdate.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [AGY_ACP_PROVIDER_ID, "m1"],
      [AGY_ACP_PROVIDER_ID, "m2"],
    ]);
  });

  it("supports provider-only hosts without model.transform", async () => {
    const providerDispose = vi.fn();
    let providerTransform: ((editor: any) => void) | undefined;
    const handles = await registerCatalog(
      {
        provider: {
          transform: async (fn: (editor: any) => void) => {
            providerTransform = fn;
            return { dispose: providerDispose };
          },
        },
      },
      "aisdk:x",
      () => A,
    );
    expect(handles).toHaveLength(1);

    const providerUpdate = vi.fn();
    const modelUpdate = vi.fn();
    providerTransform?.({ update: providerUpdate, models: { update: modelUpdate } });
    expect(providerUpdate).toHaveBeenCalledTimes(1);
    expect(modelUpdate.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [AGY_ACP_PROVIDER_ID, "m1"],
      [AGY_ACP_PROVIDER_ID, "m2"],
    ]);

    await handles[0]!.dispose();
    expect(providerDispose).toHaveBeenCalledTimes(1);
  });

  it("uses provider.models.update inside catalog.transform when available and skips draft.model.update", async () => {
    let transform: ((draft: any) => void) | undefined;
    await registerCatalog(
      { catalog: { transform: (fn: (draft: any) => void) => void (transform = fn) } },
      "aisdk:x",
      () => A,
    );

    const providerModelsUpdate = vi.fn();
    const draftModelUpdate = vi.fn();
    transform?.({
      provider: { update: vi.fn(), models: { update: providerModelsUpdate } },
      model: { update: draftModelUpdate },
    });
    expect(providerModelsUpdate.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [AGY_ACP_PROVIDER_ID, "m1"],
      [AGY_ACP_PROVIDER_ID, "m2"],
    ]);
    expect(draftModelUpdate).not.toHaveBeenCalled();
  });

  it("copies model cost from editor.get(\"google\") or editor.get(\"google-vertex\") when priceSource is billed", async () => {
    let providerTransform: ((editor: any) => void) | undefined;
    let modelTransform: ((editor: any) => void) | undefined;
    let source: PriceSource = "google";
    const ctx = {
      provider: { transform: (fn: (editor: any) => void) => void (providerTransform = fn) },
      model: { transform: (fn: (editor: any) => void) => void (modelTransform = fn) },
    };
    const modelsList = [
      { modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
      { modelId: "unlisted-model", name: "Unlisted" },
    ];
    await registerCatalog(ctx, "aisdk:x", () => modelsList, () => source);

    const googleCost = [{ input: 1.25, output: 10, cache: { read: 0.31, write: 0 } }];
    const vertexCost = [{ input: 1.5, output: 12, cache: { read: 0.375, write: 0 } }];
    const upstreamProviders: Record<string, any> = {
      google: {
        models: new Map([["gemini-2.5-pro", { cost: googleCost }]]),
      },
      "google-vertex": {
        // Plain object shape fallback (not a Map).
        models: { "gemini-2.5-pro": { cost: vertexCost } },
      },
    };

    const run = (withProviderModels: boolean) => {
      const registered = new Map<string, any>();
      const updateModel = (pid: string, mid: string, fn: (m: any) => void) => {
        const rec: any = { id: mid, providerID: pid };
        fn(rec);
        registered.set(mid, rec);
      };
      providerTransform?.({
        update: vi.fn(),
        get: (id: string) => upstreamProviders[id],
        ...(withProviderModels ? { models: { update: updateModel } } : {}),
      });
      if (!withProviderModels) modelTransform?.({ update: updateModel });
      return registered;
    };

    const googleRegistered = run(true);
    expect(googleRegistered.get("gemini-2.5-pro")?.cost).toEqual(googleCost);
    expect(googleRegistered.get("gemini-2.5-pro")?.cost).not.toBe(googleCost);
    expect(googleRegistered.get("gemini-2.5-pro")?.cost[0]).not.toBe(googleCost[0]);
    googleRegistered.get("gemini-2.5-pro").cost[0].cache.read = 999;
    expect(googleCost[0]!.cache.read).toBe(0.31);
    expect(googleRegistered.get("unlisted-model")?.cost).toEqual([{ input: 0, output: 0, cache: { read: 0, write: 0 } }]);

    source = "google-vertex";
    const vertexRegistered = run(false);
    expect(vertexRegistered.get("gemini-2.5-pro")?.cost).toEqual(vertexCost);
    expect(vertexRegistered.get("gemini-2.5-pro")?.cost).not.toBe(vertexCost);
    expect(vertexRegistered.get("unlisted-model")?.cost).toEqual([{ input: 0, output: 0, cache: { read: 0, write: 0 } }]);
  });

  it("keeps zero cost for OAuth subscriptions (priceSource undefined) or models absent from upstream catalog", async () => {
    const zero = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }];

    // applyModelRecord ignores empty or non-array cost values.
    const emptyCostRecord: any = {};
    applyModelRecord(emptyCostRecord, { modelId: "m1" }, []);
    expect(emptyCostRecord.cost).toEqual(zero);

    const invalidCostRecord: any = {};
    applyModelRecord(invalidCostRecord, { modelId: "m1" }, { input: 5 });
    expect(invalidCostRecord.cost).toEqual(zero);

    let providerTransform: ((editor: any) => void) | undefined;
    let source: PriceSource = undefined;
    await registerCatalog(
      { provider: { transform: (fn: (editor: any) => void) => void (providerTransform = fn) } },
      "aisdk:x",
      () => [{ modelId: "gemini-2.5-pro" }, { modelId: "toString" }],
      () => source,
    );

    const getSpy = vi.fn(() => ({
      models: { "gemini-2.5-pro": { cost: [{ input: 2, output: 8, cache: { read: 0.5, write: 0 } }] } },
    }));
    const registered = new Map<string, any>();
    const updateModel = (pid: string, mid: string, fn: (m: any) => void) => {
      const rec: any = { id: mid, providerID: pid };
      fn(rec);
      registered.set(mid, rec);
    };

    providerTransform?.({ update: vi.fn(), get: getSpy, models: { update: updateModel } });
    expect(getSpy).not.toHaveBeenCalled();
    expect(registered.get("gemini-2.5-pro")?.cost).toEqual(zero);

    // Own-property check prevents prototype keys (e.g. "toString") from matching plain objects.
    source = "google";
    providerTransform?.({
      update: vi.fn(),
      get: () => ({ models: { other: { cost: [{ input: 3, output: 9 }] } } }),
      models: { update: updateModel },
    });
    expect(registered.get("gemini-2.5-pro")?.cost).toEqual(zero);
    expect(registered.get("toString")?.cost).toEqual(zero);

    // Editor without get() keeps zero cost safely.
    providerTransform?.({ update: vi.fn(), models: { update: updateModel } });
    expect(registered.get("gemini-2.5-pro")?.cost).toEqual(zero);
  });
});
