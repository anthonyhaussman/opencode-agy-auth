import path from "node:path";
import type { OpenCodeV2PluginContext, OpenCodeV2Registration, PluginClient } from "./types";
import { createAgyPluginInstaller } from "./agy-plugin";
import { listAgyModels, probeAgy, type AgyProbe } from "./binary";
import {
  AGY_ACP_PROVIDER_ID,
  AGY_TOOL_TIMEOUT_ENV,
  CANCEL_SETTLE_TIMEOUT_MS,
  FORK_HEADER,
  KIND_HEADER,
  MODELS_STARTUP_WAIT_MS,
  SESSION_HEADER,
} from "./constants";
import { createAgyDebugLog } from "./debug";
import { flagContextToolErrors, stripDuplicateSystemInstructions } from "./context-hook";
import { resolveSoftTimeoutMs } from "./tool-timeout";
import { AgyAcpError, type AgyErrorCode } from "./errors";
import { AgyAcpLanguageModel, type AgyAcpDeps, type LiveSession } from "./language-model";
import {
  AgyProcessPool,
  AgyProcessPoolRegistry,
  applyAgyAuthEnv,
  type AcpModelInfo,
  type AgyAuthMethod,
} from "./process";
import {
  publishStatus,
  registerIntegration,
  resolveAuth,
  statusFromProbe,
  type AgyAcpStatus,
} from "./register-auth";
import {
  isRegistration,
  ModelRegistry,
  placeholderPackage,
  registerCatalog,
  sameModels,
  type PersistedModel,
  type PriceSource,
} from "./register-catalog";
import { lockSession, waitBounded } from "./session-lock";
import { SessionStore, type SessionRecord } from "./session-sync";
import { CatalogCache, StorageSessionStore } from "./storage";

export type { AgyAcpStatus } from "./register-auth";

export type AgyAcpRegisterOverrides = Partial<AgyAcpDeps> & {
  probe?: typeof probeAgy;
  installer?: () => Promise<void>;
  /** Model discovery via `agy models` (tests). */
  listModels?: typeof listAgyModels;
  /** Upper bound for how long setup waits for the first model discovery (tests). */
  modelsStartupWaitMs?: number;
  /** Extra options for the default agy plugin installer (tests). */
  installerOptions?: Omit<Parameters<typeof createAgyPluginInstaller>[0], "agyPath" | "notify">;
  /** Toast channel; defaults to `ctx.client` when the host provides one. */
  client?: PluginClient;
  /** Shared process pool registry for reload handover; ignored when `pool` is passed directly. */
  poolRegistry?: AgyProcessPoolRegistry<LiveSession>;
};

export interface AgyAcpRegistration {
  dispose(): Promise<void>;
  /** Settles once the registration-time binary probe has finished. */
  ready: Promise<void>;
  /** Settles after the first `agy models` discovery attempt. */
  modelsReady: Promise<void>;
  status(): AgyAcpStatus;
  deps: AgyAcpDeps;
}

const PLUGIN_NOTICE_TITLE = "agy plugin installed";
/**
 * The event stream is host-wide, so every location's instance sees every
 * `location.shutdown`. An event or context without a directory counts as own.
 */
function isOwnLocation(
  event: { directory?: string; workspaceID?: string } | undefined,
  own: { directory?: string; workspaceID?: string } | undefined,
): boolean {
  if (!event?.directory || !own?.directory) return true;
  return path.resolve(event.directory) === path.resolve(own.directory) && event.workspaceID === own.workspaceID;
}

const EVENT_TYPES = [
  "session.deleted",
  "session.moved",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "credential.switched",
  "credential.updated",
  "location.shutdown",
];

function defaultLog(level: "info" | "warn" | "error", msg: string): void {
  console[level](`[Agy ACP] ${msg}`);
}

function showToast(client: PluginClient | undefined, message: string): void {
  const toast = client?.tui?.showToast;
  if (!toast) return;
  try {
    void Promise.resolve(
      toast.call(client.tui, { body: { title: PLUGIN_NOTICE_TITLE, message, variant: "info", duration: 15000 } }),
    ).catch(() => undefined);
  } catch {
    // Toast delivery is best-effort; the log line already ran.
  }
}

function belongsToProvider(ev: any): boolean {
  const providerID = ev?.providerID ?? ev?.model?.providerID;
  return providerID === undefined || providerID === AGY_ACP_PROVIDER_ID;
}

function probeError(probe: AgyProbe | undefined, status: AgyAcpStatus): AgyAcpError {
  const code: AgyErrorCode = probe?.status === "missing" ? "missing" : probe?.status === "too_old" ? "too_old" : "other";
  return new AgyAcpError(code, "message" in status ? status.message : "agy CLI is not ready");
}

function priceSourceFor(method: AgyAuthMethod): PriceSource {
  if (method === "gemini-api-key") return "google";
  if (method === "agent-platform") return "google-vertex";
  return undefined;
}

/**
 * Registers the google-agy-acp provider with OpenCode v2: catalog entries,
 * auth integration, the AI SDK hook that supplies AgyAcpLanguageModel, and the
 * session hooks. The binary probe runs here and on credential switch only; the
 * agy plugin install runs lazily on the first turn.
 */
export async function registerAgyAcpProvider(
  ctx: OpenCodeV2PluginContext,
  overrides: AgyAcpRegisterOverrides = {},
): Promise<AgyAcpRegistration> {
  const {
    probe: probeFn = probeAgy,
    installer: installerOverride,
    listModels = listAgyModels,
    modelsStartupWaitMs = MODELS_STARTUP_WAIT_MS,
    installerOptions,
    client = (ctx as { client?: PluginClient }).client,
    pool: poolOverride,
    poolRegistry,
    ...depOverrides
  } = overrides;
  const log = depOverrides.log ?? defaultLog;
  const env = depOverrides.env ?? process.env;

  let status: AgyAcpStatus = { status: "checking" };
  let probe: AgyProbe | undefined;
  let lastIdentity: string | undefined;
  let installing: Promise<void> | undefined;
  // After dispose, late results (probe, discovery, or session/new) never touch status or the catalog.
  let disposed = false;
  const disposeAc = new AbortController();
  const installers = new Map<string, () => Promise<void>>();
  const sessionCwds = new Map<string, string>();
  const sessionForks = new Map<string, string | null>();
  let cwdEpoch = 0;

  const resolveForkSource = async (sessionID: string): Promise<string | undefined> => {
    const cached = sessionForks.get(sessionID);
    if (cached !== undefined) return cached ?? undefined;
    if (typeof ctx.session?.get !== "function") return undefined;
    const epoch = cwdEpoch;
    try {
      const info = await ctx.session.get({ sessionID });
      if (disposed || epoch !== cwdEpoch) return sessionForks.get(sessionID) ?? undefined;
      const dir = info?.location?.directory;
      if (typeof dir === "string" && dir.length > 0 && !sessionCwds.has(sessionID)) {
        sessionCwds.set(sessionID, dir);
      }
      const parentID = info?.fork?.sessionID;
      if (typeof parentID === "string" && parentID.length > 0 && parentID !== sessionID) {
        sessionForks.set(sessionID, parentID);
        return parentID;
      }
      if (info !== undefined) sessionForks.set(sessionID, null);
    } catch {
      // Fork lookup is best-effort; fall back to normal session creation.
    }
    return undefined;
  };

  const setStatus = (next: AgyAcpStatus) => {
    if (disposed) return;
    const previous = status;
    status = next;
    if (previous.status === "needs_auth" || next.status === "needs_auth") void publishStatus(ctx, next);
    if ("message" in next && previous.status !== next.status) log("warn", `agy-acp: ${next.message}`);
  };

  const runProbe = async () => {
    let next: AgyProbe;
    try {
      next = await probeFn(env);
    } catch (error) {
      next = { status: "failed", path: "agy", error: error instanceof Error ? error.message : String(error) };
    }
    if (disposed) return;
    probe = next;
    setStatus(statusFromProbe(next));
  };

  const notify = (message: string) => {
    log("info", message);
    showToast(client, message);
  };

  const installerFor = (agyPath: string) => {
    if (installerOverride) return installerOverride;
    let installer = installers.get(agyPath);
    if (!installer) {
      installer = createAgyPluginInstaller({ ...installerOptions, agyPath, notify });
      installers.set(agyPath, installer);
    }
    return installer;
  };

  let probing: Promise<void> = Promise.resolve();
  // Hosts expose reload either on `catalog` or on `provider` and `model`
  // (OpenCode 2.3.x); undefined means the host cannot reload at all.
  const reloadCatalog = catalogReloader(ctx);
  const catalogCache = ctx.storage ? new CatalogCache(ctx.storage) : undefined;
  let registryIdentity: string | undefined;
  let currentPriceSource: PriceSource;
  let appliedPriceSource: PriceSource;
  let catalogRegistered = false;
  const registry = new ModelRegistry(
    () => reloadCatalog?.(),
    log,
    catalogCache
      ? (models) => {
          if (registryIdentity !== undefined) return catalogCache.save(registryIdentity, models);
        }
      : undefined,
  );

  // Every model list (discovery or session/new) takes a generation; a list from
  // an older generation never overwrites a newer one.
  let generation = 0;
  // Last list that worked, per account, kept in memory. A transient
  // `agy models` failure restores it instead of emptying the picker.
  const lastGood = new Map<string, AcpModelInfo[]>();
  const setModels = async (
    gen: number,
    models: AcpModelInfo[],
    opts: { identity?: string; rememberGood?: boolean } = {},
  ): Promise<void> => {
    if (disposed || gen !== generation) return;
    const { identity, rememberGood = false } = opts;
    if (rememberGood && identity !== undefined) lastGood.set(identity, models);
    let prevDisplayed: PersistedModel[] | undefined;
    if (identity !== undefined && registryIdentity !== undefined && identity !== registryIdentity) {
      const cached = catalogCache ? ((await catalogCache.load(identity)) ?? []) : [];
      if (disposed || gen !== generation) return;
      prevDisplayed = registry.list();
      registry.hydrate(cached);
      registryIdentity = identity;
    } else if (identity !== undefined && registryIdentity === undefined) {
      registryIdentity = identity;
    }
    const targetPriceSource = currentPriceSource;
    const reloaded = await registry.set(models);
    if (disposed || gen !== generation) return;
    if (reloaded) {
      appliedPriceSource = targetPriceSource;
      if (currentPriceSource !== appliedPriceSource && catalogRegistered) {
        appliedPriceSource = currentPriceSource;
        await registry.reloadNow();
      }
      return;
    }
    const displayChanged = prevDisplayed !== undefined && !sameModels(prevDisplayed, registry.list());
    const priceChanged = currentPriceSource !== appliedPriceSource;
    if (displayChanged || (priceChanged && catalogRegistered)) {
      appliedPriceSource = currentPriceSource;
      await registry.reloadNow();
    }
  };

  // The catalog lists what agy reports (hydrated from ctx.storage when present).
  const discover = async (): Promise<void> => {
    const gen = ++generation;
    await probing;
    if (disposed) return;
    if (probe?.status !== "ready") {
      await setModels(gen, []);
      return;
    }
    const auth = await resolveAuth(ctx);
    if (disposed) return;
    lastIdentity = auth.identity;
    currentPriceSource = priceSourceFor(auth.method);
    const fallback = async (): Promise<AcpModelInfo[]> => {
      const mem = lastGood.get(auth.identity);
      if (mem !== undefined) return mem;
      const persisted = await catalogCache?.load(auth.identity);
      return persisted ? persisted.filter((m) => !m.hidden) : [];
    };
    try {
      const authEnv = applyAgyAuthEnv(env, { authMethod: auth.method, ...(auth.apiKey === undefined ? {} : { apiKey: auth.apiKey }) });
      const result = await listModels(probe.path, authEnv);
      if (disposed) return;
      if (!result.recognized) {
        log("warn", "agy-acp: unrecognized agy models output");
        await setModels(gen, await fallback(), { identity: auth.identity });
        return;
      }
      await setModels(gen, result.models, { identity: auth.identity, rememberGood: true });
    } catch (error) {
      if (disposed) return;
      log("warn", `agy-acp: agy models failed: ${error instanceof Error ? error.message : String(error)}`);
      await setModels(gen, await fallback(), { identity: auth.identity });
    }
  };

  const poolAttachment = poolOverride || ctx.location?.workspaceID ? undefined : poolRegistry?.attach();

  const deps: AgyAcpDeps = {
    pool: poolOverride ?? poolAttachment?.pool ?? new AgyProcessPool<LiveSession>(),
    store: depOverrides.store ?? (ctx.storage ? new StorageSessionStore(ctx.storage) : new SessionStore()),
    agyPath: "agy",
    cwd: depOverrides.cwd ?? ctx.location?.directory ?? ctx.location?.root ?? process.cwd(),
    resolveCwd: async (sessionID: string) => {
      const cached = sessionCwds.get(sessionID);
      if (cached !== undefined) return cached;
      if (typeof ctx.session?.get !== "function") return undefined;
      const epoch = cwdEpoch;
      try {
        const info = await ctx.session.get({ sessionID });
        if (disposed || epoch !== cwdEpoch) return sessionCwds.get(sessionID);
        const dir = info?.location?.directory;
        if (typeof dir === "string" && dir.length > 0) {
          sessionCwds.set(sessionID, dir);
          return dir;
        }
      } catch {
        // Fall back to workspace cwd when session lookup fails.
      }
      return undefined;
    },
    env,
    log,
    auth: async () => {
      const auth = await resolveAuth(ctx);
      const nextPriceSource = priceSourceFor(auth.method);
      const priceChanged = nextPriceSource !== currentPriceSource;
      currentPriceSource = nextPriceSource;
      if (lastIdentity !== undefined && auth.identity !== lastIdentity) {
        lastIdentity = auth.identity;
        probing = runProbe();
        void discover();
      } else if (priceChanged && catalogRegistered && !disposed) {
        appliedPriceSource = currentPriceSource;
        void registry.reloadNow();
      }
      lastIdentity = auth.identity;
      await probing;
      return { method: auth.method, identity: auth.identity, ...(auth.apiKey === undefined ? {} : { apiKey: auth.apiKey }) };
    },
    ensurePlugin: async () => {
      await probing;
      if (probe?.status !== "ready") throw probeError(probe, status);
      if (!installing) {
        installing = installerFor(probe.path)().catch((error) => {
          installing = undefined;
          throw error;
        });
      }
      return installing;
    },
    onModels: (models) => {
      if (models.length === 0) return;
      void setModels(++generation, models, { identity: lastIdentity, rememberGood: true });
    },
    onContextLimit: (modelId, size) => {
      if (disposed) return;
      void registry.setContextLimit(modelId, size);
    },
    onAuthStatus: (failure) => {
      if (failure !== undefined) setStatus({ status: "needs_auth", message: failure });
      else if (status.status === "needs_auth" && probe) setStatus(statusFromProbe(probe));
    },
    ...depOverrides,
  };
  Object.defineProperty(deps, "agyPath", {
    enumerable: true,
    get: () => depOverrides.agyPath ?? (probe?.status === "ready" ? probe.path : "agy"),
  });

  const registrations: OpenCodeV2Registration[] = [];
  const track = (reg: unknown) => {
    if (isRegistration(reg)) registrations.push(reg);
  };

  let disposePromise: Promise<void> | undefined;
  const doDispose = async (immediate: boolean): Promise<void> => {
    for (const reg of registrations.splice(0)) {
      try {
        await reg.dispose();
      } catch {
        // Ignore individual disposer failures so remaining handles and child processes still clean up.
      }
    }
    try {
      if (poolAttachment) await poolAttachment.detach(immediate);
      else await deps.pool.disposeAll();
    } catch (error) {
      log("warn", `agy-acp: pool dispose failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    sessionCwds.clear();
    sessionForks.clear();
    cwdEpoch++;
  };

  const disposeWith = (immediate: boolean): Promise<void> => {
    disposed = true;
    disposeAc.abort();
    return (disposePromise ??= doDispose(immediate));
  };

  const markOrphanInterrupted = async (sessionID: string, live: LiveSession): Promise<void> => {
    const prev = live.record;
    if (!prev) return;
    const { pendingTurn: _p, deliveredCount: _d, submittedHashes: _s, ...rest } = prev;
    const next: SessionRecord = {
      ...rest,
      interrupted: true,
      updatedAt: Date.now(),
    };
    live.record = next;
    try {
      await deps.store.set(sessionID, next);
    } catch (error) {
      log("warn", `agy-acp: could not save session state: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const cleanupOrphanedTurn = async (
    sessionID: string,
    targetLive: LiveSession,
    targetTurn: NonNullable<LiveSession["turn"]>,
    signal: AbortSignal,
  ): Promise<void> => {
    const release = await lockSession(deps.pool, sessionID, signal);
    if (!release) return;
    try {
      if (disposed || signal.aborted) return;
      const current = deps.pool.get(sessionID);
      if (!current || current !== targetLive || current.turn !== targetTurn || current.busy) return;
      targetTurn.detachAbort?.();
      current.cancelTurn();
      const settled = await waitBounded(
        targetTurn.done,
        signal,
        deps.cancelSettleTimeoutMs ?? CANCEL_SETTLE_TIMEOUT_MS,
      );
      if (settled.kind === "aborted" || disposed) return;
      if (settled.kind === "timeout") {
        log("warn", "agy-acp: cancelled orphaned agy turn did not settle in time; releasing agy");
        if (deps.pool.get(sessionID) === current) {
          await markOrphanInterrupted(sessionID, current);
          if (deps.pool.get(sessionID) === current) await deps.pool.release(sessionID);
        }
        return;
      }
      await targetTurn.interruptWrite;
      if (disposed || deps.pool.get(sessionID) !== current) return;
      current.turn = undefined;
      await markOrphanInterrupted(sessionID, current);
    } finally {
      release();
    }
  };

  const handle: AgyAcpRegistration = {
    deps,
    ready: Promise.resolve(),
    modelsReady: Promise.resolve(),
    status: () => status,
    dispose: () => disposeWith(false),
  };

  // agy runs on this machine; a remote workspace cannot use it.
  if (ctx.location?.workspaceID) return handle;

  try {
    if (!reloadCatalog) {
      log("warn", "agy-acp: host cannot reload the catalog; model list changes appear after restart");
    }
    if (catalogCache) {
      const initialAuth = await resolveAuth(ctx);
      if (disposed) return handle;
      lastIdentity = initialAuth.identity;
      registryIdentity = initialAuth.identity;
      currentPriceSource = priceSourceFor(initialAuth.method);
      appliedPriceSource = currentPriceSource;
      const cached = await catalogCache.load(initialAuth.identity);
      if (disposed) return handle;
      if (cached && cached.length > 0) {
        registry.hydrate(cached);
        const activeCached = cached.filter((m) => !m.hidden);
        if (activeCached.length > 0) lastGood.set(initialAuth.identity, activeCached);
      }
    }
    probing = runProbe();
    handle.ready = probing;
    handle.modelsReady = discover();

    const registeredPriceSource = currentPriceSource;
    for (const reg of await registerCatalog(
      ctx,
      placeholderPackage(),
      () => registry.list(),
      () => currentPriceSource,
    )) {
      track(reg);
    }
    appliedPriceSource = registeredPriceSource;
    catalogRegistered = true;
    if (!disposed && currentPriceSource !== appliedPriceSource) {
      appliedPriceSource = currentPriceSource;
      await registry.reloadNow();
    }
    track(await registerIntegration(ctx));

    track(
      await ctx.aisdk?.hook("sdk", (event: any) => {
        if (event?.model?.providerID !== AGY_ACP_PROVIDER_ID && event?.providerID !== AGY_ACP_PROVIDER_ID) return;
        const options: Record<string, unknown> | undefined = event?.options;
        const timeout = resolveSoftTimeoutMs(options, env);
        const debug = createAgyDebugLog(env);
        if (debug) {
          const final = `source=${timeout.source} ms=${timeout.ms}`;
          if (options?.toolTimeout !== undefined && timeout.source !== "option") {
            debug("tool-timeout", `ignored invalid toolTimeout ${final}`);
          } else if (timeout.source === "default" && env[AGY_TOOL_TIMEOUT_ENV] !== undefined) {
            debug("tool-timeout", `ignored invalid ${AGY_TOOL_TIMEOUT_ENV} ${final}`);
          } else if (timeout.clamped) {
            debug("tool-timeout", `clamped ${final}`);
          }
        }
        const modelDeps: AgyAcpDeps = { ...deps, softTimeoutMs: timeout.ms };
        event.sdk = { languageModel: (modelId: string) => new AgyAcpLanguageModel(modelId, modelDeps) };
      }),
    );

    track(
      await ctx.session.hook(
        "model.request",
        async (ev) => {
          if (!ev || !belongsToProvider(ev)) return;
          ev.headers = ev.headers ?? {};
          ev.headers[SESSION_HEADER] = ev.sessionID;
          ev.headers[KIND_HEADER] = ev.kind;
          if (ev.kind === "primary" && ev.sessionID) {
            const sourceID = await resolveForkSource(ev.sessionID);
            if (sourceID) ev.headers[FORK_HEADER] = sourceID;
          }
        },
        { providerID: AGY_ACP_PROVIDER_ID },
      ),
    );

    // agy retries internally; OpenCode retrying a turn would replay it.
    track(
      await ctx.session.hook(
        "retry",
        (ev) => {
          if (!ev || !belongsToProvider(ev)) return;
          ev.decision = { retry: false };
        },
        { providerID: AGY_ACP_PROVIDER_ID },
      ),
    );

    track(
      await ctx.session.hook(
        "context",
        (ev) => {
          if (!ev || !belongsToProvider(ev)) return;
          if (Array.isArray(ev.messages)) {
            ev.messages = flagContextToolErrors(ev.messages);
          }
          if (Array.isArray(ev.system)) {
            ev.system = stripDuplicateSystemInstructions(ev.system);
          }
        },
        { providerID: AGY_ACP_PROVIDER_ID },
      ),
    );

    try {
      track(
        await ctx.session.hook("experimental.idle", async (ev) => {
          if (!ev || disposed || typeof ev.sessionID !== "string" || ev.sessionID.length === 0) return;
          if ((ev.background?.length ?? 0) > 0) return;
          const live = deps.pool.get(ev.sessionID);
          if (!live || live.busy || live.turn) return;
          if (typeof ctx.session?.get !== "function") return;
          let parentID: string | undefined;
          try {
            parentID = (await ctx.session.get({ sessionID: ev.sessionID }))?.parentID;
          } catch {
            return;
          }
          if (!parentID || disposed) return;
          const release = await lockSession(deps.pool, ev.sessionID, disposeAc.signal);
          if (!release) return;
          try {
            if (disposed) return;
            const current = deps.pool.get(ev.sessionID);
            if (current === live && !current.busy && !current.turn) {
              await deps.pool.release(ev.sessionID);
            }
          } finally {
            release();
          }
        }),
      );
    } catch (error) {
      log("warn", `agy-acp: experimental.idle hook unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  } catch (error) {
    await handle.dispose();
    throw error;
  }

  if (typeof ctx.event?.subscribe === "function") {
    const ac = new AbortController();
    try {
      const stream = await ctx.event.subscribe({ types: [...EVENT_TYPES], signal: ac.signal });
      const iter = stream[Symbol.asyncIterator]();
      track({
        dispose: async () => {
          ac.abort();
          try {
            await iter.return?.();
          } catch {
            // Ignore iterator shutdown errors during dispose.
          }
        },
      });
      const consumeEvents = async () => {
        try {
          while (!disposed && !ac.signal.aborted) {
            const next = await iter.next();
            if (next.done || disposed || ac.signal.aborted) break;
            const ev = next.value;
            try {
              if (ev?.type === "session.deleted") {
                const sessionID = ev.data?.sessionID;
                if (typeof sessionID === "string" && sessionID.length > 0) {
                  sessionCwds.delete(sessionID);
                  sessionForks.delete(sessionID);
                  cwdEpoch++;
                  try {
                    await deps.pool.release(sessionID);
                  } finally {
                    await deps.store.delete(sessionID).catch(() => {});
                  }
                }
              } else if (ev?.type === "session.moved") {
                const sessionID = ev.data?.sessionID;
                if (typeof sessionID === "string" && sessionID.length > 0) {
                  const dir = ev.data?.location?.directory;
                  if (typeof dir === "string" && dir.length > 0) sessionCwds.set(sessionID, dir);
                  else sessionCwds.delete(sessionID);
                  cwdEpoch++;
                  try {
                    await deps.pool.release(sessionID);
                  } finally {
                    await deps.store.delete(sessionID).catch(() => {});
                  }
                }
              } else if (
                ev?.type === "session.execution.succeeded" ||
                ev?.type === "session.execution.failed" ||
                ev?.type === "session.execution.interrupted"
              ) {
                const sessionID = ev.data?.sessionID;
                if (typeof sessionID === "string" && sessionID.length > 0) {
                  const live = deps.pool.get(sessionID);
                  if (!live?.turn || live.busy) continue;
                  const targetTurn = live.turn;
                  void cleanupOrphanedTurn(sessionID, live, targetTurn, ac.signal).catch((error) => {
                    if (!disposed) {
                      log(
                        "warn",
                        `agy-acp: event ${ev.type} failed: ${error instanceof Error ? error.message : String(error)}`,
                      );
                    }
                  });
                }
              } else if (ev?.type === "credential.switched" || ev?.type === "credential.updated") {
                if (ev.data?.integrationID === AGY_ACP_PROVIDER_ID) {
                  probing = runProbe();
                  void discover();
                }
              } else if (ev?.type === "location.shutdown" && isOwnLocation(ev.location, ctx.location)) {
                void disposeWith(true).catch((error) =>
                  log("warn", `agy-acp: shutdown dispose failed: ${error instanceof Error ? error.message : String(error)}`),
                );
                break;
              }
            } catch (error) {
              if (!disposed) {
                log(
                  "warn",
                  `agy-acp: event ${ev?.type ?? "unknown"} failed: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }
          }
        } catch (error) {
          if (!disposed && !ac.signal.aborted) {
            log("warn", `agy-acp: event stream failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      };
      void consumeEvents();
    } catch (error) {
      ac.abort();
      log("warn", `agy-acp: event subscription failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Hosts resolve `opencode run -m` and default models right after setup, so give
  // the first `agy models` a bounded head start when no cached catalog was
  // hydrated; a slow agy still fills or refreshes the catalog later through reload.
  if (registry.list().length === 0) {
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      handle.modelsReady.then(() => false),
      new Promise<boolean>((resolve) => {
        waitTimer = setTimeout(() => resolve(true), modelsStartupWaitMs);
      }),
    ]);
    clearTimeout(waitTimer);
    if (timedOut) log("warn", "agy-acp: agy models still running; models appear when it finishes");
  }
  return handle;
}

function catalogReloader(ctx: OpenCodeV2PluginContext): (() => Promise<void>) | undefined {
  const { catalog, provider, model } = ctx;
  if (typeof catalog?.reload === "function") return async () => void (await catalog.reload!());
  if (typeof provider?.reload !== "function" && typeof model?.reload !== "function") return undefined;
  return async () => {
    await provider?.reload?.();
    await model?.reload?.();
  };
}
