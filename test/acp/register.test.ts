import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { APICallError, type LanguageModelV3CallOptions, type LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgyProbe, ExecFn } from "../../src/acp/binary";
import { AGY_ACP_PROVIDER_ID, FORK_HEADER, MIN_AGY_VERSION } from "../../src/acp/constants";
import { AgyAcpError } from "../../src/acp/errors";
import { AgyAcpLanguageModel } from "../../src/acp/language-model";
import { registerAgyAcpProvider, type AgyAcpRegistration } from "../../src/acp/register";
import { AGY_ACP_AUTH_METHODS } from "../../src/acp/register-auth";
import { placeholderPackage } from "../../src/acp/register-catalog";
import { createGoogleAgyAcp } from "../../src/acp/sdk-placeholder";
import { AgyProcessPool, AgyProcessPoolRegistry } from "../../src/acp/process";
import { lockSession } from "../../src/acp/session-lock";
import { SessionStore } from "../../src/acp/session-sync";
import { CatalogCache, StorageSessionStore } from "../../src/acp/storage";
import type { OpenCodeV2StorageDomain } from "../../src/acp/types";

const here = path.dirname(new URL(import.meta.url).pathname);
const fakeAgent = path.resolve(here, "../fixtures/fake-acp-agent.mjs");
const fakeCli = path.resolve(here, "../fixtures/fake-agy-cli.mjs");

const INIT = { expect: "initialize", reply: { protocolVersion: 1 } };
const NEW = {
  expect: "session/new",
  reply: { sessionId: "s1", models: { availableModels: [{ modelId: "gemini-3.8-flash-high" }], currentModelId: "gemini-3.8-flash-high" } },
};
const END = { stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } };
/** A prompt step that answers with text (a thinking-only turn is an error). */
const PROMPT_OK = {
  expect: "session/prompt",
  notify: [
    {
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } },
    },
  ],
  reply: END,
};

interface Recorder {
  providers: Map<string, any>;
  models: Map<string, any>;
  integrations: Map<string, any>;
  methods: any[];
  sdkHooks: Array<{ name: string; handler: (ev: any) => any }>;
  sessionHooks: Array<{ name: string; handler: (ev: any) => any; opts?: { providerID?: string } }>;
  statusCalls: any[];
  toasts: any[];
  reload: ReturnType<typeof vi.fn>;
  integrationReload: ReturnType<typeof vi.fn>;
  apply(betweenProviderAndModel?: () => void): Promise<void>;
  sdk(ev: any): Promise<any>;
  hook(name: string): (ev: any) => any;
}

let dir: string;
let regs: AgyAcpRegistration[] = [];
let active: any;
let credential: any;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "agy-reg-"));
  active = undefined;
  credential = undefined;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  await Promise.all(regs.map((r) => r.dispose()));
  regs = [];
  vi.restoreAllMocks();
});

// Default shape: catalog.transform + catalog.reload.
// `hooks: true` matches split provider/model transform + reload (no catalog key);
// `providerModels: true` adds `editor.models.update` on `provider.transform` (OpenCode >= 2.4.0).
function fakeCtx(
  o: { workspaceID?: string; noConnection?: boolean; hooks?: boolean; providerModels?: boolean; storage?: OpenCodeV2StorageDomain } = {},
) {
  const transforms: { provider: any[]; model: any[]; catalog: any[]; integration: any[] } = {
    provider: [],
    model: [],
    catalog: [],
    integration: [],
  };
  const updateProvider = (id: string, f: (p: any) => void) => {
    const p = rec.providers.get(id) ?? { id };
    f(p);
    rec.providers.set(id, p);
  };
  const updateModel = (pid: string, mid: string, f: (m: any) => void) => {
    const key = `${pid}/${mid}`;
    const m = rec.models.get(key) ?? { id: mid, providerID: pid };
    f(m);
    rec.models.set(key, m);
  };
  const rec: Recorder = {
    providers: new Map(),
    models: new Map(),
    integrations: new Map(),
    methods: [],
    sdkHooks: [],
    sessionHooks: [],
    statusCalls: [],
    toasts: [],
    reload: vi.fn(async () => {}),
    integrationReload: vi.fn(async () => {}),
    async apply(betweenProviderAndModel?: () => void) {
      const getProvider = (id: string) => rec.providers.get(id);
      for (const fn of transforms.catalog) {
        await fn({ provider: { update: updateProvider, get: getProvider }, model: { update: updateModel } });
      }
      const providerEditor = o.providerModels
        ? { update: updateProvider, get: getProvider, models: { update: updateModel } }
        : { update: updateProvider, get: getProvider };
      for (const fn of transforms.provider) await fn(providerEditor);
      betweenProviderAndModel?.();
      for (const fn of transforms.model) await fn({ update: updateModel });
      if (transforms.integration.length > 0) rec.methods = [];
      for (const fn of transforms.integration) {
        await fn({
          update: (id: string, f: (i: any) => void) => {
            const i = rec.integrations.get(id) ?? { id };
            f(i);
            rec.integrations.set(id, i);
          },
          method: { update: (m: any) => rec.methods.push(m) },
        });
      }
    },
    async sdk(ev: any) {
      for (const h of rec.sdkHooks) if (h.name === "sdk") await h.handler(ev);
      return ev;
    },
    hook(name: string) {
      return rec.sessionHooks.find((h) => h.name === name)!.handler;
    },
  };
  const ctx: any = {
    ...(o.hooks
      ? {
          provider: { transform: (fn: any) => transforms.provider.push(fn), reload: () => rec.reload("provider") },
          model: { transform: (fn: any) => transforms.model.push(fn), reload: () => rec.reload("model") },
        }
      : { catalog: { transform: (fn: any) => transforms.catalog.push(fn), reload: () => rec.reload() } }),
    tool: { transform: vi.fn() },
    command: { transform: vi.fn() },
    session: { hook: (name: string, handler: any, opts?: any) => rec.sessionHooks.push({ name, handler, opts }) },
    aisdk: { hook: (name: string, handler: any) => rec.sdkHooks.push({ name, handler }) },
    integration: {
      transform: (fn: any) => transforms.integration.push(fn),
      reload: () => rec.integrationReload(),
      ...(o.noConnection
        ? {}
        : {
            connection: {
              active: async () => active,
              resolve: async () => credential,
              status: async (s: any) => {
                rec.statusCalls.push(s);
              },
            },
          }),
    },
    client: { tui: { showToast: async (t: any) => rec.toasts.push(t) } },
    location: { directory: dir, ...(o.workspaceID ? { workspaceID: o.workspaceID } : {}) },
    ...(o.storage ? { storage: o.storage } : {}),
  };
  return { ctx, rec };
}

function launcher(steps: unknown[]) {
  const scenario = path.join(dir, "scenario.json");
  writeFileSync(scenario, JSON.stringify(steps));
  const file = path.join(dir, "agy");
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${fakeAgent}" "$@"\n`);
  chmodSync(file, 0o755);
  const log = path.join(dir, "log.ndjson");
  return {
    path: file,
    env: { PATH: process.env.PATH, FAKE_ACP_SCENARIO: scenario, FAKE_ACP_LOG: log },
    entries: () =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : [],
  };
}

const ready = (p = "/usr/bin/agy"): AgyProbe => ({ status: "ready", path: p, version: MIN_AGY_VERSION });

async function register(ctx: any, overrides: Record<string, unknown> = {}) {
  const reg = await registerAgyAcpProvider(ctx, {
    probe: async () => ready(),
    installer: async () => {},
    store: new SessionStore(path.join(dir, "sessions.json")),
    pool: new AgyProcessPool(),
    log: vi.fn(),
    listModels: async () => ({ models: [], recognized: true }),
    // Most tests drive discovery by hand after setup; do not hold setup for it.
    modelsStartupWaitMs: 0,
    ...overrides,
  } as any);
  regs.push(reg);
  await reg.ready;
  return reg;
}

async function collect(stream: ReadableStream<LanguageModelV3StreamPart>) {
  const parts: LanguageModelV3StreamPart[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
}

const turn = (session = "ses-1") =>
  ({
    prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
    headers: { "x-opencode-session-id": session },
  }) as unknown as LanguageModelV3CallOptions;

async function languageModel(rec: Recorder, id = "gemini-3.8-flash-high"): Promise<AgyAcpLanguageModel> {
  const ev = await rec.sdk({ model: { id, providerID: AGY_ACP_PROVIDER_ID }, package: "x", options: {} });
  return ev.sdk.languageModel(id);
}

describe("registerAgyAcpProvider: catalog", () => {
  const MODELS = [
    { modelId: "m-high", name: "Model High" },
    { modelId: "m-low", name: "Model Low" },
  ];

  const modelIds = (rec: Recorder) => [...rec.models.values()].map((m) => [m.id, m.name]);

  it("registers models returned by agy", async () => {
    const { ctx, rec } = fakeCtx();
    const listModels = vi.fn(async () => ({ models: MODELS, recognized: true }));
    const reg = await register(ctx, { listModels });
    await reg.modelsReady;
    expect(listModels).toHaveBeenCalledWith("/usr/bin/agy", expect.anything());
    expect(rec.reload).toHaveBeenCalledTimes(1);
    await rec.apply();
    expect(modelIds(rec)).toEqual([
      ["m-high", "Model High"],
      ["m-low", "Model Low"],
    ]);
  });

  it("setup waits for the first agy models discovery so the catalog is filled", async () => {
    const { ctx, rec } = fakeCtx();
    const listModels = () =>
      new Promise<{ models: typeof MODELS; recognized: boolean }>((r) =>
        setTimeout(() => r({ models: MODELS, recognized: true }), 50),
      );
    await register(ctx, { listModels, modelsStartupWaitMs: 5000 });
    await rec.apply();
    expect(modelIds(rec)).toEqual([
      ["m-high", "Model High"],
      ["m-low", "Model Low"],
    ]);
  });

  it("setup waits at most modelsStartupWaitMs for agy models, then logs and continues", async () => {
    const { ctx, rec } = fakeCtx();
    const log = vi.fn();
    let finish!: (v: { models: typeof MODELS; recognized: boolean }) => void;
    const listModels = () => new Promise<{ models: typeof MODELS; recognized: boolean }>((r) => (finish = r));
    const started = Date.now();
    const reg = await register(ctx, { log, listModels, modelsStartupWaitMs: 20 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(reg.status().status).toBe("ready");
    expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("agy models still running"));
    await rec.apply();
    expect(rec.models.size).toBe(0);
    finish({ models: MODELS, recognized: true });
    await reg.modelsReady;
    await rec.apply();
    expect(rec.models.size).toBe(2);
  });

  it.each([
    ["missing", { status: "missing" }],
    ["too_old", { status: "too_old", path: "/x/agy", version: "1.5.8" }],
  ])("%s probe -> listModels not called, no models", async (_name, result) => {
    const { ctx, rec } = fakeCtx();
    const listModels = vi.fn(async () => ({ models: MODELS, recognized: true }));
    const reg = await register(ctx, { probe: async () => result, listModels });
    await reg.modelsReady;
    expect(listModels).not.toHaveBeenCalled();
    await rec.apply();
    expect(rec.models.size).toBe(0);
  });

  it("listModels rejects -> no models, one warn", async () => {
    const { ctx, rec } = fakeCtx();
    const log = vi.fn();
    const reg = await register(ctx, { log, listModels: async () => Promise.reject(new Error("exit 1")) });
    await reg.modelsReady;
    const warns = log.mock.calls.filter((c) => c[0] === "warn");
    expect(warns).toHaveLength(1);
    expect(warns[0]![1]).toMatch(/agy models failed: exit 1/);
    await rec.apply();
    expect(rec.models.size).toBe(0);
  });

  it("unrecognized output -> no models, one warn", async () => {
    const { ctx, rec } = fakeCtx();
    const log = vi.fn();
    const reg = await register(ctx, { log, listModels: async () => ({ models: [], recognized: false }) });
    await reg.modelsReady;
    const warns = log.mock.calls.filter((c) => c[0] === "warn");
    expect(warns).toHaveLength(1);
    expect(warns[0]![1]).toMatch(/unrecognized agy models output/);
    await rec.apply();
    expect(rec.models.size).toBe(0);
  });

  it("identity switch re-runs listModels", async () => {
    const { ctx } = fakeCtx();
    const listModels = vi.fn(async () => ({ models: MODELS, recognized: true }));
    const reg = await register(ctx, { listModels });
    await reg.modelsReady;
    expect(listModels).toHaveBeenCalledTimes(1);
    await reg.deps.auth();
    expect(listModels).toHaveBeenCalledTimes(1);
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "k" };
    await reg.deps.auth();
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
  });

  it("passes the OpenCode api key credential to agy models", async () => {
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-test" };
    const { ctx } = fakeCtx();
    const listModels = vi.fn(async (_path: string, _env: NodeJS.ProcessEnv) => ({ models: MODELS, recognized: true }));
    const reg = await register(ctx, { listModels, env: { GOOGLE_API_KEY: "g" } });
    await reg.modelsReady;
    const env = listModels.mock.calls[0]![1];
    expect(env.GEMINI_API_KEY).toBe("AIza-test");
    expect("GOOGLE_API_KEY" in env).toBe(false);
  });

  it("passes agent-platform ADC to agy models", async () => {
    active = { type: "credential", id: "c2", label: "v", method: "external" };
    credential = { type: "external", methodID: "agent-platform" };
    const { ctx } = fakeCtx();
    const listModels = vi.fn(async (_path: string, _env: NodeJS.ProcessEnv) => ({ models: MODELS, recognized: true }));
    const reg = await register(ctx, { listModels, env: {} });
    await reg.modelsReady;
    expect(listModels.mock.calls[0]![1].AGY_ADC_AUTH).toBe("true");
  });

  it("a discovery that started before onModels does not overwrite it", async () => {
    const { ctx, rec } = fakeCtx();
    let resolveList!: (v: { models: typeof MODELS; recognized: boolean }) => void;
    const listModels = vi.fn(() => new Promise<{ models: typeof MODELS; recognized: boolean }>((r) => (resolveList = r)));
    const reg = await register(ctx, { listModels });
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
    const fresh = [{ modelId: "fresh", name: "Fresh" }];
    reg.deps.onModels?.(fresh);
    resolveList({ models: MODELS, recognized: true });
    await reg.modelsReady;
    await rec.apply();
    expect([...rec.models.keys()]).toEqual([`${AGY_ACP_PROVIDER_ID}/fresh`]);
  });

  it("an older discovery does not overwrite a newer one", async () => {
    const { ctx, rec } = fakeCtx();
    const resolvers: Array<(v: { models: typeof MODELS; recognized: boolean }) => void> = [];
    const listModels = vi.fn(() => new Promise<{ models: typeof MODELS; recognized: boolean }>((r) => resolvers.push(r)));
    const reg = await register(ctx, { listModels });
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
    await reg.deps.auth();
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "k" };
    await reg.deps.auth();
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    resolvers[1]!({ models: [{ modelId: "new" }], recognized: true });
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(1));
    resolvers[0]!({ models: MODELS, recognized: true });
    await reg.modelsReady;
    await rec.apply();
    expect([...rec.models.keys()]).toEqual([`${AGY_ACP_PROVIDER_ID}/new`]);
  });

  describe("keeps the last working list per account", () => {
    const useKey = () => {
      active = { type: "credential", id: "c1", label: "k", method: "key" };
      credential = { type: "key", key: "k" };
    };
    const useDefault = () => {
      active = undefined;
      credential = undefined;
    };
    const ids = async (rec: Recorder) => {
      await rec.apply();
      return [...rec.models.keys()].map((k) => k.split("/")[1]);
    };

    it("a failed discovery after an account switch shows no models", async () => {
      const { ctx, rec } = fakeCtx();
      const listModels = vi
        .fn()
        .mockResolvedValueOnce({ models: MODELS, recognized: true })
        .mockRejectedValueOnce(new Error("exit 1"));
      const reg = await register(ctx, { listModels });
      await reg.modelsReady;
      await reg.deps.auth();
      useKey();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
      expect(await ids(rec)).toEqual([]);
    });

    it("a failed discovery restores that account's last working list", async () => {
      const { ctx, rec } = fakeCtx();
      const log = vi.fn();
      const listModels = vi
        .fn()
        .mockResolvedValueOnce({ models: MODELS, recognized: true })
        .mockRejectedValueOnce(new Error("exit 1"))
        .mockRejectedValueOnce(new Error("exit 1"));
      const reg = await register(ctx, { listModels, log });
      await reg.modelsReady;
      await reg.deps.auth();
      useKey();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
      useDefault();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(3));
      expect(await ids(rec)).toEqual(["m-high", "m-low"]);
      expect(log.mock.calls.filter((c) => c[0] === "warn" && /agy models failed/.test(c[1]))).toHaveLength(2);
    });

    it("unrecognized output restores that account's last working list", async () => {
      const { ctx, rec } = fakeCtx();
      const listModels = vi
        .fn()
        .mockResolvedValueOnce({ models: MODELS, recognized: true })
        .mockResolvedValueOnce({ models: [], recognized: false })
        .mockResolvedValueOnce({ models: [], recognized: false });
      const reg = await register(ctx, { listModels });
      await reg.modelsReady;
      await reg.deps.auth();
      useKey();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
      useDefault();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(3));
      expect(await ids(rec)).toEqual(["m-high", "m-low"]);
    });

    it("a list from session/new counts as working", async () => {
      const { ctx, rec } = fakeCtx();
      const listModels = vi.fn().mockRejectedValue(new Error("exit 1"));
      const reg = await register(ctx, { listModels });
      await reg.modelsReady;
      await reg.deps.auth();
      reg.deps.onModels?.([{ modelId: "fresh", name: "Fresh" }]);
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(1));
      useKey();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
      useDefault();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(3));
      expect(await ids(rec)).toEqual(["fresh"]);
    });

    it("missing agy clears the list even when it worked before", async () => {
      const { ctx, rec } = fakeCtx();
      const probe = vi
        .fn()
        .mockResolvedValueOnce(ready())
        .mockResolvedValueOnce(ready())
        .mockResolvedValueOnce({ status: "missing" });
      const listModels = vi
        .fn()
        .mockResolvedValueOnce({ models: MODELS, recognized: true })
        .mockResolvedValueOnce({ models: [{ modelId: "b" }], recognized: true });
      const reg = await register(ctx, { probe, listModels });
      await reg.modelsReady;
      await reg.deps.auth();
      useKey();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
      useDefault();
      await reg.deps.auth();
      await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(3));
      expect(await ids(rec)).toEqual([]);
      expect(listModels).toHaveBeenCalledTimes(2);
    });
  });

  it("adds the provider with no models until agy reports some", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx);
    await rec.apply();
    const p = rec.providers.get(AGY_ACP_PROVIDER_ID);
    expect(p).toMatchObject({ id: AGY_ACP_PROVIDER_ID, activation: "auto", integrationID: AGY_ACP_PROVIDER_ID });
    expect(p.package).toMatch(/^aisdk:file:\/\/.*\/sdk-placeholder\.(js|ts)$/);
    expect(existsSync(fileURLToPath(p.package.slice("aisdk:".length)))).toBe(true);
    expect(rec.models.size).toBe(0);
  });

  it("registers the models agy reports through onModels", async () => {
    const { ctx, rec } = fakeCtx();
    const reg = await register(ctx);
    reg.deps.onModels!(MODELS);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(1));
    await rec.apply();
    expect([...rec.models.values()].map((m) => [m.id, m.name])).toEqual([
      ["m-high", "Model High"],
      ["m-low", "Model Low"],
    ]);
    for (const m of rec.models.values()) {
      expect(m.providerID).toBe(AGY_ACP_PROVIDER_ID);
      expect(m.variants).toEqual([]);
      expect(m.cost.length).toBeGreaterThan(0);
      for (const c of m.cost) expect([c.input, c.output]).toEqual([0, 0]);
    }
  });

  it("reloads the catalog only when onModels reports a different list", async () => {
    const { ctx, rec } = fakeCtx();
    const reg = await register(ctx);
    reg.deps.onModels!(MODELS);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(1));
    // A same-list report followed by a different one: the different list's
    // reload lands after any reload the same list would have started, so an
    // exact count of 2 proves the same list did not reload.
    reg.deps.onModels!([...MODELS]);
    reg.deps.onModels!([MODELS[0]!]);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
    await rec.apply();
    expect([...rec.models.keys()]).toEqual([`${AGY_ACP_PROVIDER_ID}/m-high`, `${AGY_ACP_PROVIDER_ID}/m-low`]);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-high`)?.status).toBe("active");
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-low`)?.status).toBe("deprecated");
    expect(rec.reload).toHaveBeenCalledTimes(2);
  });

  it("ignores empty onModels([]) without wiping previously registered models or reloading", async () => {
    const { ctx, rec } = fakeCtx();
    const listModels = vi.fn(async () => ({ models: MODELS, recognized: true }));
    const reg = await register(ctx, { listModels });
    await reg.modelsReady;
    expect(rec.reload).toHaveBeenCalledTimes(1);

    reg.deps.onModels!([]);
    await Promise.resolve();
    await Promise.resolve();

    expect(rec.reload).toHaveBeenCalledTimes(1);
    await rec.apply();
    expect(modelIds(rec)).toEqual([
      ["m-high", "Model High"],
      ["m-low", "Model Low"],
    ]);
  });

  it("ignores a discovery that finishes after dispose", async () => {
    const { ctx, rec } = fakeCtx();
    let resolve!: (v: { models: typeof MODELS; recognized: boolean }) => void;
    const listModels = vi.fn(() => new Promise<{ models: typeof MODELS; recognized: boolean }>((r) => (resolve = r)));
    const reg = await register(ctx, { listModels });
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
    await reg.dispose();
    resolve({ models: MODELS, recognized: true });
    await reg.modelsReady;
    expect(rec.reload).not.toHaveBeenCalled();
  });

  it("ignores onModels after dispose", async () => {
    const { ctx, rec } = fakeCtx();
    const reg = await register(ctx);
    await reg.modelsReady;
    await reg.dispose();
    reg.deps.onModels!(MODELS);
    await rec.apply();
    expect(rec.reload).not.toHaveBeenCalled();
    expect(rec.models.size).toBe(0);
  });

  it("warns once when the host cannot reload the catalog", async () => {
    const { ctx } = fakeCtx();
    delete ctx.catalog.reload;
    const log = vi.fn();
    await register(ctx, { log });
    const warns = log.mock.calls.filter((c) => c[0] === "warn" && /cannot reload the catalog/.test(c[1]));
    expect(warns).toHaveLength(1);
  });

  it("does not warn about catalog reload when the host supports it", async () => {
    const { ctx } = fakeCtx();
    const log = vi.fn();
    await register(ctx, { log });
    expect(log.mock.calls.some((c) => /cannot reload the catalog/.test(String(c[1])))).toBe(false);
  });

  it("does not warn about catalog reload when the host offers provider and model reload", async () => {
    const { ctx } = fakeCtx({ hooks: true });
    const log = vi.fn();
    await register(ctx, { log });
    expect(log.mock.calls.some((c) => /cannot reload the catalog/.test(String(c[1])))).toBe(false);
  });

  it("warns when the host offers provider and model transforms without reload", async () => {
    const { ctx } = fakeCtx({ hooks: true });
    delete ctx.provider.reload;
    delete ctx.model.reload;
    const log = vi.fn();
    await register(ctx, { log });
    expect(log.mock.calls.filter((c) => /cannot reload the catalog/.test(String(c[1])))).toHaveLength(1);
  });

  it("does not write a models file", async () => {
    const { ctx, rec } = fakeCtx();
    const reg = await register(ctx);
    reg.deps.onModels!(MODELS);
    // The old cache was written before the catalog reload, so waiting for the
    // reload is enough to observe any file write.
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(1));
    expect(existsSync(path.join(dir, "models.json"))).toBe(false);
  });

  it("registers models through provider/model transform hooks when the host offers them", async () => {
    const { ctx, rec } = fakeCtx({ hooks: true });
    const reg = await register(ctx);
    reg.deps.onModels!(MODELS);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
    expect(rec.reload.mock.calls.map((c) => c[0])).toEqual(["provider", "model"]);
    await rec.apply();
    expect(rec.providers.get(AGY_ACP_PROVIDER_ID).activation).toBe("auto");
    expect([...rec.models.keys()]).toEqual([`${AGY_ACP_PROVIDER_ID}/m-high`, `${AGY_ACP_PROVIDER_ID}/m-low`]);
  });

  it("awaits provider.reload before model.reload on split catalog hooks", async () => {
    const { ctx } = fakeCtx({ hooks: true });
    const events: string[] = [];
    let finishProviderReload!: () => void;
    ctx.provider.reload = vi.fn(async () => {
      events.push("provider:start");
      await new Promise<void>((resolve) => {
        finishProviderReload = resolve;
      });
      events.push("provider:end");
    });
    ctx.model.reload = vi.fn(async () => {
      events.push("model:start");
    });

    const reg = await register(ctx);
    reg.deps.onModels!(MODELS);
    await vi.waitFor(() => expect(ctx.provider.reload).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(events).toEqual(["provider:start"]);

    finishProviderReload();
    await vi.waitFor(() => expect(ctx.model.reload).toHaveBeenCalledTimes(1));
    expect(events).toEqual(["provider:start", "provider:end", "model:start"]);
  });

  it("registers models in provider.transform on OpenCode >= 2.4 hosts so pre-plugin model caps survive", async () => {
    const { ctx, rec } = fakeCtx({ hooks: true, providerModels: true });
    const claudeModel = { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" };
    const geminiModel = { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" };
    const listModels = vi.fn(async () => ({ models: [claudeModel, geminiModel], recognized: true }));
    const reg = await register(ctx, { listModels });
    await reg.modelsReady;

    const applyPreClaudeCaps = () => {
      for (const m of rec.models.values()) {
        if (m.family?.startsWith("claude") && m.limit.context > 432_000) {
          m.limit = { ...m.limit, context: 432_000 };
        }
      }
    };

    await rec.apply(applyPreClaudeCaps);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/claude-opus-5-5-high`).limit.context).toBe(432_000);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-4-neon-high`).limit.context).toBe(1_048_576);

    // Even after agy reports usage_update.size = 1_000_000, pre-plugin caps still apply and survive model.transform.
    reg.deps.onContextLimit!("claude-opus-5-5-high", 1_000_000);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(4));
    await rec.apply(applyPreClaudeCaps);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/claude-opus-5-5-high`).limit.context).toBe(432_000);
  });

  it("advertises capabilities.temperature = false, syncs per-model context limit on onContextLimit, and ignores updates after dispose", async () => {
    const { ctx, rec } = fakeCtx();
    const listModels = vi.fn(async () => ({ models: MODELS, recognized: true }));
    const reg = await register(ctx, { listModels });
    await reg.modelsReady;
    expect(rec.reload).toHaveBeenCalledTimes(1);

    await rec.apply();
    const mHigh = rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-high`);
    const mLow = rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-low`);
    expect(mHigh.capabilities).toEqual({ tools: true, temperature: false, input: ["text", "image", "audio", "video", "pdf"], output: ["text"] });
    expect(mLow.capabilities).toEqual({ tools: true, temperature: false, input: ["text", "image", "audio", "video", "pdf"], output: ["text"] });
    expect(mHigh.limit.context).toBe(1_048_576);
    expect(mLow.limit.context).toBe(1_048_576);

    reg.deps.onContextLimit!("m-low", 1_000_000);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-low`).limit.context).toBe(1_000_000);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-high`).limit.context).toBe(1_048_576);

    // Subsequent onModels without contextLimit preserves the learned limit without reloading.
    reg.deps.onModels!(MODELS);
    await Promise.resolve();
    await Promise.resolve();
    expect(rec.reload).toHaveBeenCalledTimes(2);
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-low`).limit.context).toBe(1_000_000);

    // Ignored after dispose().
    await reg.dispose();
    reg.deps.onContextLimit!("m-high", 500_000);
    await Promise.resolve();
    await Promise.resolve();
    expect(rec.reload).toHaveBeenCalledTimes(2);
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-high`).limit.context).toBe(1_048_576);
  });

  it("syncs context limit end-to-end when agy emits usage_update during a turn", async () => {
    const agy = launcher([
      INIT,
      { expect: "authenticate", reply: {} },
      {
        expect: "session/new",
        reply: {
          sessionId: "s1",
          models: {
            availableModels: [{ modelId: "claude-sonnet-4-6", name: "Claude" }],
            currentModelId: "claude-sonnet-4-6",
          },
        },
      },
      {
        expect: "session/prompt",
        notify: [
          {
            method: "session/update",
            params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 300, size: 1_000_000 } },
          },
          {
            method: "session/update",
            params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } },
          },
        ],
        reply: END,
      },
    ]);
    const { ctx, rec } = fakeCtx();
    const listModels = vi.fn(async () => ({
      models: [{ modelId: "claude-sonnet-4-6", name: "Claude" }],
      recognized: true,
    }));
    const reg = await register(ctx, { probe: async () => ready(agy.path), env: agy.env, listModels });
    await reg.modelsReady;
    expect(rec.reload).toHaveBeenCalledTimes(1);

    const model = await languageModel(rec, "claude-sonnet-4-6");
    const parts = await collect((await model.doStream(turn())).stream);
    expect(parts.some((p) => p.type === "error")).toBe(false);

    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
    await rec.apply();
    const entry = rec.models.get(`${AGY_ACP_PROVIDER_ID}/claude-sonnet-4-6`);
    expect(entry.capabilities.temperature).toBe(false);
    expect(entry.limit.context).toBe(1_000_000);
  });
});

describe("placeholder package", () => {
  it("prefers a sibling sdk-placeholder.js (the bundled layout)", () => {
    const dist = mkdtempSync(path.join(os.tmpdir(), "agy-dist-"));
    writeFileSync(path.join(dist, "sdk-placeholder.js"), "export default () => ({});\n");
    const base = new URL(`file://${dist}/index.js`).href;
    expect(placeholderPackage(base)).toBe(`aisdk:file://${dist}/sdk-placeholder.js`);
  });

  it("the placeholder factory throws a clear error", () => {
    expect(() => createGoogleAgyAcp().languageModel("x")).toThrow(/opencode-agy-auth plugin/);
  });
});

describe("registerAgyAcpProvider: aisdk and session hooks", () => {
  it("leaves other providers' sdk untouched", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx);
    const sdk = { marker: true };
    const ev = await rec.sdk({ model: { id: "x", providerID: "openai" }, package: "x", options: {}, sdk });
    expect(ev.sdk).toBe(sdk);
    await rec.sdk(undefined);
  });

  it("sets an AgyAcpLanguageModel for this provider", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx);
    const model = await languageModel(rec);
    expect(model).toBeInstanceOf(AgyAcpLanguageModel);
    expect(model.modelId).toBe("gemini-3.8-flash-high");
  });

  it("passes the toolTimeout provider option to the language model", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx, { env: { OPENCODE_AGY_TOOL_TIMEOUT_MS: "7000" } });
    const ev = await rec.sdk({
      model: { id: "m", providerID: AGY_ACP_PROVIDER_ID },
      package: "x",
      options: { toolTimeout: 5_000 },
    });
    expect((ev.sdk.languageModel("m") as any).deps.softTimeoutMs).toBe(5_000);
  });

  it("falls back to OPENCODE_AGY_TOOL_TIMEOUT_MS when the option is unset", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx, { env: { OPENCODE_AGY_TOOL_TIMEOUT_MS: "7000" } });
    expect((((await languageModel(rec)) as any).deps.softTimeoutMs)).toBe(7_000);
  });

  it("keeps the 170 s default when nothing is configured", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx, { env: {} });
    expect((((await languageModel(rec)) as any).deps.softTimeoutMs)).toBe(170_000);
  });

  it("logs a debug line when the tool timeout is clamped or invalid", async () => {
    const file = path.join(dir, "timeout-debug.log");
    const { ctx, rec } = fakeCtx();
    await register(ctx, { env: { AGY_ACP_DEBUG: "1", AGY_ACP_DEBUG_FILE: file } });
    await rec.sdk({ model: { id: "m", providerID: AGY_ACP_PROVIDER_ID }, package: "x", options: { toolTimeout: 999_999 } });
    await rec.sdk({ model: { id: "m", providerID: AGY_ACP_PROVIDER_ID }, package: "x", options: { toolTimeout: "abc" } });
    await rec.sdk({ model: { id: "m", providerID: AGY_ACP_PROVIDER_ID }, package: "x", options: { toolTimeout: 60_000 } });
    const lines = readFileSync(file, "utf8").split("\n").filter((l) => l.includes("tool-timeout"));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/clamped source=option ms=170000/);
    expect(lines[1]).toMatch(/ignored invalid toolTimeout source=default ms=170000/);
  });

  it("logs a debug line when OPENCODE_AGY_TOOL_TIMEOUT_MS is invalid", async () => {
    const file = path.join(dir, "timeout-env-debug.log");
    const { ctx, rec } = fakeCtx();
    await register(ctx, {
      env: { AGY_ACP_DEBUG: "1", AGY_ACP_DEBUG_FILE: file, OPENCODE_AGY_TOOL_TIMEOUT_MS: "abc" },
    });
    expect((((await languageModel(rec)) as any).deps.softTimeoutMs)).toBe(170_000);
    expect(readFileSync(file, "utf8")).toMatch(/tool-timeout ignored invalid OPENCODE_AGY_TOOL_TIMEOUT_MS source=default ms=170000/);
  });

  it("stamps session and kind headers on model.request for this provider only", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx);
    const entry = rec.sessionHooks.find((h) => h.name === "model.request")!;
    expect(entry.opts).toEqual({ providerID: AGY_ACP_PROVIDER_ID });
    const ev: any = { sessionID: "ses-9", kind: "primary", baseURL: "", headers: {}, model: { providerID: AGY_ACP_PROVIDER_ID } };
    await entry.handler(ev);
    expect(ev.headers).toEqual({ "x-opencode-session-id": "ses-9", "x-opencode-request-kind": "primary" });
    const other: any = { sessionID: "ses-9", kind: "primary", baseURL: "", headers: {}, providerID: "openai" };
    await entry.handler(other);
    expect(other.headers).toEqual({});
    await entry.handler(undefined);
  });

  it("disables OpenCode retries for this provider", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx);
    const entry = rec.sessionHooks.find((h) => h.name === "retry")!;
    expect(entry.opts).toEqual({ providerID: AGY_ACP_PROVIDER_ID });
    const ev: any = { attempt: 1, model: { providerID: AGY_ACP_PROVIDER_ID }, decision: { retry: true, delay: 1000 } };
    await entry.handler(ev);
    expect(ev.decision).toEqual({ retry: false });
    expect(ev.retryable).toBeUndefined();
    const other: any = { attempt: 1, model: { providerID: "openai" }, decision: { retry: true, delay: 1000 } };
    await entry.handler(other);
    expect(other.decision).toEqual({ retry: true, delay: 1000 });
    await entry.handler(undefined);
  });

  it("registers context hook that flags tool errors for google-agy-acp", async () => {
    const { ctx, rec } = fakeCtx();
    await register(ctx);
    const entry = rec.sessionHooks.find((h) => h.name === "context")!;
    expect(entry).toBeDefined();
    expect(entry.opts).toEqual({ providerID: AGY_ACP_PROVIDER_ID });

    const originalMessages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "t1",
            toolName: "shell",
            result: { type: "error", value: { error: { type: "aborted" } } },
          },
        ],
      },
    ];
    const ev: any = {
      sessionID: "ses-1",
      model: { id: "m1", providerID: AGY_ACP_PROVIDER_ID },
      system: [],
      messages: originalMessages,
      options: {},
    };
    await entry.handler(ev);
    expect(ev.messages).not.toBe(originalMessages);
    expect(ev.messages[0].content[0].providerMetadata).toEqual({
      [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: true },
    });
    expect((originalMessages[0]!.content[0] as any).providerMetadata).toBeUndefined();

    const otherMessages = [
      {
        role: "tool",
        content: [{ type: "tool-result", toolCallId: "t2", result: { type: "error", value: "err" } }],
      },
    ];
    const other: any = {
      sessionID: "ses-1",
      model: { id: "gpt-4", providerID: "openai" },
      system: [],
      messages: otherMessages,
      options: {},
    };
    await entry.handler(other);
    expect(other.messages).toBe(otherMessages);
    expect((other.messages[0].content[0] as any).providerMetadata).toBeUndefined();

    await entry.handler({ model: { providerID: AGY_ACP_PROVIDER_ID }, messages: null });
    await entry.handler(undefined);
  });

  it("updates priceSource on auth switch and strips duplicate core/date and core/environment instructions in context hook", async () => {
    const events = createEventStream();
    const { ctx, rec } = fakeCtx({ hooks: true, providerModels: true });
    ctx.event = { subscribe: events.subscribe };

    const googleCost = [{ input: 1.25, output: 10, cache: { read: 0.31, write: 0 } }];
    const vertexCost = [{ input: 1.5, output: 12, cache: { read: 0.375, write: 0 } }];
    const zeroCost = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }];
    rec.providers.set("google", { id: "google", models: new Map([["gemini-2.5-pro", { cost: googleCost }]]) });
    rec.providers.set("google-vertex", { id: "google-vertex", models: new Map([["gemini-2.5-pro", { cost: vertexCost }]]) });

    // Start with Gemini API key so initial setup resolves billed priceSource before registerCatalog().
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-initial" };
    const listModels = vi.fn(async () => ({
      models: [{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }],
      recognized: true,
    }));
    const reg = await register(ctx, { listModels });
    await reg.modelsReady;
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(googleCost);

    // Switch to Vertex ADC via credential.switched with identical model list -> must reload catalog with google-vertex pricing.
    rec.reload.mockClear();
    active = { type: "credential", id: "c2", label: "v", method: "external" };
    credential = { type: "external", methodID: "agent-platform" };
    events.push({ type: "credential.switched", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalled());
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(vertexCost);

    // Switch same connection id from agent-platform to oauth-personal via deps.auth() -> reloads catalog back to zero cost.
    rec.reload.mockClear();
    credential = { type: "external", methodID: "oauth-personal" };
    await reg.deps.auth();
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalled());
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(zeroCost);

    // Switch back to Gemini API key via deps.auth() (identity change, same models) -> reloads catalog with google pricing.
    rec.reload.mockClear();
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-switched" };
    await reg.deps.auth();
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalled());
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(googleCost);

    // Single context hook also strips duplicate core/date and core/environment instructions.
    const contextHooks = rec.sessionHooks.filter((h) => h.name === "context");
    expect(contextHooks).toHaveLength(1);
    const ev: any = {
      sessionID: "ses-ctx",
      model: { id: "gemini-2.5-pro", providerID: AGY_ACP_PROVIDER_ID },
      system: [
        { text: "Plain system prompt" },
        {
          text: "Date\n\nRules\n\nEnv",
          metadata: {
            experimental: {
              instructions: [
                { key: "core/date", text: "Date" },
                { key: "core/rules", text: "Rules" },
                { key: "core/environment", text: "Env" },
              ],
            },
          },
        },
        {
          text: "Date only",
          metadata: { experimental: { instructions: [{ key: "core/date", text: "Date only" }] } },
        },
      ],
      messages: [],
      options: {},
    };
    await contextHooks[0]!.handler(ev);
    expect(ev.system).toEqual([
      { text: "Plain system prompt" },
      {
        text: "Rules",
        metadata: { experimental: { instructions: [{ key: "core/rules", text: "Rules" }] } },
      },
    ]);

    // Other providers' system parts are untouched.
    const otherSystem = [
      {
        text: "Date only",
        metadata: { experimental: { instructions: [{ key: "core/date", text: "Date only" }] } },
      },
    ];
    const otherEv: any = {
      sessionID: "ses-ctx",
      model: { id: "gpt-4", providerID: "openai" },
      system: otherSystem,
      messages: [],
      options: {},
    };
    await contextHooks[0]!.handler(otherEv);
    expect(otherEv.system).toBe(otherSystem);
  });

  it("applies billed priceSource before registerCatalog() when hydrating cached models from ctx.storage", async () => {
    const vertexCost = [{ input: 1.5, output: 12, cache: { read: 0.375, write: 0 } }];
    active = { type: "credential", id: "c2", label: "v", method: "external" };
    credential = { type: "external", methodID: "agent-platform" };
    const cached = [{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }];
    const storageMap = new Map<string, string>([["catalog/credential:c2", JSON.stringify(cached)]]);
    const storage: OpenCodeV2StorageDomain = {
      get: async (key) => storageMap.get(key),
      set: async (key, value) => void storageMap.set(key, value),
      remove: async (key) => void storageMap.delete(key),
    };
    const { ctx, rec } = fakeCtx({ hooks: true, providerModels: true, storage });
    rec.providers.set("google-vertex", {
      id: "google-vertex",
      models: new Map([["gemini-2.5-pro", { cost: vertexCost }]]),
    });

    // Keep listModels pending so catalog must rely purely on initial setup + hydrated cache.
    const listModels = vi.fn(() => new Promise<{ models: any[]; recognized: boolean }>(() => {}));
    await register(ctx, { listModels });
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(vertexCost);
  });

  it("reloads catalog when discover resolves billed priceSource while registerCatalog is in flight", async () => {
    const vertexCost = [{ input: 1.5, output: 12, cache: { read: 0.375, write: 0 } }];
    const zeroCost = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }];
    const cached = [{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }];
    const storageMap = new Map<string, string>([["catalog/credential:c2", JSON.stringify(cached)]]);
    const storage: OpenCodeV2StorageDomain = {
      get: async (key) => storageMap.get(key),
      set: async (key, value) => void storageMap.set(key, value),
      remove: async (key) => void storageMap.delete(key),
    };
    const { ctx, rec } = fakeCtx({ hooks: true, providerModels: true, storage });
    rec.providers.set("google-vertex", {
      id: "google-vertex",
      models: new Map([["gemini-2.5-pro", { cost: vertexCost }]]),
    });

    // Initial hydration resolves oauth-personal (priceSource = undefined), so provider.transform starts at zero cost.
    active = { type: "credential", id: "c2", label: "v", method: "external" };
    credential = { type: "external", methodID: "oauth-personal" };

    let releaseModelTransform!: () => void;
    const modelTransformGate = new Promise<void>((r) => (releaseModelTransform = r));
    let resolveDiscoverAuth!: () => void;
    const discoverAuthReady = new Promise<void>((r) => (resolveDiscoverAuth = r));

    const origProviderTransform = ctx.provider.transform;
    ctx.provider.transform = async (fn: any) => {
      const res = origProviderTransform(fn);
      // Host evaluates provider transform immediately while currentPriceSource is still undefined.
      await rec.apply();
      expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(zeroCost);
      // Auth switches to billed Vertex ADC before discover() finishes resolveAuth while registerCatalog() is awaiting.
      credential = { type: "external", methodID: "agent-platform" };
      resolveDiscoverAuth();
      return res;
    };
    const origModelTransform = ctx.model.transform;
    ctx.model.transform = async (fn: any) => {
      await modelTransformGate;
      return origModelTransform(fn);
    };

    let listModelsResolved!: () => void;
    const listModelsDone = new Promise<void>((r) => (listModelsResolved = r));
    const listModels = vi.fn(async () => {
      listModelsResolved();
      return { models: cached, recognized: true };
    });

    const probe = vi.fn(async () => {
      await discoverAuthReady;
      return ready();
    });

    const regPromise = register(ctx, { probe, listModels });
    // Let discover() finish setModels() with the identical cached model list while catalogRegistered is still false.
    await listModelsDone;
    await new Promise((r) => setTimeout(r, 10));
    expect(rec.reload).not.toHaveBeenCalled();

    releaseModelTransform();
    const reg = await regPromise;
    await reg.modelsReady;

    // registerCatalog() must detect that currentPriceSource shifted from undefined to google-vertex and reload.
    expect(rec.reload).toHaveBeenCalled();
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(vertexCost);
  });

  it("prevents stale setModels generation from clobbering appliedPriceSource and reloads on mid-await price shift", async () => {
    const events = createEventStream();
    const { ctx, rec } = fakeCtx({ hooks: true, providerModels: true });
    ctx.event = { subscribe: events.subscribe };

    const googleCost = [{ input: 1.25, output: 10, cache: { read: 0.31, write: 0 } }];
    const vertexCost = [{ input: 1.5, output: 12, cache: { read: 0.375, write: 0 } }];
    const zeroCost = [{ input: 0, output: 0, cache: { read: 0, write: 0 } }];
    rec.providers.set("google", { id: "google", models: new Map([["gemini-2.5-pro", { cost: googleCost }]]) });
    rec.providers.set("google-vertex", { id: "google-vertex", models: new Map([["gemini-2.5-pro", { cost: vertexCost }]]) });

    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-initial" };
    let nextModels = [{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro" }];
    const listModels = vi.fn(async () => ({ models: nextModels, recognized: true }));
    const reg = await register(ctx, { listModels });
    await reg.modelsReady;
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(googleCost);

    // Part 1: overlap an older generation (google) with a newer generation (oauth-personal).
    rec.reload.mockClear();
    let releaseStaleReload!: () => void;
    let staleReloadStarted!: () => void;
    const staleStarted = new Promise<void>((r) => (staleReloadStarted = r));
    let pauseNextReload = true;
    rec.reload.mockImplementation(async () => {
      if (pauseNextReload) {
        pauseNextReload = false;
        staleReloadStarted();
        await new Promise<void>((r) => (releaseStaleReload = r));
      }
    });

    // Gen A updates models under google pricing and suspends inside registry.set().
    reg.deps.onModels([{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro (stale)" }]);
    await staleStarted;

    // Gen B switches to oauth-personal with a newer model list and finishes first.
    active = undefined;
    credential = undefined;
    nextModels = [{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro (newer)" }];
    events.push({ type: "credential.switched", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    // Gen A is paused in provider reload, so model reload only fires once Gen B finishes reloadNow().
    await vi.waitFor(() => expect(rec.reload.mock.calls.filter(([k]) => k === "model")).toHaveLength(1));
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(zeroCost);

    // Release Gen A: stale generation must NOT overwrite appliedPriceSource back to "google".
    releaseStaleReload();
    await vi.waitFor(() => expect(rec.reload.mock.calls.filter(([k]) => k === "model")).toHaveLength(2));

    // Switching back to Gemini API key with the exact same models must still detect priceChanged and reload.
    rec.reload.mockClear();
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-back" };
    events.push({ type: "credential.switched", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(rec.reload.mock.calls.filter(([k]) => k === "model")).toHaveLength(1));
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(googleCost);

    // Part 2: currentPriceSource shifts mid-await within the same generation (reloaded === true).
    rec.reload.mockClear();
    active = { type: "credential", id: "c2", label: "v", method: "external" };
    credential = { type: "external", methodID: "oauth-personal" };
    events.push({ type: "credential.switched", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(rec.reload.mock.calls.filter(([k]) => k === "model")).toHaveLength(1));
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(zeroCost);

    rec.reload.mockClear();
    let releaseMidAwait!: () => void;
    let midAwaitStarted!: () => void;
    const midStarted = new Promise<void>((r) => (midAwaitStarted = r));
    let pauseMid = true;
    rec.reload.mockImplementation(async () => {
      if (pauseMid) {
        pauseMid = false;
        midAwaitStarted();
        await new Promise<void>((r) => (releaseMidAwait = r));
      }
    });

    reg.deps.onModels([{ modelId: "gemini-2.5-pro", name: "Gemini 2.5 Pro (mid-await)" }]);
    await midStarted;
    // Same connection identity switches method to agent-platform without advancing generation.
    credential = { type: "external", methodID: "agent-platform" };
    await reg.deps.auth();
    // Wait for deps.auth()'s reload to complete while onModels is still paused.
    await vi.waitFor(() => expect(rec.reload.mock.calls.filter(([k]) => k === "model")).toHaveLength(1));
    releaseMidAwait();
    // onModels finishes its own reload (model #2) and sees currentPriceSource !== appliedPriceSource -> extra reload (model #3).
    await vi.waitFor(() => expect(rec.reload.mock.calls.filter(([k]) => k === "model")).toHaveLength(3));
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/gemini-2.5-pro`)?.cost).toEqual(vertexCost);
  });
});

describe("registerAgyAcpProvider: integration and auth", () => {
  it.each([
    ["ready", ready("/fake/agy")],
    ["missing", { status: "missing" } as AgyProbe],
    ["too_old", { status: "too_old", path: "/fake/agy", version: "1.5.8" } as AgyProbe],
    ["failed", { status: "failed", path: "/fake/agy", error: "bad output" } as AgyProbe],
  ])("adds external and key auth methods when probe is %s", async (_name, probeResult) => {
    const { ctx, rec } = fakeCtx();
    await register(ctx, { probe: async () => probeResult });
    await rec.apply();
    expect(rec.integrations.get(AGY_ACP_PROVIDER_ID).name).toMatch(/Antigravity/);
    const methods = rec.methods.map((m) => m.method);
    expect(rec.methods.every((m) => m.integrationID === AGY_ACP_PROVIDER_ID)).toBe(true);
    const byId = (id: string) => methods.find((m) => m.id === id);
    expect(byId("oauth-personal")).toMatchObject({
      id: "oauth-personal",
      type: "external",
      label: "Google login (personal account, via agy)",
    });
    expect("command" in byId("oauth-personal")).toBe(false);
    expect(byId("oauth-personal").form?.[0]?.description).toBe(
      'Run "agy login" (or "agy" on older versions) in a terminal and sign in with your Google account, then confirm here.',
    );
    expect(byId("oauth-business")).toMatchObject({
      id: "oauth-business",
      type: "external",
      label: "Google login (Gemini Enterprise / Workspace, via agy)",
    });
    expect("command" in byId("oauth-business")).toBe(false);
    expect(byId("oauth-business").form?.[0]?.description).toBe(
      'Run "agy login" (or "agy" on older versions) in a terminal and sign in with your Gemini Enterprise or Workspace account, then confirm here.',
    );
    expect(byId("agent-platform")).toMatchObject({ type: "external" });
    expect(JSON.stringify(byId("agent-platform").form)).toMatch(/gcloud auth application-default login/);
    expect(methods.find((m) => m.type === "key")).toMatchObject({ type: "key", label: "Gemini API key" });
    expect(methods).toHaveLength(4);
    expect(rec.integrationReload).not.toHaveBeenCalled();
  });

  it("oauth-personal description uses agy login and omits the stale ToS warning", async () => {
    const m = AGY_ACP_AUTH_METHODS.map((r) => r.method).find((x) => "id" in x && x.id === "oauth-personal");
    expect(m).toMatchObject({ type: "external" });
    expect(m && m.type === "external" ? m.form?.[0]?.description : undefined).toBe(
      'Run "agy login" (or "agy" on older versions) in a terminal and sign in with your Google account, then confirm here.',
    );
  });

  it("does not reload integration on probe transitions", async () => {
    const events = createEventStream();
    const { ctx, rec } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };

    let resolveInitial!: (p: AgyProbe) => void;
    const probe = vi
      .fn<() => Promise<AgyProbe>>()
      .mockImplementationOnce(() => new Promise<AgyProbe>((r) => (resolveInitial = r)))
      .mockResolvedValueOnce({ status: "missing" })
      .mockResolvedValueOnce(ready("/opt/agy"));

    const reg = await registerAgyAcpProvider(ctx, {
      probe,
      installer: async () => {},
      store: new SessionStore(path.join(dir, "sessions.json")),
      pool: new AgyProcessPool(),
      log: vi.fn(),
      listModels: async () => ({ models: [], recognized: true }),
      modelsStartupWaitMs: 0,
    });
    regs.push(reg);

    resolveInitial(ready("/fake/agy"));
    await reg.ready;
    events.push({ type: "credential.switched", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    events.push({ type: "credential.updated", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(3));
    expect(rec.integrationReload).not.toHaveBeenCalled();
  });

  it("maps stored credentials to the agy auth method and api key", async () => {
    const { ctx } = fakeCtx();
    const reg = await register(ctx);
    expect((await reg.deps.auth()).method).toBe("oauth-personal");
    expect((await reg.deps.auth()).apiKey).toBeUndefined();

    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-test" };
    expect((await reg.deps.auth()).method).toBe("gemini-api-key");
    expect((await reg.deps.auth()).apiKey).toBe("AIza-test");

    active = { type: "credential", id: "c2", label: "v", method: "external" };
    credential = { type: "external", methodID: "oauth-personal" };
    expect((await reg.deps.auth()).method).toBe("oauth-personal");
    expect((await reg.deps.auth()).apiKey).toBeUndefined();

    credential = { type: "external", methodID: "oauth-business" };
    expect((await reg.deps.auth()).method).toBe("oauth-business");
    expect((await reg.deps.auth()).apiKey).toBeUndefined();

    credential = { type: "external", methodID: "agent-platform" };
    expect((await reg.deps.auth()).method).toBe("agent-platform");
    expect((await reg.deps.auth()).apiKey).toBeUndefined();

    credential = { type: "external", methodID: "bogus" };
    expect((await reg.deps.auth()).method).toBe("oauth-personal");
    credential = { type: "command", methodID: "oauth-business" };
    expect((await reg.deps.auth()).method).toBe("oauth-personal");
    credential = { type: "oauth", access: "a" };
    expect((await reg.deps.auth()).method).toBe("oauth-personal");
  });

  it("treats a failing connection lookup as no credential", async () => {
    const { ctx } = fakeCtx();
    ctx.integration.connection.active = async () => {
      throw new Error("boom");
    };
    const reg = await register(ctx);
    expect((await reg.deps.auth()).method).toBe("oauth-personal");
  });

  it("works without a connection API", async () => {
    const { ctx } = fakeCtx({ noConnection: true });
    const reg = await register(ctx, { probe: async () => ({ status: "missing" }) });
    expect((await reg.deps.auth()).method).toBe("oauth-personal");
    expect(reg.status().status).toBe("missing");
  });

  it("passes the stored API key to the agy child as GEMINI_API_KEY", async () => {
    const agy = launcher([INIT, { expect: "authenticate", reply: {} }, NEW, PROMPT_OK]);
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-test" };
    const { ctx, rec } = fakeCtx();
    await register(ctx, { probe: async () => ready(agy.path), env: agy.env });
    const parts = await collect((await (await languageModel(rec)).doStream(turn())).stream);
    expect(parts.some((p) => p.type === "error")).toBe(false);
    const start = agy.entries().find((e) => e.kind === "start");
    expect(start.env.GEMINI_API_KEY).toBe("set");
  });

  it("api_key_switch_respawns_process", async () => {
    const agy = launcher([INIT, { expect: "authenticate", reply: {} }, NEW, PROMPT_OK]);
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-first-key" };
    const { ctx, rec } = fakeCtx();
    await register(ctx, { probe: async () => ready(agy.path), env: agy.env });
    const model = await languageModel(rec);
    const first = await collect((await model.doStream(turn())).stream);
    expect(first.some((p) => p.type === "error")).toBe(false);
    // Same connection, different key: agy must restart with the new key.
    credential = { type: "key", key: "AIza-second-key" };
    const second = await collect((await model.doStream(turn())).stream);
    expect(second.some((p) => p.type === "error")).toBe(false);
    expect(agy.entries().filter((e) => e.kind === "start")).toHaveLength(2);
    const stored = readFileSync(path.join(dir, "sessions.json"), "utf8");
    expect(stored).not.toContain("AIza");
  });

  it("does not set GEMINI_API_KEY when no key is stored", async () => {
    const agy = launcher([INIT, { expect: "authenticate", reply: {} }, NEW, PROMPT_OK]);
    const { ctx, rec } = fakeCtx();
    await register(ctx, { probe: async () => ready(agy.path), env: agy.env });
    await collect((await (await languageModel(rec)).doStream(turn())).stream);
    const start = agy.entries().find((e) => e.kind === "start");
    expect(start.env.GEMINI_API_KEY).toBe("unset");
  });
});

describe("registerAgyAcpProvider: status", () => {
  it("missing probe -> missing with an install hint", async () => {
    const { ctx, rec } = fakeCtx();
    const reg = await register(ctx, { probe: async () => ({ status: "missing" }) });
    expect(reg.status()).toMatchObject({ status: "missing", message: expect.stringMatching(/Install the Antigravity CLI/) });
    const parts = await collect((await (await languageModel(rec)).doStream(turn())).stream);
    const error = parts.find((p) => p.type === "error") as any;
    expect(error.error.code).toBe("missing");
  });

  it("too_old probe -> failed naming the minimum version", async () => {
    const { ctx } = fakeCtx();
    const reg = await register(ctx, { probe: async () => ({ status: "too_old", path: "/x/agy", version: "1.5.8" }) });
    expect(reg.status()).toMatchObject({ status: "failed", message: expect.stringContaining("1.5.10") });
  });

  it("failed probe -> failed with the probe error", async () => {
    const { ctx } = fakeCtx();
    const reg = await register(ctx, { probe: async () => ({ status: "failed", path: "/x/agy", error: "bad output" }) });
    expect(reg.status()).toMatchObject({ status: "failed", message: expect.stringContaining("bad output") });
  });

  it("a throwing probe -> failed", async () => {
    const { ctx } = fakeCtx();
    const reg = await register(ctx, {
      probe: async () => {
        throw new Error("exec exploded");
      },
    });
    expect(reg.status()).toMatchObject({ status: "failed", message: expect.stringContaining("exec exploded") });
  });

  it("ready probe -> ready", async () => {
    const { ctx } = fakeCtx();
    const reg = await register(ctx);
    expect(reg.status()).toEqual({ status: "ready", version: MIN_AGY_VERSION });
  });

  it("authenticate failure during a turn -> needs_auth, then a good turn -> ready", async () => {
    const agy = launcher([
      INIT,
      { expect: "authenticate", error: { code: -32000, message: "Authentication required" } },
    ]);
    active = { type: "credential", id: "c2", label: "g", method: "external" };
    credential = { type: "external", methodID: "oauth-personal" };
    const { ctx, rec } = fakeCtx();
    const reg = await register(ctx, { probe: async () => ready(agy.path), env: agy.env });
    const parts = await collect((await (await languageModel(rec)).doStream(turn())).stream);
    const err = (parts.find((p) => p.type === "error") as any).error;
    expect(APICallError.isInstance(err)).toBe(true);
    expect(err.statusCode).toBe(401);
    expect(err.cause).toBeInstanceOf(AgyAcpError);
    expect((err.cause as AgyAcpError).code).toBe("auth_required");
    expect(reg.status()).toMatchObject({ status: "needs_auth", message: expect.stringMatching(/Sign in/) });
    await vi.waitFor(() => expect(rec.statusCalls).toHaveLength(1));
    expect(rec.statusCalls.at(-1)).toMatchObject({
      integrationID: AGY_ACP_PROVIDER_ID,
      connection: active,
      status: { status: "needs_auth" },
    });

    writeFileSync(
      path.join(dir, "scenario.json"),
      JSON.stringify([INIT, { expect: "authenticate", reply: {} }, NEW, PROMPT_OK]),
    );
    await collect((await (await languageModel(rec)).doStream(turn("ses-2"))).stream);
    expect(reg.status().status).toBe("ready");
    await vi.waitFor(() => expect(rec.statusCalls).toHaveLength(2));
    expect(rec.statusCalls.at(-1)).toMatchObject({ connection: active, status: undefined });
  });

  it("re-probes when the active credential changes", async () => {
    const { ctx } = fakeCtx();
    const probe = vi.fn(async () => ready());
    const reg = await register(ctx, { probe });
    expect(probe).toHaveBeenCalledTimes(1);
    await reg.deps.auth();
    expect(probe).toHaveBeenCalledTimes(1);
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "k" };
    await reg.deps.auth();
    expect(probe).toHaveBeenCalledTimes(2);
    await reg.deps.auth();
    expect(probe).toHaveBeenCalledTimes(2);
  });
});

describe("registerAgyAcpProvider: lazy plugin install", () => {
  it("plugin_install_is_lazy", async () => {
    const agy = launcher([INIT, { expect: "authenticate", reply: {} }, NEW, PROMPT_OK]);
    const installer = vi.fn(async () => {});
    const { ctx, rec } = fakeCtx();
    await register(ctx, { probe: async () => ready(agy.path), env: agy.env, installer });
    expect(installer).not.toHaveBeenCalled();
    const model = await languageModel(rec);
    await collect((await model.doStream(turn())).stream);
    expect(installer).toHaveBeenCalledTimes(1);
    await collect((await model.doStream(turn("ses-x"))).stream);
    expect(installer).toHaveBeenCalledTimes(1);
  });

  it("retries the installer after a failure", async () => {
    const installer = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("install broke"))
      .mockResolvedValue(undefined);
    const { ctx } = fakeCtx();
    const reg = await register(ctx, { installer });
    await expect(reg.deps.ensurePlugin()).rejects.toThrow("install broke");
    await reg.deps.ensurePlugin();
    await reg.deps.ensurePlugin();
    expect(installer).toHaveBeenCalledTimes(2);
  });

  it("the real installer notifies once with one info log and one toast", async () => {
    const statePath = path.join(dir, "agy-state.json");
    const exec: ExecFn = (_file, args) =>
      new Promise((resolve, reject) => {
        execFile(process.execPath, [fakeCli, ...args], { env: { ...process.env, FAKE_AGY_STATE: statePath } }, (error, stdout, stderr) =>
          error ? reject(error) : resolve({ stdout: String(stdout), stderr: String(stderr) }),
        );
      });
    const log = vi.fn();
    const { ctx, rec } = fakeCtx();
    const reg = await register(ctx, { installer: undefined, installerOptions: { exec, dataDir: dir }, log });
    expect(existsSync(statePath)).toBe(false);
    await reg.deps.ensurePlugin();
    await reg.deps.ensurePlugin();
    const infos = log.mock.calls.filter((c) => c[0] === "info");
    expect(infos).toHaveLength(1);
    expect(infos[0][1]).toContain("agy plugin uninstall opencode-bridge");
    const infoToasts = () => rec.toasts.filter((t) => t.body.variant === "info");
    await vi.waitFor(() => expect(infoToasts()).toHaveLength(1));
    expect(infoToasts()[0].body).toMatchObject({ variant: "info", message: expect.stringContaining("agy plugin uninstall opencode-bridge") });
  });

  it("refuses to install when the probe is not ready", async () => {
    const installer = vi.fn(async () => {});
    const { ctx } = fakeCtx();
    const reg = await register(ctx, { probe: async () => ({ status: "missing" }), installer });
    await expect(reg.deps.ensurePlugin()).rejects.toMatchObject({ code: "missing" });
    expect(installer).not.toHaveBeenCalled();
    expect(reg.deps.agyPath).toBe("agy");
  });
});

describe("registerAgyAcpProvider: lifecycle", () => {
  it("registers nothing for a remote workspace", async () => {
    const installer = vi.fn(async () => {});
    const probe = vi.fn(async () => ready());
    const { ctx, rec } = fakeCtx({ workspaceID: "wrk_1" });
    const reg = await registerAgyAcpProvider(ctx, { installer, probe });
    await reg.ready;
    await rec.apply();
    expect(rec.providers.size).toBe(0);
    expect(rec.sdkHooks).toHaveLength(0);
    expect(rec.sessionHooks).toHaveLength(0);
    expect(installer).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
    await reg.dispose();
  });

  it("dispose() disposes every pooled process", async () => {
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    const { ctx } = fakeCtx();
    const reg = await register(ctx, { pool });
    await reg.dispose();
    expect(disposeAll).toHaveBeenCalledTimes(1);
  });

  it("dispose() awaits and disposes catalog, integration, aisdk, and session registrations", async () => {
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    const order: string[] = [];
    const makeHandle = (label: string) => ({
      dispose: vi.fn(async () => {
        await Promise.resolve();
        order.push(label);
      }),
    });
    const catalogHandle = makeHandle("catalog");
    const integrationHandle = makeHandle("integration");
    const sdkHandle = makeHandle("sdk");
    const modelRequestHandle = makeHandle("model.request");
    const retryHandle = makeHandle("retry");
    const contextHandle = makeHandle("context");
    const idleHandle = makeHandle("experimental.idle");

    const { ctx } = fakeCtx();
    ctx.catalog.transform = vi.fn(async () => catalogHandle);
    ctx.integration.transform = vi.fn(async () => integrationHandle);
    ctx.aisdk.hook = vi.fn(async () => sdkHandle);
    ctx.session.hook = vi.fn(async (name: string) =>
      name === "model.request"
        ? modelRequestHandle
        : name === "retry"
          ? retryHandle
          : name === "context"
            ? contextHandle
            : idleHandle,
    );

    const reg = await register(ctx, { pool });
    await reg.dispose();

    expect(catalogHandle.dispose).toHaveBeenCalledTimes(1);
    expect(integrationHandle.dispose).toHaveBeenCalledTimes(1);
    expect(sdkHandle.dispose).toHaveBeenCalledTimes(1);
    expect(modelRequestHandle.dispose).toHaveBeenCalledTimes(1);
    expect(retryHandle.dispose).toHaveBeenCalledTimes(1);
    expect(contextHandle.dispose).toHaveBeenCalledTimes(1);
    expect(idleHandle.dispose).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["catalog", "integration", "sdk", "model.request", "retry", "context", "experimental.idle"]);
    expect(disposeAll).toHaveBeenCalledTimes(1);
  });

  it("dispose() disposes provider/model transforms and tolerates throwing disposers", async () => {
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    const providerDispose = vi.fn(() => {
      throw new Error("sync boom");
    });
    const modelDispose = vi.fn(async () => {
      throw new Error("async boom");
    });
    const integrationDispose = vi.fn(async () => {});
    const sdkDispose = vi.fn();
    const modelRequestDispose = vi.fn();
    const retryDispose = vi.fn(async () => {});
    const contextDispose = vi.fn(async () => {});
    const idleDispose = vi.fn(async () => {});

    const { ctx } = fakeCtx({ hooks: true });
    ctx.provider.transform = vi.fn(async () => ({ dispose: providerDispose }));
    ctx.model.transform = vi.fn(async () => ({ dispose: modelDispose }));
    ctx.integration.transform = vi.fn(async () => ({ dispose: integrationDispose }));
    ctx.aisdk.hook = vi.fn(async () => ({ dispose: sdkDispose }));
    ctx.session.hook = vi.fn(async (name: string) => ({
      dispose:
        name === "model.request"
          ? modelRequestDispose
          : name === "retry"
            ? retryDispose
            : name === "context"
              ? contextDispose
              : idleDispose,
    }));

    const reg = await register(ctx, { pool });
    await expect(reg.dispose()).resolves.toBeUndefined();

    expect(providerDispose).toHaveBeenCalledTimes(1);
    expect(modelDispose).toHaveBeenCalledTimes(1);
    expect(integrationDispose).toHaveBeenCalledTimes(1);
    expect(sdkDispose).toHaveBeenCalledTimes(1);
    expect(modelRequestDispose).toHaveBeenCalledTimes(1);
    expect(retryDispose).toHaveBeenCalledTimes(1);
    expect(contextDispose).toHaveBeenCalledTimes(1);
    expect(idleDispose).toHaveBeenCalledTimes(1);
    expect(disposeAll).toHaveBeenCalledTimes(1);
  });

  it("cleans up earlier registrations and marks disposed when setup fails mid-way", async () => {
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    const catalogDispose = vi.fn(async () => {});
    const integrationDispose = vi.fn(async () => {});
    const sdkDispose = vi.fn(async () => {});
    const modelRequestDispose = vi.fn(async () => {});

    let resolveList!: (v: { models: Array<{ modelId: string }>; recognized: boolean }) => void;
    const listModels = vi.fn(
      () => new Promise<{ models: Array<{ modelId: string }>; recognized: boolean }>((r) => (resolveList = r)),
    );

    const { ctx, rec } = fakeCtx();
    ctx.catalog.transform = vi.fn(async () => ({ dispose: catalogDispose }));
    ctx.integration.transform = vi.fn(async () => ({ dispose: integrationDispose }));
    ctx.aisdk.hook = vi.fn(async () => ({ dispose: sdkDispose }));
    ctx.session.hook = vi.fn(async (name: string) => {
      if (name === "model.request") return { dispose: modelRequestDispose };
      throw new Error("retry hook rejected");
    });

    await expect(
      registerAgyAcpProvider(ctx, {
        probe: async () => ready(),
        installer: async () => {},
        store: new SessionStore(path.join(dir, "sessions.json")),
        pool,
        log: vi.fn(),
        listModels,
        modelsStartupWaitMs: 0,
      }),
    ).rejects.toThrow("retry hook rejected");

    expect(catalogDispose).toHaveBeenCalledTimes(1);
    expect(integrationDispose).toHaveBeenCalledTimes(1);
    expect(sdkDispose).toHaveBeenCalledTimes(1);
    expect(modelRequestDispose).toHaveBeenCalledTimes(1);
    expect(disposeAll).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
    resolveList({ models: [{ modelId: "m-late" }], recognized: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(rec.reload).not.toHaveBeenCalled();
  });

  it("does not mutate status, resolve auth, or call listModels when probe settles after dispose", async () => {
    const { ctx, rec } = fakeCtx();
    const activeSpy = vi.spyOn(ctx.integration.connection, "active");
    let resolveProbe!: (p: AgyProbe) => void;
    const probe = vi.fn(() => new Promise<AgyProbe>((r) => (resolveProbe = r)));
    const listModels = vi.fn(async () => ({ models: [{ modelId: "m1" }], recognized: true }));
    const log = vi.fn();

    const reg = await registerAgyAcpProvider(ctx, {
      probe,
      installer: async () => {},
      store: new SessionStore(path.join(dir, "sessions.json")),
      pool: new AgyProcessPool(),
      log,
      listModels,
      modelsStartupWaitMs: 0,
    });
    expect(reg.status()).toEqual({ status: "checking" });
    log.mockClear();

    await reg.dispose();
    resolveProbe(ready());
    await reg.ready;
    await reg.modelsReady;

    expect(listModels).not.toHaveBeenCalled();
    expect(activeSpy).not.toHaveBeenCalled();
    expect(reg.status()).toEqual({ status: "checking" });
    expect(rec.statusCalls).toEqual([]);
    expect(log).not.toHaveBeenCalled();
    expect(rec.reload).not.toHaveBeenCalled();
    expect(rec.integrationReload).not.toHaveBeenCalled();

    reg.deps.onAuthStatus?.("late auth failure");
    await new Promise((r) => setTimeout(r, 10));
    expect(reg.status()).toEqual({ status: "checking" });
    expect(rec.statusCalls).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });

  it("does not log status warning when a failing probe settles after dispose", async () => {
    const { ctx } = fakeCtx();
    let resolveProbe!: (p: AgyProbe) => void;
    const probe = vi.fn(() => new Promise<AgyProbe>((r) => (resolveProbe = r)));
    const log = vi.fn();

    const reg = await registerAgyAcpProvider(ctx, {
      probe,
      installer: async () => {},
      store: new SessionStore(path.join(dir, "sessions.json")),
      pool: new AgyProcessPool(),
      log,
      listModels: vi.fn(async () => ({ models: [], recognized: true })),
      modelsStartupWaitMs: 0,
    });
    log.mockClear();

    await reg.dispose();
    resolveProbe({ status: "missing" });
    await reg.ready;
    await reg.modelsReady;

    expect(reg.status()).toEqual({ status: "checking" });
    expect(log).not.toHaveBeenCalled();
  });

  it("skips listModels if disposed during resolveAuth and suppresses post-dispose listModels warnings", async () => {
    // Disposed while resolveAuth is pending -> listModels must not run.
    {
      const { ctx } = fakeCtx();
      let resolveActive!: (v: any) => void;
      ctx.integration.connection.active = vi.fn(() => new Promise((r) => (resolveActive = r)));
      const listModels = vi.fn(async () => ({ models: [], recognized: true }));
      const reg = await register(ctx, { listModels });
      await vi.waitFor(() => expect(ctx.integration.connection.active).toHaveBeenCalledTimes(1));

      await reg.dispose();
      resolveActive(undefined);
      await reg.modelsReady;
      expect(listModels).not.toHaveBeenCalled();
    }

    // Disposed while listModels is pending -> unrecognized or rejecting result logs no warning.
    for (const outcome of ["unrecognized", "reject"] as const) {
      const { ctx } = fakeCtx();
      const log = vi.fn();
      let resolveList!: (v: { models: any[]; recognized: boolean }) => void;
      let rejectList!: (e: Error) => void;
      const listModels = vi.fn(
        () =>
          new Promise<{ models: any[]; recognized: boolean }>((res, rej) => {
            resolveList = res;
            rejectList = rej;
          }),
      );
      const reg = await register(ctx, { listModels, log });
      await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(1));
      log.mockClear();

      await reg.dispose();
      if (outcome === "unrecognized") resolveList({ models: [], recognized: false });
      else rejectList(new Error("late failure"));
      await reg.modelsReady;
      expect(log).not.toHaveBeenCalled();
    }
  });

  it("memoizes concurrent dispose() calls until teardown finishes and runs disposers once", async () => {
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    let releaseDisposer!: () => void;
    const disposerGate = new Promise<void>((resolve) => {
      releaseDisposer = resolve;
    });
    const catalogDispose = vi.fn(() => disposerGate);

    const { ctx } = fakeCtx();
    ctx.catalog.transform = vi.fn(async () => ({ dispose: catalogDispose }));

    const reg = await register(ctx, { pool });
    let firstDone = false;
    let secondDone = false;
    const first = reg.dispose().then(() => {
      firstDone = true;
    });
    const second = reg.dispose().then(() => {
      secondDone = true;
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(firstDone).toBe(false);
    expect(secondDone).toBe(false);
    expect(disposeAll).not.toHaveBeenCalled();

    releaseDisposer();
    await Promise.all([first, second]);
    expect(firstDone).toBe(true);
    expect(secondDone).toBe(true);
    expect(catalogDispose).toHaveBeenCalledTimes(1);
    expect(disposeAll).toHaveBeenCalledTimes(1);
  });

  it("uses default deps when no overrides are given", async () => {
    const { ctx } = fakeCtx();
    const reg = await registerAgyAcpProvider(ctx, { probe: async () => ({ status: "missing" }) });
    regs.push(reg);
    await reg.ready;
    expect(reg.deps.cwd).toBe(dir);
    expect(reg.deps.store).toBeInstanceOf(SessionStore);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    reg.deps.log("info", "hello");
    expect(info).toHaveBeenCalledWith("[Agy ACP] hello");
  });
});

function createEventStream() {
  const queue: any[] = [];
  const waiters: Array<{ resolve: (r: IteratorResult<any>) => void; reject: (e: unknown) => void }> = [];
  let closed = false;
  let failure: unknown;
  let hasFailure = false;
  let subscribeOpts: { types?: string[]; signal?: AbortSignal } | undefined;

  const end = () => {
    if (closed) return;
    closed = true;
    for (const w of waiters.splice(0)) w.resolve({ value: undefined, done: true });
  };

  const push = (ev: any) => {
    if (closed) return;
    const waiter = waiters.shift();
    if (waiter) waiter.resolve({ value: ev, done: false });
    else queue.push(ev);
  };

  const fail = (err: unknown) => {
    if (closed) return;
    closed = true;
    hasFailure = true;
    failure = err;
    for (const w of waiters.splice(0)) w.reject(err);
  };

  const returnSpy = vi.fn(async (): Promise<IteratorResult<any>> => {
    end();
    return { value: undefined, done: true };
  });

  const subscribe = vi.fn((opts?: { types?: string[]; signal?: AbortSignal }) => {
    subscribeOpts = opts;
    opts?.signal?.addEventListener("abort", () => end(), { once: true });
    return {
      [Symbol.asyncIterator]() {
        return {
          next(): Promise<IteratorResult<any>> {
            if (queue.length > 0) return Promise.resolve({ value: queue.shift()!, done: false });
            if (hasFailure) {
              const err = failure;
              hasFailure = false;
              return Promise.reject(err);
            }
            if (closed) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve, reject) => waiters.push({ resolve, reject }));
          },
          return: returnSpy,
        };
      },
    };
  });

  return {
    subscribe,
    push,
    fail,
    end,
    returnSpy,
    get opts() {
      return subscribeOpts;
    },
  };
}

describe("registerAgyAcpProvider: events and per-session cwd", () => {
  it("subscribes to lifecycle and credential events and aborts + returns iterator on dispose()", async () => {
    const events = createEventStream();
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };

    const reg = await register(ctx);

    expect(events.subscribe).toHaveBeenCalledTimes(1);
    expect(events.opts?.types).toEqual([
      "session.deleted",
      "session.moved",
      "session.execution.succeeded",
      "session.execution.failed",
      "session.execution.interrupted",
      "credential.switched",
      "credential.updated",
      "location.shutdown",
    ]);
    expect(events.opts?.signal?.aborted).toBe(false);

    await reg.dispose();

    expect(events.opts?.signal?.aborted).toBe(true);
    expect(events.returnSpy).toHaveBeenCalledTimes(1);
  });

  it("does not subscribe to events for a remote workspace or when required registration fails", async () => {
    const remoteEvents = createEventStream();
    const remote = fakeCtx({ workspaceID: "wrk_1" });
    remote.ctx.event = { subscribe: remoteEvents.subscribe };
    const remoteReg = await registerAgyAcpProvider(remote.ctx, { probe: async () => ready(), installer: async () => {} });
    expect(remoteEvents.subscribe).not.toHaveBeenCalled();
    await remoteReg.dispose();

    const failEvents = createEventStream();
    const failing = fakeCtx();
    failing.ctx.event = { subscribe: failEvents.subscribe };
    failing.ctx.session.hook = vi.fn(async () => {
      throw new Error("hook failed");
    });
    await expect(
      registerAgyAcpProvider(failing.ctx, {
        probe: async () => ready(),
        installer: async () => {},
        store: new SessionStore(path.join(dir, "sessions.json")),
        pool: new AgyProcessPool(),
        log: vi.fn(),
        listModels: async () => ({ models: [], recognized: true }),
        modelsStartupWaitMs: 0,
      }),
    ).rejects.toThrow("hook failed");
    expect(failEvents.subscribe).not.toHaveBeenCalled();
  });

  it("session.deleted releases the pooled process, clears cached cwd, and deletes the SessionStore entry", async () => {
    const events = createEventStream();
    const sessionDir = mkdtempSync(path.join(os.tmpdir(), "agy-ses-del-"));
    const sessionGet = vi.fn(async () => ({ location: { directory: sessionDir } }));
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };
    ctx.session.get = sessionGet;

    const pool = new AgyProcessPool<any>();
    const entryDispose = vi.fn(async () => {});
    await pool.acquire("ses-1", "fp-1", async () => ({ dispose: entryDispose }));
    const store = new SessionStore(path.join(dir, "sessions.json"));
    await store.set("ses-1", {
      agySessionId: "agy-1",
      fingerprint: "fp-1",
      messageHashes: [],
      interrupted: false,
      updatedAt: Date.now(),
    });

    const reg = await register(ctx, { pool, store });
    expect(await reg.deps.resolveCwd!("ses-1")).toBe(sessionDir);
    expect(sessionGet).toHaveBeenCalledTimes(1);

    events.push({ type: "session.deleted", data: { sessionID: "ses-1" } });

    await vi.waitFor(() => expect(entryDispose).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect(await store.get("ses-1")).toBeUndefined());
    expect(pool.get("ses-1")).toBeUndefined();

    // Cached cwd was cleared so a subsequent resolveCwd queries ctx.session.get again.
    sessionGet.mockResolvedValueOnce({ location: { directory: undefined } } as any);
    expect(await reg.deps.resolveCwd!("ses-1")).toBeUndefined();
    expect(sessionGet).toHaveBeenCalledTimes(2);
  });

  it("session.moved updates cached resolveCwd, releases pooled process, and deletes SessionStore entry", async () => {
    const events = createEventStream();
    const dirA = mkdtempSync(path.join(os.tmpdir(), "agy-move-a-"));
    const dirB = mkdtempSync(path.join(os.tmpdir(), "agy-move-b-"));
    const agy = launcher([INIT, { expect: "authenticate", reply: {} }, NEW, PROMPT_OK]);
    const { ctx, rec } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };
    ctx.session.get = vi.fn(async () => ({ location: { directory: dirA } }));

    const pool = new AgyProcessPool<any>();
    const store = new SessionStore(path.join(dir, "sessions.json"));
    const reg = await register(ctx, { probe: async () => ready(agy.path), env: agy.env, pool, store });

    const model = await languageModel(rec);
    const first = await collect((await model.doStream(turn("ses-move"))).stream);
    expect(first.some((p) => p.type === "error")).toBe(false);
    expect(pool.get("ses-move")).toBeDefined();
    expect(await store.get("ses-move")).toBeDefined();

    events.push({ type: "session.moved", data: { sessionID: "ses-move", location: { directory: dirB } } });

    await vi.waitFor(() => expect(pool.get("ses-move")).toBeUndefined());
    await vi.waitFor(async () => expect(await store.get("ses-move")).toBeUndefined());
    expect(await reg.deps.resolveCwd!("ses-move")).toBe(dirB);

    const second = await collect((await model.doStream(turn("ses-move"))).stream);
    expect(second.some((p) => p.type === "error")).toBe(false);
    const news = agy.entries().filter((e) => e.kind === "recv" && e.message.method === "session/new");
    expect(news).toHaveLength(2);
    expect(news[0].message.params.cwd).toBe(dirA);
    expect(news[1].message.params.cwd).toBe(dirB);

    // session.moved without a valid directory clears the cached cwd as well.
    events.push({ type: "session.moved", data: { sessionID: "ses-move", location: { directory: "" } } });
    await vi.waitFor(() => expect(pool.get("ses-move")).toBeUndefined());
    ctx.session.get.mockResolvedValueOnce(undefined);
    expect(await reg.deps.resolveCwd!("ses-move")).toBeUndefined();
  });

  it("resolveCwd falls back to ctx.session.get, caches it, and handles missing or failing session.get", async () => {
    const sesDir = mkdtempSync(path.join(os.tmpdir(), "agy-resolve-"));
    const { ctx } = fakeCtx();
    ctx.session.get = vi.fn(async ({ sessionID }: { sessionID: string }) =>
      sessionID === "ses-ok"
        ? { location: { directory: sesDir } }
        : sessionID === "ses-boom"
          ? Promise.reject(new Error("session lookup failed"))
          : undefined,
    );

    const reg = await register(ctx);
    expect(await reg.deps.resolveCwd!("ses-ok")).toBe(sesDir);
    expect(await reg.deps.resolveCwd!("ses-ok")).toBe(sesDir);
    expect(ctx.session.get).toHaveBeenCalledTimes(1);

    expect(await reg.deps.resolveCwd!("ses-missing")).toBeUndefined();
    expect(await reg.deps.resolveCwd!("ses-boom")).toBeUndefined();

    // Clears cached sessionCwds on dispose().
    await reg.dispose();
    ctx.session.get.mockResolvedValueOnce(undefined);
    expect(await reg.deps.resolveCwd!("ses-ok")).toBeUndefined();

    // Works when ctx.session.get is absent.
    const { ctx: noGetCtx } = fakeCtx();
    const regNoGet = await register(noGetCtx);
    expect(await regNoGet.deps.resolveCwd!("ses-1")).toBeUndefined();
  });

  it("credential.switched and credential.updated for google-agy-acp re-probe and re-discover models; other integrations are ignored", async () => {
    const events = createEventStream();
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };
    const probe = vi.fn(async () => ready());
    const listModels = vi.fn(async () => ({ models: [{ modelId: "m1" }], recognized: true }));

    const reg = await register(ctx, { probe, listModels });
    await reg.modelsReady;
    expect(probe).toHaveBeenCalledTimes(1);
    expect(listModels).toHaveBeenCalledTimes(1);

    // Other integration is ignored.
    events.push({ type: "credential.switched", data: { integrationID: "openai" } });
    events.push({ type: "credential.updated", data: { integrationID: "anthropic" } });
    await new Promise((r) => setTimeout(r, 20));
    expect(probe).toHaveBeenCalledTimes(1);
    expect(listModels).toHaveBeenCalledTimes(1);

    events.push({ type: "credential.switched", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));

    events.push({ type: "credential.updated", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(3));
  });

  it("location.shutdown triggers handle.dispose() and cleans up registrations and pool", async () => {
    const events = createEventStream();
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    const catalogDispose = vi.fn(async () => {});
    const { ctx } = fakeCtx();
    ctx.catalog.transform = vi.fn(async () => ({ dispose: catalogDispose }));
    ctx.event = { subscribe: events.subscribe };

    await register(ctx, { pool });

    events.push({ type: "location.shutdown", data: {} });

    await vi.waitFor(() => expect(catalogDispose).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(disposeAll).toHaveBeenCalledTimes(1));
    expect(events.opts?.signal?.aborted).toBe(true);
    expect(events.returnSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["another directory", () => ({ directory: path.join(os.tmpdir(), "agy-other-location") })],
    ["a workspace sharing this directory", (own: string) => ({ directory: own, workspaceID: "wrk_other" })],
  ])("location.shutdown for %s is ignored and later events are still handled", async (_name, other) => {
    const events = createEventStream();
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    const release = vi.spyOn(pool, "release");
    const catalogDispose = vi.fn(async () => {});
    const { ctx } = fakeCtx();
    ctx.catalog.transform = vi.fn(async () => ({ dispose: catalogDispose }));
    ctx.event = { subscribe: events.subscribe };

    const reg = await register(ctx, { pool });

    events.push({ type: "location.shutdown", location: other(ctx.location.directory), data: {} });
    events.push({ type: "session.deleted", data: { sessionID: "ses-after" } });

    await vi.waitFor(() => expect(release).toHaveBeenCalledWith("ses-after"));
    expect(catalogDispose).not.toHaveBeenCalled();
    expect(disposeAll).not.toHaveBeenCalled();
    expect(events.opts?.signal?.aborted).toBe(false);
    await reg.dispose();
  });

  it.each([
    ["this directory", (own: string) => own],
    ["this directory with a trailing separator", (own: string) => own + path.sep],
  ])("location.shutdown for %s disposes the registration", async (_name, dir) => {
    const events = createEventStream();
    const pool = new AgyProcessPool<any>();
    const disposeAll = vi.spyOn(pool, "disposeAll");
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };

    await register(ctx, { pool });
    events.push({ type: "location.shutdown", location: { directory: dir(ctx.location.directory) }, data: {} });

    await vi.waitFor(() => expect(disposeAll).toHaveBeenCalledTimes(1));
    expect(events.opts?.signal?.aborted).toBe(true);
  });

  it("failing ctx.event.subscribe logs a warning without failing registerAgyAcpProvider", async () => {
    const log = vi.fn();
    const { ctx } = fakeCtx();
    ctx.event = {
      subscribe: vi.fn(async () => {
        throw new Error("event bus unavailable");
      }),
    };

    const reg = await register(ctx, { log });

    expect(reg.status().status).toBe("ready");
    expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("event subscription failed: event bus unavailable"));
  });

  it("logs a warning on unexpected event stream error and per-event handler error without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const events = createEventStream();
      const log = vi.fn();
      const pool = new AgyProcessPool<any>();
      vi.spyOn(pool, "release").mockRejectedValueOnce(new Error("release boom"));
      const { ctx } = fakeCtx();
      ctx.event = { subscribe: events.subscribe };

      await register(ctx, { pool, log });

      events.push({ type: "session.deleted", data: { sessionID: "ses-bad" } });
      await vi.waitFor(() =>
        expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("release boom")),
      );

      events.fail(new Error("stream dropped"));
      await vi.waitFor(() =>
        expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("stream dropped")),
      );

      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("ignores stale in-flight session.get results after session.moved or session.deleted", async () => {
    // 1. Stale session.get after session.moved must not overwrite the moved cwd.
    {
      const events = createEventStream();
      const dirA = mkdtempSync(path.join(os.tmpdir(), "agy-race-a-"));
      const dirB = mkdtempSync(path.join(os.tmpdir(), "agy-race-b-"));
      let resolveGet!: (v: any) => void;
      const sessionGet = vi.fn(() => new Promise((r) => (resolveGet = r)));
      const { ctx } = fakeCtx();
      ctx.event = { subscribe: events.subscribe };
      ctx.session.get = sessionGet;
      const pool = new AgyProcessPool<any>();
      const releaseSpy = vi.spyOn(pool, "release");

      const reg = await register(ctx, { pool });
      const inflight = reg.deps.resolveCwd!("ses-race");
      await vi.waitFor(() => expect(sessionGet).toHaveBeenCalledTimes(1));

      events.push({ type: "session.moved", data: { sessionID: "ses-race", location: { directory: dirB } } });
      await vi.waitFor(() => expect(releaseSpy).toHaveBeenCalledWith("ses-race"));

      resolveGet({ location: { directory: dirA } });
      expect(await inflight).toBe(dirB);
      expect(await reg.deps.resolveCwd!("ses-race")).toBe(dirB);
    }

    // 2. Stale session.get after session.deleted must not repopulate the cache.
    {
      const events = createEventStream();
      const dirA = mkdtempSync(path.join(os.tmpdir(), "agy-race-del-"));
      let resolveGet!: (v: any) => void;
      const sessionGet = vi.fn(() => new Promise((r) => (resolveGet = r)));
      const { ctx } = fakeCtx();
      ctx.event = { subscribe: events.subscribe };
      ctx.session.get = sessionGet;
      const pool = new AgyProcessPool<any>();
      const releaseSpy = vi.spyOn(pool, "release");

      const reg = await register(ctx, { pool });
      const inflight = reg.deps.resolveCwd!("ses-del");
      await vi.waitFor(() => expect(sessionGet).toHaveBeenCalledTimes(1));

      events.push({ type: "session.deleted", data: { sessionID: "ses-del" } });
      await vi.waitFor(() => expect(releaseSpy).toHaveBeenCalledWith("ses-del"));

      resolveGet({ location: { directory: dirA } });
      expect(await inflight).toBeUndefined();

      // Cache remained empty, so a fresh lookup queries ctx.session.get again.
      sessionGet.mockResolvedValueOnce(undefined);
      expect(await reg.deps.resolveCwd!("ses-del")).toBeUndefined();
      expect(sessionGet).toHaveBeenCalledTimes(2);
    }
  });

  it("handles pool.disposeAll rejection on location.shutdown without unhandled rejections and still clears cwd cache", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const events = createEventStream();
      const log = vi.fn();
      const pool = new AgyProcessPool<any>();
      vi.spyOn(pool, "disposeAll").mockRejectedValueOnce(new Error("dispose boom"));
      const sesDir = mkdtempSync(path.join(os.tmpdir(), "agy-shut-"));
      const { ctx } = fakeCtx();
      ctx.event = { subscribe: events.subscribe };
      ctx.session.get = vi.fn(async () => ({ location: { directory: sesDir } }));

      const reg = await register(ctx, { pool, log });
      expect(await reg.deps.resolveCwd!("ses-1")).toBe(sesDir);

      events.push({ type: "location.shutdown", data: {} });
      await vi.waitFor(() =>
        expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("pool dispose failed: dispose boom")),
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);

      // sessionCwds was cleared despite pool.disposeAll rejecting.
      ctx.session.get.mockResolvedValueOnce(undefined);
      expect(await reg.deps.resolveCwd!("ses-1")).toBeUndefined();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("still deletes SessionStore records when pool.release rejects on session.deleted or session.moved", async () => {
    for (const type of ["session.deleted", "session.moved"] as const) {
      const events = createEventStream();
      const log = vi.fn();
      const pool = new AgyProcessPool<any>();
      vi.spyOn(pool, "release").mockRejectedValueOnce(new Error("release failed"));
      const store = new SessionStore(path.join(dir, `sessions-${type}.json`));
      await store.set("ses-1", {
        agySessionId: "agy-1",
        fingerprint: "fp-1",
        messageHashes: [],
        interrupted: false,
        updatedAt: Date.now(),
      });
      const { ctx } = fakeCtx();
      ctx.event = { subscribe: events.subscribe };

      await register(ctx, { pool, store, log });
      events.push({ type, data: { sessionID: "ses-1", location: { directory: dir } } });

      await vi.waitFor(() => expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("release failed")));
      expect(await store.get("ses-1")).toBeUndefined();
    }
  });

  it("does not trigger a redundant second probe/discover on deps.auth() after credential.switched or credential.updated", async () => {
    const events = createEventStream();
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };
    const probe = vi.fn(async () => ready());
    const listModels = vi.fn(async () => ({ models: [{ modelId: "m1" }], recognized: true }));

    const reg = await register(ctx, { probe, listModels });
    await reg.modelsReady;
    await reg.deps.auth();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(listModels).toHaveBeenCalledTimes(1);

    // Switch credential and notify via event bus.
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "AIza-first" };
    events.push({ type: "credential.switched", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));
    expect(probe).toHaveBeenCalledTimes(2);

    // Next deps.auth() already sees the updated lastIdentity and must NOT re-probe or re-discover.
    const auth1 = await reg.deps.auth();
    expect(auth1.method).toBe("gemini-api-key");
    await new Promise((r) => setTimeout(r, 20));
    expect(probe).toHaveBeenCalledTimes(2);
    expect(listModels).toHaveBeenCalledTimes(2);

    // Rotate key and notify via credential.updated.
    credential = { type: "key", key: "AIza-second" };
    events.push({ type: "credential.updated", data: { integrationID: AGY_ACP_PROVIDER_ID } });
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(3));
    expect(probe).toHaveBeenCalledTimes(3);

    const auth2 = await reg.deps.auth();
    expect(auth2.apiKey).toBe("AIza-second");
    await new Promise((r) => setTimeout(r, 20));
    expect(probe).toHaveBeenCalledTimes(3);
    expect(listModels).toHaveBeenCalledTimes(3);
  });

  it("allows depOverrides.resolveCwd to override the default ctx.session.get resolver", async () => {
    const customDir = mkdtempSync(path.join(os.tmpdir(), "agy-override-cwd-"));
    const resolveCwd = vi.fn(async () => customDir);
    const { ctx } = fakeCtx();
    ctx.session.get = vi.fn(async () => ({ location: { directory: "/should/not/be/used" } }));

    const reg = await register(ctx, { resolveCwd });
    expect(await reg.deps.resolveCwd!("ses-1")).toBe(customDir);
    expect(resolveCwd).toHaveBeenCalledWith("ses-1");
    expect(ctx.session.get).not.toHaveBeenCalled();
  });

  it("stamps FORK_HEADER on primary model.request for forked sessions, caches lookups, and ignores side calls or errors", async () => {
    const { ctx, rec } = fakeCtx();
    const sessions: Record<string, any> = {
      "ses-child": { location: { directory: "/work/child" }, fork: { sessionID: "ses-parent" } },
      "ses-plain": { location: { directory: "/work/plain" } },
      "ses-self": { fork: { sessionID: "ses-self" } },
    };
    const sessionGet = vi.fn(async ({ sessionID }: { sessionID: string }) => {
      if (sessionID === "ses-err") throw new Error("boom");
      return sessions[sessionID];
    });
    ctx.session.get = sessionGet;
    const reg = await register(ctx);
    const handler = rec.hook("model.request");

    // Primary forked session gets FORK_HEADER and caches both fork and cwd.
    const ev1: any = { sessionID: "ses-child", kind: "primary", baseURL: "", headers: {} };
    await handler(ev1);
    expect(ev1.headers[FORK_HEADER]).toBe("ses-parent");
    expect(await reg.deps.resolveCwd!("ses-child")).toBe("/work/child");
    expect(sessionGet).toHaveBeenCalledTimes(1);

    // Second turn uses the cached fork source without querying ctx.session.get again.
    const ev2: any = { sessionID: "ses-child", kind: "primary", baseURL: "", headers: {} };
    await handler(ev2);
    expect(ev2.headers[FORK_HEADER]).toBe("ses-parent");
    expect(sessionGet).toHaveBeenCalledTimes(1);

    // Side calls never stamp FORK_HEADER or query ctx.session.get.
    const evSide: any = { sessionID: "ses-other", kind: "compaction", baseURL: "", headers: {} };
    await handler(evSide);
    expect(evSide.headers[FORK_HEADER]).toBeUndefined();
    expect(sessionGet).toHaveBeenCalledTimes(1);

    // Non-forked session caches negative lookup.
    const evPlain1: any = { sessionID: "ses-plain", kind: "primary", baseURL: "", headers: {} };
    const evPlain2: any = { sessionID: "ses-plain", kind: "primary", baseURL: "", headers: {} };
    await handler(evPlain1);
    await handler(evPlain2);
    expect(evPlain1.headers[FORK_HEADER]).toBeUndefined();
    expect(sessionGet).toHaveBeenCalledTimes(2);

    // Self-reference and throwing session.get never stamp FORK_HEADER or throw.
    const evSelf: any = { sessionID: "ses-self", kind: "primary", baseURL: "", headers: {} };
    const evErr: any = { sessionID: "ses-err", kind: "primary", baseURL: "", headers: {} };
    await handler(evSelf);
    await handler(evErr);
    expect(evSelf.headers[FORK_HEADER]).toBeUndefined();
    expect(evErr.headers[FORK_HEADER]).toBeUndefined();
  });

  it("clears cached fork metadata on session.deleted", async () => {
    const { ctx, rec } = fakeCtx();
    const events = createEventStream();
    ctx.event = { subscribe: events.subscribe };
    const sessionGet = vi.fn(async () => ({ fork: { sessionID: "ses-parent" } }));
    ctx.session.get = sessionGet;
    await register(ctx);
    const handler = rec.hook("model.request");

    const ev1: any = { sessionID: "ses-child", kind: "primary", baseURL: "", headers: {} };
    await handler(ev1);
    expect(ev1.headers[FORK_HEADER]).toBe("ses-parent");
    expect(sessionGet).toHaveBeenCalledTimes(1);

    events.push({ type: "session.deleted", data: { sessionID: "ses-child" } });
    await vi.waitFor(async () => {
      sessionGet.mockResolvedValueOnce({});
      const probeEv: any = { sessionID: "ses-child", kind: "primary", baseURL: "", headers: {} };
      await handler(probeEv);
      expect(probeEv.headers[FORK_HEADER]).toBeUndefined();
    });
  });
});

describe("registerAgyAcpProvider: idle subagents and orphaned turns", () => {
  it("retires subagent process on experimental.idle when background is empty while keeping stored session record", async () => {
    const { ctx, rec } = fakeCtx();
    ctx.session.get = vi.fn(async ({ sessionID }: { sessionID: string }) =>
      sessionID === "ses-sub" ? { location: { directory: dir }, parentID: "ses-parent" } : undefined,
    );

    const pool = new AgyProcessPool<any>();
    const entryDispose = vi.fn(async () => {});
    await pool.acquire("ses-sub", "fp-1", async () => ({
      busy: false,
      turn: undefined,
      dispose: entryDispose,
    }));
    const store = new SessionStore(path.join(dir, "sessions-idle.json"));
    await store.set("ses-sub", {
      agySessionId: "agy-sub",
      fingerprint: "fp-1",
      messageHashes: ["h1"],
      interrupted: false,
      updatedAt: Date.now(),
    });

    await register(ctx, { pool, store });
    const entry = rec.sessionHooks.find((h) => h.name === "experimental.idle");
    expect(entry).toBeDefined();
    expect(entry?.opts).toBeUndefined();

    await entry!.handler({ sessionID: "ses-sub", background: [] });

    expect(entryDispose).toHaveBeenCalledTimes(1);
    expect(pool.get("ses-sub")).toBeUndefined();
    expect(await store.get("ses-sub")).toMatchObject({ agySessionId: "agy-sub", interrupted: false });
  });

  it("does not retire process on experimental.idle when background is non-empty or session has no parentID", async () => {
    const { ctx, rec } = fakeCtx();
    const sessionGet = vi.fn(async ({ sessionID }: { sessionID: string }) =>
      sessionID === "ses-sub"
        ? { location: { directory: dir }, parentID: "ses-parent" }
        : sessionID === "ses-err"
          ? Promise.reject(new Error("lookup failed"))
          : { location: { directory: dir } },
    );
    ctx.session.get = sessionGet;

    const pool = new AgyProcessPool<any>();
    const subDispose = vi.fn(async () => {});
    const rootDispose = vi.fn(async () => {});
    const busyDispose = vi.fn(async () => {});
    const parkedDispose = vi.fn(async () => {});
    const errDispose = vi.fn(async () => {});
    await pool.acquire("ses-sub", "fp-1", async () => ({ busy: false, turn: undefined, dispose: subDispose }));
    await pool.acquire("ses-root", "fp-1", async () => ({ busy: false, turn: undefined, dispose: rootDispose }));
    await pool.acquire("ses-busy", "fp-1", async () => ({ busy: true, turn: undefined, dispose: busyDispose }));
    await pool.acquire("ses-parked", "fp-1", async () => ({ busy: false, turn: { done: Promise.resolve() }, dispose: parkedDispose }));
    await pool.acquire("ses-err", "fp-1", async () => ({ busy: false, turn: undefined, dispose: errDispose }));

    await register(ctx, { pool });
    const handler = rec.hook("experimental.idle");

    // Non-empty background -> fast-return without querying session.get.
    await handler({ sessionID: "ses-sub", background: [{ id: "task-1" }] });
    expect(subDispose).not.toHaveBeenCalled();
    expect(pool.get("ses-sub")).toBeDefined();
    expect(sessionGet).not.toHaveBeenCalled();

    // Unknown session, busy session, or parked-turn session -> fast-return without querying session.get.
    await handler({ sessionID: "ses-missing", background: [] });
    await handler({ sessionID: "ses-busy", background: [] });
    await handler({ sessionID: "ses-parked", background: [] });
    await handler(undefined);
    expect(busyDispose).not.toHaveBeenCalled();
    expect(parkedDispose).not.toHaveBeenCalled();
    expect(sessionGet).not.toHaveBeenCalled();

    // Session without parentID -> must NOT retire.
    await handler({ sessionID: "ses-root", background: [] });
    expect(sessionGet).toHaveBeenCalledWith({ sessionID: "ses-root" });
    expect(rootDispose).not.toHaveBeenCalled();
    expect(pool.get("ses-root")).toBeDefined();

    // Failing session.get -> does not throw or retire.
    await expect(handler({ sessionID: "ses-err", background: [] })).resolves.toBeUndefined();
    expect(errDispose).not.toHaveBeenCalled();
    expect(pool.get("ses-err")).toBeDefined();
  });

  it("re-checks busy/turn under session lock on experimental.idle before retiring", async () => {
    const { ctx, rec } = fakeCtx();
    let resolveGet!: (v: any) => void;
    ctx.session.get = vi.fn(() => new Promise((r) => (resolveGet = r)));

    const pool = new AgyProcessPool<any>();
    const entryDispose = vi.fn(async () => {});
    const live = { busy: false, turn: undefined as any, dispose: entryDispose };
    await pool.acquire("ses-race", "fp-1", async () => live);

    await register(ctx, { pool });
    const handler = rec.hook("experimental.idle");

    const idlePromise = handler({ sessionID: "ses-race", background: [] });
    await vi.waitFor(() => expect(ctx.session.get).toHaveBeenCalledTimes(1));

    // Acquire the session lock as if a new doStream started while session.get was in flight.
    const release = (await lockSession(pool, "ses-race", undefined))!;
    live.busy = true;
    resolveGet({ parentID: "ses-parent" });
    await new Promise((r) => setTimeout(r, 20));
    expect(entryDispose).not.toHaveBeenCalled();

    // Turn finishes parked waiting on a tool call, then releases lock.
    live.busy = false;
    live.turn = { done: Promise.resolve() };
    release();
    await idlePromise;

    expect(entryDispose).not.toHaveBeenCalled();
    expect(pool.get("ses-race")).toBe(live);
  });

  it("skips retiring a replacement process spawned while experimental.idle awaits session.get", async () => {
    const { ctx, rec } = fakeCtx();
    let resolveGet!: (v: any) => void;
    ctx.session.get = vi.fn(() => new Promise((r) => (resolveGet = r)));

    const pool = new AgyProcessPool<any>();
    const oldDispose = vi.fn(async () => {});
    const newDispose = vi.fn(async () => {});
    const oldLive = { busy: false, turn: undefined, dispose: oldDispose };
    const newLive = { busy: false, turn: undefined, dispose: newDispose };
    await pool.acquire("ses-replace", "fp-1", async () => oldLive);

    await register(ctx, { pool });
    const handler = rec.hook("experimental.idle");

    const idlePromise = handler({ sessionID: "ses-replace", background: [] });
    await vi.waitFor(() => expect(ctx.session.get).toHaveBeenCalledTimes(1));

    // Replace the session's process while ctx.session.get is in flight.
    await pool.release("ses-replace");
    await pool.acquire("ses-replace", "fp-2", async () => newLive);

    resolveGet({ parentID: "ses-parent" });
    await idlePromise;

    expect(newDispose).not.toHaveBeenCalled();
    expect(pool.get("ses-replace")).toBe(newLive);
  });

  it("cancels orphaned parked turn on session.execution.failed and session.execution.interrupted when session is not actively driven", async () => {
    for (const eventType of [
      "session.execution.failed",
      "session.execution.interrupted",
      "session.execution.succeeded",
    ] as const) {
      const events = createEventStream();
      const { ctx } = fakeCtx();
      ctx.event = { subscribe: events.subscribe };

      const pool = new AgyProcessPool<any>();
      const store = new SessionStore(path.join(dir, `sessions-${eventType}.json`));
      const record = {
        agySessionId: "agy-1",
        fingerprint: "fp-1",
        messageHashes: ["h1"],
        interrupted: false,
        pendingTurn: true,
        deliveredCount: 1,
        updatedAt: Date.now(),
      };
      await store.set("ses-1", record);

      let resolveDone!: () => void;
      const done = new Promise<void>((r) => (resolveDone = r));
      const detachAbort = vi.fn();
      const cancelTurn = vi.fn(() => resolveDone());
      const entryDispose = vi.fn(async () => {});
      const live: any = {
        busy: false,
        turn: { done, detachAbort },
        record,
        cancelTurn,
        dispose: entryDispose,
      };
      await pool.acquire("ses-1", "fp-1", async () => live);

      const reg = await register(ctx, { pool, store });
      events.push({ type: eventType, data: { sessionID: "ses-1" } });

      await vi.waitFor(() => expect(cancelTurn).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(live.turn).toBeUndefined());
      expect(detachAbort).toHaveBeenCalledTimes(1);
      // Warm process stays pooled when cancel settles cleanly.
      expect(pool.get("ses-1")).toBe(live);
      expect(entryDispose).not.toHaveBeenCalled();

      const saved = await store.get("ses-1");
      expect(saved).toMatchObject({ agySessionId: "agy-1", interrupted: true });
      expect(saved?.pendingTurn).toBeUndefined();
      expect(saved?.deliveredCount).toBeUndefined();
      expect(live.record).toMatchObject({ agySessionId: "agy-1", interrupted: true });
      await reg.dispose();
    }
  });

  it("releases pool and marks store interrupted when orphaned parked turn cancel times out", async () => {
    const events = createEventStream();
    const log = vi.fn();
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };

    const pool = new AgyProcessPool<any>();
    const store = new SessionStore(path.join(dir, "sessions-orphan-timeout.json"));
    const record = {
      agySessionId: "agy-stuck",
      fingerprint: "fp-1",
      messageHashes: ["h1"],
      interrupted: false,
      pendingTurn: true,
      deliveredCount: 1,
      updatedAt: Date.now(),
    };
    await store.set("ses-stuck", record);

    const cancelTurn = vi.fn();
    const entryDispose = vi.fn(async () => {});
    const live: any = {
      busy: false,
      turn: { done: new Promise<void>(() => {}) },
      record,
      cancelTurn,
      dispose: entryDispose,
    };
    await pool.acquire("ses-stuck", "fp-1", async () => live);

    await register(ctx, { pool, store, log, cancelSettleTimeoutMs: 30 });
    events.push({ type: "session.execution.failed", data: { sessionID: "ses-stuck" } });

    await vi.waitFor(() => expect(entryDispose).toHaveBeenCalledTimes(1));
    expect(cancelTurn).toHaveBeenCalledTimes(1);
    expect(pool.get("ses-stuck")).toBeUndefined();
    expect(log).toHaveBeenCalledWith("warn", expect.stringMatching(/did not settle in time/i));
    const saved = await store.get("ses-stuck");
    expect(saved).toMatchObject({ agySessionId: "agy-stuck", interrupted: true });
    expect(saved?.pendingTurn).toBeUndefined();
  });

  it("ignores session.execution.* while a turn is actively streaming (busy)", async () => {
    const events = createEventStream();
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };

    const pool = new AgyProcessPool<any>();
    const cancelTurn = vi.fn();
    const entryDispose = vi.fn(async () => {});
    const activeTurn = { done: new Promise<void>(() => {}) };
    const live: any = {
      busy: true,
      turn: activeTurn,
      cancelTurn,
      dispose: entryDispose,
    };
    await pool.acquire("ses-busy", "fp-1", async () => live);

    await register(ctx, { pool });
    events.push({ type: "session.execution.failed", data: { sessionID: "ses-busy" } });
    events.push({ type: "session.execution.interrupted", data: { sessionID: "ses-busy" } });
    events.push({ type: "session.execution.succeeded", data: { sessionID: "ses-busy" } });
    // Flush event queue by waiting for a subsequent session.deleted on another session.
    const releaseSpy = vi.spyOn(pool, "release");
    events.push({ type: "session.deleted", data: { sessionID: "ses-other" } });
    await vi.waitFor(() => expect(releaseSpy).toHaveBeenCalledWith("ses-other"));

    expect(cancelTurn).not.toHaveBeenCalled();
    expect(entryDispose).not.toHaveBeenCalled();
    expect(live.turn).toBe(activeTurn);
    expect(pool.get("ses-busy")).toBe(live);
  });

  it("cancels a real parked agy turn end-to-end on session.execution.interrupted", async () => {
    const agy = launcher([
      INIT,
      { expect: "authenticate", reply: {} },
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a.txt" }, toolCallId: "t1" },
        reply: { stopReason: "cancelled" },
      },
    ]);
    const events = createEventStream();
    const { ctx, rec } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };
    const pool = new AgyProcessPool<any>();
    const store = new SessionStore(path.join(dir, "sessions-e2e-orphan.json"));
    await register(ctx, { probe: async () => ready(agy.path), env: agy.env, pool, store });

    const model = await languageModel(rec);
    const parts = await collect(
      (
        await model.doStream({
          prompt: [{ role: "user", content: [{ type: "text", text: "read a.txt" }] }],
          headers: { "x-opencode-session-id": "ses-e2e" },
          tools: [
            {
              type: "function",
              name: "read",
              description: "Read a file",
              inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
            },
          ],
        } as unknown as LanguageModelV3CallOptions)
      ).stream,
    );
    expect(parts.find((p) => p.type === "finish")).toMatchObject({ finishReason: { unified: "tool-calls" } });
    const live = pool.get("ses-e2e");
    expect(live).toBeDefined();
    expect(live.busy).toBe(false);
    expect(live.turn).toBeDefined();

    events.push({ type: "session.execution.interrupted", data: { sessionID: "ses-e2e" } });

    await vi.waitFor(() => expect(live.turn).toBeUndefined());
    expect(pool.get("ses-e2e")).toBe(live);
    expect(agy.entries().some((e) => e.kind === "recv" && e.message.method === "session/cancel")).toBe(true);
    const saved = await store.get("ses-e2e");
    expect(saved).toMatchObject({ interrupted: true });
    expect(saved?.pendingTurn).toBeUndefined();
  });

  it("tolerates hosts that reject experimental.idle hook registration", async () => {
    const log = vi.fn();
    const { ctx } = fakeCtx();
    const origHook = ctx.session.hook;
    ctx.session.hook = vi.fn(async (name: string, handler: any, opts?: any) => {
      if (name === "experimental.idle") throw new Error("unknown hook");
      return origHook(name, handler, opts);
    });
    const reg = await register(ctx, { log });
    expect(reg.status().status).toBe("ready");
    expect(log).toHaveBeenCalledWith("warn", expect.stringContaining("experimental.idle hook unavailable: unknown hook"));
  });
});

describe("registerAgyAcpProvider: ctx.storage persistence & catalog cache", () => {
  function memoryStorage(initial: Record<string, string> = {}) {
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

  it("uses ctx.storage for sessions and hydrates cached catalog without waiting on agy models during setup", async () => {
    const cached = [
      { modelId: "m-cached", name: "Cached Model", contextLimit: 500_000 },
      { modelId: "m-old", name: "Old Model", hidden: true },
    ];
    const { storage, map } = memoryStorage({ "catalog/none": JSON.stringify(cached) });
    const { ctx, rec } = fakeCtx({ storage });
    const log = vi.fn();

    let finishModels!: (v: { models: Array<{ modelId: string; name?: string }>; recognized: boolean }) => void;
    const listModels = vi.fn(
      () => new Promise<{ models: Array<{ modelId: string; name?: string }>; recognized: boolean }>((r) => (finishModels = r)),
    );

    const started = Date.now();
    const reg = await registerAgyAcpProvider(ctx, {
      probe: async () => ready(),
      installer: async () => {},
      pool: new AgyProcessPool(),
      log,
      listModels,
      modelsStartupWaitMs: 5000,
    });
    regs.push(reg);

    // Setup returns immediately from cache without waiting for listModels.
    expect(Date.now() - started).toBeLessThan(1500);
    expect(log).not.toHaveBeenCalledWith("warn", expect.stringContaining("agy models still running"));
    expect(reg.deps.store).toBeInstanceOf(StorageSessionStore);

    // Session store writes and reads via ctx.storage under sessions/<id>.
    const recItem = {
      agySessionId: "agy-s1",
      fingerprint: "fp",
      messageHashes: ["h1"],
      interrupted: false,
      updatedAt: Date.now(),
    };
    await reg.deps.store.set("ses-storage", recItem);
    expect(map.has("sessions/ses-storage")).toBe(true);
    await expect(reg.deps.store.get("ses-storage")).resolves.toEqual(recItem);

    // Cached catalog is already available before listModels resolves.
    await rec.apply();
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-cached`)?.limit.context).toBe(500_000);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-cached`)?.status).toBe("active");
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-old`)?.status).toBe("deprecated");
    expect(rec.reload).not.toHaveBeenCalled();

    // Background discover() completes and updates cache & catalog.
    finishModels({
      models: [
        { modelId: "m-cached", name: "Cached Model" },
        { modelId: "m-new", name: "New Model" },
      ],
      recognized: true,
    });
    await reg.modelsReady;
    expect(rec.reload).toHaveBeenCalledTimes(1);
    const persisted = JSON.parse(map.get("catalog/none") ?? "[]");
    expect(persisted).toEqual([
      { modelId: "m-cached", name: "Cached Model", contextLimit: 500_000 },
      { modelId: "m-new", name: "New Model" },
      { modelId: "m-old", name: "Old Model", hidden: true },
    ]);

    // Learned contextLimit is also persisted to ctx.storage.
    reg.deps.onContextLimit!("m-new", 750_000);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));
    const afterLimit = JSON.parse(map.get("catalog/none") ?? "[]");
    expect(afterLimit.find((m: any) => m.modelId === "m-new")?.contextLimit).toBe(750_000);
  });

  it("falls back to file SessionStore and bounded startup wait when ctx.storage is absent or cache is empty", async () => {
    // Case 1: ctx.storage absent -> file SessionStore and bounded wait.
    const { ctx: noStorageCtx } = fakeCtx();
    const log1 = vi.fn();
    let finish1!: (v: { models: any[]; recognized: boolean }) => void;
    const reg1 = await registerAgyAcpProvider(noStorageCtx, {
      probe: async () => ready(),
      installer: async () => {},
      pool: new AgyProcessPool(),
      log: log1,
      listModels: () => new Promise((r) => (finish1 = r)),
      modelsStartupWaitMs: 25,
    });
    regs.push(reg1);
    expect(reg1.deps.store).toBeInstanceOf(SessionStore);
    expect(log1).toHaveBeenCalledWith("warn", expect.stringContaining("agy models still running"));
    finish1({ models: [], recognized: true });
    await reg1.modelsReady;

    // Case 2: ctx.storage present but cache empty -> StorageSessionStore and bounded wait.
    const { storage } = memoryStorage();
    const { ctx: emptyCacheCtx } = fakeCtx({ storage });
    const log2 = vi.fn();
    let finish2!: (v: { models: any[]; recognized: boolean }) => void;
    const reg2 = await registerAgyAcpProvider(emptyCacheCtx, {
      probe: async () => ready(),
      installer: async () => {},
      pool: new AgyProcessPool(),
      log: log2,
      listModels: () => new Promise((r) => (finish2 = r)),
      modelsStartupWaitMs: 25,
    });
    regs.push(reg2);
    expect(reg2.deps.store).toBeInstanceOf(StorageSessionStore);
    expect(log2).toHaveBeenCalledWith("warn", expect.stringContaining("agy models still running"));
    finish2({ models: [], recognized: true });
    await reg2.modelsReady;
  });

  it("resets deprecated models when switching auth identity so Account A models do not bleed into Account B", async () => {
    const { storage, map } = memoryStorage();
    const { ctx, rec } = fakeCtx({ storage });
    const listModels = vi
      .fn()
      .mockResolvedValueOnce({
        models: [
          { modelId: "m-a1", name: "Account A One" },
          { modelId: "m-a2", name: "Account A Two" },
        ],
        recognized: true,
      })
      .mockResolvedValueOnce({
        models: [{ modelId: "m-b1", name: "Account B One" }],
        recognized: true,
      })
      .mockResolvedValueOnce({
        models: [{ modelId: "m-a1", name: "Account A One" }],
        recognized: true,
      })
      .mockResolvedValueOnce({
        models: [{ modelId: "m-b1", name: "Account B One" }],
        recognized: true,
      });

    const reg = await registerAgyAcpProvider(ctx, {
      probe: async () => ready(),
      installer: async () => {},
      pool: new AgyProcessPool(),
      log: vi.fn(),
      listModels,
      modelsStartupWaitMs: 5000,
    });
    regs.push(reg);
    await reg.modelsReady;

    // Learn a context limit for Account A's m-a1.
    reg.deps.onContextLimit!("m-a1", 500_000);
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(2));

    // Switch to Account B.
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "secret-key-b" };
    const authB = await reg.deps.auth();
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(3));

    rec.models.clear();
    await rec.apply();
    expect([...rec.models.keys()]).toEqual([`${AGY_ACP_PROVIDER_ID}/m-b1`]);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-b1`)?.status).toBe("active");
    expect(JSON.parse(map.get(`catalog/${authB.identity}`) ?? "[]")).toEqual([
      { modelId: "m-b1", name: "Account B One" },
    ]);

    // Switch back to Account A: m-a1 retains learned limit, m-a2 becomes deprecated, m-b1 does NOT bleed in.
    active = undefined;
    credential = undefined;
    await reg.deps.auth();
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(4));

    rec.models.clear();
    await rec.apply();
    expect([...rec.models.keys()].sort()).toEqual([
      `${AGY_ACP_PROVIDER_ID}/m-a1`,
      `${AGY_ACP_PROVIDER_ID}/m-a2`,
    ]);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-a1`)?.status).toBe("active");
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-a1`)?.limit.context).toBe(500_000);
    expect(rec.models.get(`${AGY_ACP_PROVIDER_ID}/m-a2`)?.status).toBe("deprecated");

    // Switch back to Account B where listModels matches Account B's cache verbatim:
    // catalog STILL reloads so OpenCode replaces Account A's displayed models with Account B's!
    active = { type: "credential", id: "c1", label: "k", method: "key" };
    credential = { type: "key", key: "secret-key-b" };
    await reg.deps.auth();
    await vi.waitFor(() => expect(rec.reload).toHaveBeenCalledTimes(5));
    rec.models.clear();
    await rec.apply();
    expect([...rec.models.keys()]).toEqual([`${AGY_ACP_PROVIDER_ID}/m-b1`]);
  });

  it("degrades gracefully when ctx.storage throws during setup and turns", async () => {
    const brokenStorage: OpenCodeV2StorageDomain = {
      get: async () => {
        throw new Error("storage down");
      },
      set: async () => {
        throw new Error("storage down");
      },
      remove: async () => {
        throw new Error("storage down");
      },
    };
    const { ctx, rec } = fakeCtx({ storage: brokenStorage });
    const reg = await registerAgyAcpProvider(ctx, {
      probe: async () => ready(),
      installer: async () => {},
      pool: new AgyProcessPool(),
      log: vi.fn(),
      listModels: async () => ({ models: [{ modelId: "m-live", name: "Live" }], recognized: true }),
      modelsStartupWaitMs: 5000,
    });
    regs.push(reg);
    await reg.modelsReady;

    await rec.apply();
    expect([...rec.models.keys()]).toEqual([`${AGY_ACP_PROVIDER_ID}/m-live`]);
    await expect(reg.deps.store.get("ses-1")).resolves.toBeUndefined();
    await expect(
      reg.deps.store.set("ses-1", {
        agySessionId: "a1",
        fingerprint: "fp",
        messageHashes: [],
        interrupted: false,
        updatedAt: Date.now(),
      }),
    ).resolves.toBeUndefined();
    await expect(reg.deps.store.delete("ses-1")).resolves.toBeUndefined();
  });
});

describe("registerAgyAcpProvider: poolRegistry reload handover", () => {
  async function registerShared(ctx: any, overrides: Record<string, unknown> = {}) {
    const reg = await registerAgyAcpProvider(ctx, {
      probe: async () => ready(),
      installer: async () => {},
      store: new SessionStore(path.join(dir, "sessions.json")),
      log: vi.fn(),
      listModels: async () => ({ models: [], recognized: true }),
      modelsStartupWaitMs: 0,
      ...overrides,
    } as any);
    regs.push(reg);
    await reg.ready;
    return reg;
  }

  it("adopts warm processes across dispose and re-register when sharing a poolRegistry", async () => {
    const poolRegistry = new AgyProcessPoolRegistry<any>(5_000);
    const { ctx: ctx1 } = fakeCtx();
    const reg1 = await registerShared(ctx1, { poolRegistry });

    const warm = { disposed: 0, dispose: async () => void warm.disposed++ };
    await reg1.deps.pool.acquire("ses-warm", "fp", async () => warm as any);

    await reg1.dispose();
    expect(warm.disposed).toBe(0);

    const { ctx: ctx2 } = fakeCtx();
    const reg2 = await registerShared(ctx2, { poolRegistry });
    expect(reg2.deps.pool).toBe(reg1.deps.pool);
    expect(reg2.deps.pool.get("ses-warm")).toBe(warm);

    await reg2.dispose();
    await poolRegistry.attach().detach(true);
  });

  it("disposes poolRegistry immediately on location.shutdown", async () => {
    const events = createEventStream();
    const poolRegistry = new AgyProcessPoolRegistry<any>(60_000);
    const { ctx } = fakeCtx();
    ctx.event = { subscribe: events.subscribe };

    const reg = await registerShared(ctx, { poolRegistry });
    const warm = { disposed: 0, dispose: async () => void warm.disposed++ };
    await reg.deps.pool.acquire("ses-live", "fp", async () => warm as any);

    events.push({ type: "location.shutdown", data: {} });
    await vi.waitFor(() => expect(warm.disposed).toBe(1));
    expect(reg.deps.pool.get("ses-live")).toBeUndefined();
  });

  it("location.shutdown with shared poolRegistry does not kill another active location's sessions", async () => {
    const events1 = createEventStream();
    const events2 = createEventStream();
    const poolRegistry = new AgyProcessPoolRegistry<any>(60_000);
    const { ctx: ctx1 } = fakeCtx();
    const { ctx: ctx2 } = fakeCtx();
    ctx1.location = { directory: path.join(dir, "loc-1") };
    ctx2.location = { directory: path.join(dir, "loc-2") };
    ctx1.event = { subscribe: events1.subscribe };
    ctx2.event = { subscribe: events2.subscribe };

    const reg1 = await registerShared(ctx1, { poolRegistry });
    await registerShared(ctx2, { poolRegistry });
    const warm = { disposed: 0, dispose: async () => void warm.disposed++ };
    await reg1.deps.pool.acquire("ses-shared", "fp", async () => warm as any);

    events1.push({ type: "location.shutdown", location: { directory: ctx1.location.directory }, data: {} });
    await vi.waitFor(() => expect(events1.opts?.signal?.aborted).toBe(true));
    expect(warm.disposed).toBe(0);

    events2.push({ type: "location.shutdown", location: { directory: ctx2.location.directory }, data: {} });
    await vi.waitFor(() => expect(warm.disposed).toBe(1));
  });

  it("remote workspace skips attaching to poolRegistry so local shutdown still disposes immediately", async () => {
    const events = createEventStream();
    const poolRegistry = new AgyProcessPoolRegistry<any>(60_000);
    const { ctx: localCtx } = fakeCtx();
    localCtx.event = { subscribe: events.subscribe };
    const { ctx: remoteCtx } = fakeCtx({ workspaceID: "wrk_remote" });

    const localReg = await registerShared(localCtx, { poolRegistry });
    const remoteReg = await registerShared(remoteCtx, { poolRegistry });
    expect(remoteReg.deps.pool).not.toBe(localReg.deps.pool);

    const warm = { disposed: 0, dispose: async () => void warm.disposed++ };
    await localReg.deps.pool.acquire("ses-local", "fp", async () => warm as any);

    events.push({ type: "location.shutdown", data: {} });
    await vi.waitFor(() => expect(warm.disposed).toBe(1));
  });

  it("explicit pool override takes precedence over poolRegistry and disposes immediately on handle.dispose", async () => {
    const pool = new AgyProcessPool<any>();
    const poolRegistry = new AgyProcessPoolRegistry<any>(60_000);
    const attachSpy = vi.spyOn(poolRegistry, "attach");
    const { ctx } = fakeCtx();

    const reg = await registerShared(ctx, { pool, poolRegistry });
    expect(reg.deps.pool).toBe(pool);
    expect(attachSpy).not.toHaveBeenCalled();

    const warm = { disposed: 0, dispose: async () => void warm.disposed++ };
    await reg.deps.pool.acquire("ses-explicit", "fp", async () => warm as any);
    await reg.dispose();
    expect(warm.disposed).toBe(1);
  });

  it("isolated pool without poolRegistry disposes immediately on handle.dispose", async () => {
    const { ctx } = fakeCtx();
    const reg = await registerShared(ctx);
    const warm = { disposed: 0, dispose: async () => void warm.disposed++ };
    await reg.deps.pool.acquire("ses-isolated", "fp", async () => warm as any);

    await reg.dispose();
    expect(warm.disposed).toBe(1);
  });

  it("detaches poolRegistry when pre-registerCatalog setup throws so owners drops to zero and disposes", async () => {
    const storage: OpenCodeV2StorageDomain = {
      get: async () => undefined,
      set: async () => {},
      remove: async () => {},
    };

    // Case 1: resolveAuth fails before registerCatalog().
    const poolRegistry1 = new AgyProcessPoolRegistry<any>(20);
    const warm1 = { disposed: 0, dispose: async () => void warm1.disposed++ };
    await poolRegistry1.pool.acquire("ses-pre-auth", "fp", async () => warm1 as any);
    const { ctx: ctx1 } = fakeCtx({ storage });
    Object.defineProperty(ctx1.integration, "connection", {
      get() {
        throw new Error("integration boom");
      },
    });
    await expect(registerShared(ctx1, { poolRegistry: poolRegistry1 })).rejects.toThrow("integration boom");
    await vi.waitFor(() => expect(warm1.disposed).toBe(1));

    // Case 2: catalogCache.load fails before registerCatalog().
    const poolRegistry2 = new AgyProcessPoolRegistry<any>(20);
    const warm2 = { disposed: 0, dispose: async () => void warm2.disposed++ };
    await poolRegistry2.pool.acquire("ses-pre-cache", "fp", async () => warm2 as any);
    const { ctx: ctx2 } = fakeCtx({ storage });
    vi.spyOn(CatalogCache.prototype, "load").mockRejectedValueOnce(new Error("storage boom"));
    await expect(registerShared(ctx2, { poolRegistry: poolRegistry2 })).rejects.toThrow("storage boom");
    await vi.waitFor(() => expect(warm2.disposed).toBe(1));
  });
});
