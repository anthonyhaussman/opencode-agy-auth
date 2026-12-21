import type { LanguageModelV3StreamPart, LanguageModelV3Usage } from "@ai-sdk/provider";
import {
  AGY_SIDE_SPAWN_ARGS,
  BRIDGE_CONNECT_TIMEOUT_MS,
  CANCELLED_TEXT,
  MCP_SOFT_TIMEOUT_MS,
  PROMPT_CACHE_TTL_MS,
} from "./constants";
import { AgyAcpError, BRIDGE_NOT_CONNECTED_TEXT, classifyAgyError } from "./errors";
import { McpBridge, PendingTools, type BridgeToolDef } from "./mcp-bridge";
import { decidePermission } from "./permission";
import {
  AgyAcpProcess,
  buildAgyEnv,
  type AcpContentBlock,
  type AcpModelInfo,
  type AcpPermissionRequest,
  type AcpPermissionResponse,
  type AcpSessionUpdate,
  type AcpToolCall,
  type AcpUsage,
  type AgyAuthMethod,
  type AgyProcessPool,
  type NewSessionParams,
  type PoolEntry,
  type PromptResult,
} from "./process";
import type { SessionRecord, SessionStoreLike } from "./session-sync";
import { StreamMapper, classifyToolCall, mapUsage } from "./stream-map";

/** One resolved credential for a call. `identity` is non-secret (never the raw key). */
export interface AgyAuth {
  method: AgyAuthMethod;
  apiKey?: string;
  identity: string;
}

export interface AgyAcpDeps {
  pool: AgyProcessPool<LiveSession>;
  store: SessionStoreLike;
  agyPath: string;
  cwd: string;
  /** Resolves the working directory for a specific OpenCode session; falls back to `cwd`. */
  resolveCwd?: (sessionID: string) => Promise<string | undefined> | string | undefined;
  env: NodeJS.ProcessEnv;
  /** Resolves the active credential once per call. */
  auth: () => Promise<AgyAuth>;
  ensurePlugin: () => Promise<void>;
  onModels?: (models: AcpModelInfo[]) => void;
  /** Reports the context window size agy advertised in `usage_update.size` for a model. */
  onContextLimit?: (modelId: string, size: number) => void;
  /**
   * Reports the auth outcome of starting agy: `undefined` after a successful
   * `authenticate` + `session/new`, else the auth-required message.
   */
  onAuthStatus?: (failure: string | undefined) => void;
  log: (level: "info" | "warn" | "error", msg: string) => void;
  bridgeConnectTimeoutMs?: number;
  softTimeoutMs?: number;
  cancelSettleTimeoutMs?: number;
  /** agy idle-kill delay (tests); defaults to IDLE_TIMEOUT_MS. */
  idleTimeoutMs?: number;
  /** agy RPC control timeout (tests); defaults to RPC_CONTROL_TIMEOUT_MS. */
  controlTimeoutMs?: number;
  /** Clock function (tests); defaults to Date.now. */
  now?: () => number;
}

export type TurnEvent =
  | { kind: "part"; part: LanguageModelV3StreamPart; bridgeCallId?: string }
  | { kind: "violation"; toolName: string };

/** Small edge-triggered wake-up primitive. */
class Signal {
  private waiters: Array<() => void> = [];
  wait(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  fire(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const wake of waiters) wake();
  }
}

const USAGE_FIELDS = [
  "inputTokens",
  "cachedReadTokens",
  "cachedWriteTokens",
  "outputTokens",
  "thoughtTokens",
] as const;

type UsageField = (typeof USAGE_FIELDS)[number];

/** One agy `session/prompt`; it can outlive a single doStream (open across tool calls). */
export class LiveTurn {
  readonly queue: TurnEvent[] = [];
  readonly mapper: StreamMapper;
  readonly parked = new Set<string>();
  /** Bridge `tool-call` parts held until agy parks them via permission or MCP claim. */
  readonly pendingBridgeParts = new Map<string, LanguageModelV3StreamPart>();
  readonly signal = new Signal();
  settled?: { result?: PromptResult; error?: unknown };
  aborted?: unknown;
  done: Promise<void> = Promise.resolve();
  detachAbort?: () => void;
  interruptWrite?: Promise<void>;
  /** True once agy streamed answer text or a tool call (thinking alone does not count). */
  answered = false;
  /** True while this turn carries previously deferred steering blocks not yet committed by a tool-calls pause. */
  hasDeferred = false;
  /** Non-system message hashes already submitted to agy for this turn (persisted if interrupted). */
  inputHashes?: string[];
  /** Latest context use agy reported through `usage_update` (tokens). */
  contextUsed?: number;
  /** Unemitted positive `usage_update.used` awaiting the next `tool-calls` step. */
  pendingStepUsed?: number;
  /** Unemitted cumulative `usage_update._meta.antigravity.turnUsage` awaiting the next `tool-calls` step. */
  pendingStepTurnUsage?: AcpUsage;
  /** Cumulative token counts already emitted across `tool-calls` steps in this turn. */
  readonly emittedUsage: Record<UsageField, number> = {
    inputTokens: 0,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
    outputTokens: 0,
    thoughtTokens: 0,
  };

  constructor(idPrefix = "") {
    this.mapper = new StreamMapper(idPrefix);
  }

  setAbortSignal(signal: AbortSignal | undefined, onAbort: (reason: unknown) => void): void {
    this.detachAbort?.();
    this.detachAbort = undefined;
    if (!signal) return;
    const listener = () => onAbort(signal.reason);
    signal.addEventListener("abort", listener, { once: true });
    this.detachAbort = () => signal.removeEventListener("abort", listener);
  }
}

export interface LiveSessionConfig {
  key: string | undefined;
  fingerprint: string;
  tools: BridgeToolDef[];
  /** Side call: runs the tool-free opencode-side agent without an MCP bridge and rejects all permissions. */
  sideCall?: boolean;
  session: NewSessionParams;
  auth: AgyAuth;
  /** agy session id stored for this OpenCode session; resumed instead of opening a new one when set. */
  resumeId?: string;
  /** agy session id of a parent session to fork via `session/fork` when supported. */
  forkFromId?: string;
}

function definedOnly<T extends object>(o: T | undefined): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o ?? {})) if (v !== undefined) (out as any)[k] = v;
  return out;
}

function validContextLimit(u: AcpSessionUpdate): number | undefined {
  return u.sessionUpdate === "usage_update" && typeof u.size === "number" && Number.isFinite(u.size) && u.size > 0
    ? u.size
    : undefined;
}

function validTurnUsage(u: AcpSessionUpdate): AcpUsage | undefined {
  if (u.sessionUpdate !== "usage_update") return undefined;
  const raw = u._meta?.antigravity?.turnUsage;
  if (!raw || typeof raw !== "object") return undefined;
  const out: AcpUsage = {};
  let hasPositive = false;
  for (const key of USAGE_FIELDS) {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[key] = v;
      if (v > 0) hasPositive = true;
    }
  }
  return hasPositive ? out : undefined;
}

/** agy process + MCP bridge + agy session for one OpenCode session. */
export class LiveSession implements PoolEntry {
  agySessionId?: string;
  currentModelId?: string;
  turn?: LiveTurn;
  /** True only while `runLocked` holds the session lock and drives a step. */
  busy = false;
  dead = false;
  record?: SessionRecord;
  /** True while the current agy session was resumed from the store (it already holds the history). */
  resumed = false;
  /** True while the current agy session was created via `session/fork` (it already holds the parent's history). */
  forked = false;
  /** True after resuming a `pendingTurn` record across a restart until the first recovery sync writes a record. */
  needsPendingTurnRecovery = false;
  /** True when a newly opened session (not resumed/forked) still needs a full fresh replay despite an older stored record. */
  needsFreshSync = false;
  turnSeq = 0;
  readonly callOrder: string[] = [];
  private deferredBlocks: AcpContentBlock[] = [];
  private readonly toolCalls = new Map<string, AcpToolCall>();
  private readonly deadListeners: Array<() => void> = [];
  private lastContextUsed = 0;
  private lastContextAt = 0;

  private constructor(
    readonly proc: AgyAcpProcess,
    readonly bridge: McpBridge | undefined,
    readonly pending: PendingTools,
    readonly config: LiveSessionConfig,
    private readonly log: AgyAcpDeps["log"],
    private readonly onContextLimit?: (modelId: string, size: number) => void,
    private readonly now: () => number = Date.now,
  ) {
    // Any exit (idle kill, crash, dispose) frees the bridge and fails pending calls.
    void proc.exited.then(() => {
      this.dead = true;
      this.pending.rejectAll(CANCELLED_TEXT);
      void this.bridge?.close();
      for (const listener of this.deadListeners.splice(0)) listener();
    });
    proc.onPermissionRequest((req) => this.onPermission(req));
  }

  static async create(deps: AgyAcpDeps, config: LiveSessionConfig): Promise<LiveSession> {
    try {
      await deps.ensurePlugin();
    } catch (error) {
      if (error instanceof AgyAcpError) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new AgyAcpError("plugin_install", `agy plugin install failed: ${detail}`);
    }
    let live: LiveSession | undefined;
    const pending = new PendingTools({
      softTimeoutMs: deps.softTimeoutMs ?? MCP_SOFT_TIMEOUT_MS,
      onClaim: (id) => live?.markClaimed(id),
    });
    const bridge = config.sideCall
      ? undefined
      : await McpBridge.start({
          tools: config.tools,
          pending,
          log: (m) => deps.log("warn", m),
        });
    let proc: AgyAcpProcess | undefined;
    try {
      proc = await AgyAcpProcess.start({
        binaryPath: deps.agyPath,
        ...(config.sideCall ? { args: AGY_SIDE_SPAWN_ARGS } : {}),
        cwd: config.session.cwd,
        env: buildAgyEnv(deps.env, {
          ...(bridge ? { bridgeUrl: bridge.url, bridgeToken: bridge.token } : {}),
          authMethod: config.auth.method,
          apiKey: config.auth.apiKey,
        }),
        authMethod: config.auth.method,
        ...(deps.idleTimeoutMs === undefined ? {} : { idleTimeoutMs: deps.idleTimeoutMs }),
        ...(deps.controlTimeoutMs === undefined ? {} : { controlTimeoutMs: deps.controlTimeoutMs }),
      });
      live = new LiveSession(proc, bridge, pending, config, deps.log, deps.onContextLimit, deps.now);
      const models = config.resumeId
        ? await live.resumeOrOpen(config.resumeId)
        : config.forkFromId
          ? await live.forkOrOpen(config.forkFromId)
          : await live.openSession();
      deps.onAuthStatus?.(undefined);
      deps.onModels?.(models);
      if (config.tools.length > 0 && bridge) {
        const connected = await bridge.waitForClient(deps.bridgeConnectTimeoutMs ?? BRIDGE_CONNECT_TIMEOUT_MS);
        if (!connected) throw new AgyAcpError("bridge_unreachable", BRIDGE_NOT_CONNECTED_TEXT);
      }
      return live;
    } catch (error) {
      const classified = classifyAgyError(error);
      if (classified.code === "auth_required") deps.onAuthStatus?.(classified.message);
      await proc?.dispose();
      await bridge?.close();
      throw error;
    }
  }

  /** Runs `listener` once the agy process has exited (immediately if it already has). */
  onDead(listener: () => void): void {
    if (this.dead) listener();
    else this.deadListeners.push(listener);
  }

  /** Queues steering blocks to send once the active turn finishes. */
  deferBlocks(blocks: AcpContentBlock[]): void {
    if (blocks.length > 0) this.deferredBlocks.push(...blocks);
  }

  /** Returns and clears any deferred steering blocks. */
  takeDeferredBlocks(): AcpContentBlock[] {
    return this.deferredBlocks.splice(0);
  }

  /** Closes the current agy session (if any) and clears per-session state, keeping the agy process warm. */
  async closeSession(): Promise<void> {
    this.toolCalls.clear();
    this.callOrder.length = 0;
    this.deferredBlocks.length = 0;
    this.pending.rejectAll(CANCELLED_TEXT);
    this.pending.takeLateResults();
    const prev = this.agySessionId;
    this.agySessionId = undefined;
    this.currentModelId = undefined;
    this.record = undefined;
    this.resumed = false;
    this.forked = false;
    this.lastContextUsed = 0;
    this.lastContextAt = 0;
    if (prev) await this.proc.closeSession(prev);
  }

  /** Records the latest positive context size so the next step/turn knows the cacheable prefix. */
  recordContextUsed(used: number | undefined): void {
    if (typeof used !== "number" || !Number.isFinite(used) || used <= 0) return;
    this.lastContextUsed = used;
    this.lastContextAt = this.now();
  }

  /**
   * Consumes the unemitted `usage_update` for a `tool-calls` pause.
   * Prefers exact cumulative `_meta.antigravity.turnUsage` deltas (agy >= 1.5.30) and falls back
   * to the `usage_update.used` heuristic on older agy versions. Subsequent calls in the same
   * parallel batch (no new `usage_update`) emit empty usage.
   */
  takeStepUsage(turn: LiveTurn): LanguageModelV3Usage {
    const turnUsage = turn.pendingStepTurnUsage;
    if (turnUsage) {
      turn.pendingStepTurnUsage = undefined;
      turn.pendingStepUsed = undefined;
      this.recordContextUsed(turn.contextUsed);
      const delta: AcpUsage = {};
      for (const key of USAGE_FIELDS) {
        const value = turnUsage[key];
        if (value === undefined) continue;
        const step = Math.max(0, value - turn.emittedUsage[key]);
        turn.emittedUsage[key] += step;
        delta[key] = step;
      }
      return mapUsage(delta);
    }
    const used = turn.pendingStepUsed;
    if (used === undefined) return mapUsage(undefined);
    turn.pendingStepUsed = undefined;
    const now = this.now();
    const prevUsed =
      this.lastContextUsed > 0 && now - this.lastContextAt <= PROMPT_CACHE_TTL_MS ? this.lastContextUsed : 0;
    const cacheRead = Math.min(prevUsed, used);
    const inputTokens = used - cacheRead;
    turn.emittedUsage.inputTokens += inputTokens;
    turn.emittedUsage.cachedReadTokens += cacheRead;
    this.lastContextUsed = used;
    this.lastContextAt = now;
    return mapUsage({
      inputTokens,
      ...(cacheRead > 0 ? { cachedReadTokens: cacheRead } : {}),
    });
  }

  /**
   * Reconciles `PromptResult.usage` (cumulative across all internal LLM rounds in the turn)
   * against tokens already attributed on intermediate `tool-calls` steps.
   */
  reconcileTurnUsage(turn: LiveTurn, usage?: AcpUsage): LanguageModelV3Usage {
    this.recordContextUsed(turn.contextUsed);
    if (!usage) return mapUsage(undefined);
    const residual: AcpUsage = { ...usage };
    for (const key of USAGE_FIELDS) {
      const value = usage[key];
      if (value !== undefined) residual[key] = Math.max(0, value - turn.emittedUsage[key]);
    }
    return mapUsage(residual);
  }

  /** Opens a new agy session (closing the current one, if any). */
  async openSession(): Promise<AcpModelInfo[]> {
    await this.closeSession();
    this.resumed = false;
    this.forked = false;
    this.needsPendingTurnRecovery = false;
    this.needsFreshSync = false;
    this.record = undefined;
    const res = await this.proc.newSession(this.config.session);
    this.agySessionId = res.sessionId;
    this.currentModelId = res.currentModelId ?? this.config.session.modelId;
    return res.models;
  }

  /**
   * Reattaches the stored agy session so history and prompt cache survive a process restart.
   * Falls back to a new session when agy cannot resume it (expired, deleted, other machine).
   */
  async resumeOrOpen(sessionId: string): Promise<AcpModelInfo[]> {
    try {
      const res = await this.proc.resumeSession(sessionId, this.config.session);
      this.agySessionId = res.sessionId;
      this.currentModelId = res.currentModelId ?? this.config.session.modelId;
      this.resumed = true;
      return res.models;
    } catch (error) {
      if (this.dead) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      this.log("warn", `agy session/resume failed, opening a new session: ${detail}`);
      return this.openSession();
    }
  }

  /**
   * Forks a persisted agy session into a fresh session UUID that inherits its structured history.
   * Falls back to a new session when agy does not advertise `session/fork` or rejects the fork.
   */
  async forkOrOpen(sourceSessionId: string): Promise<AcpModelInfo[]> {
    await this.closeSession();
    if (!this.proc.supportsFork) return this.openSession();
    try {
      const res = await this.proc.forkSession(sourceSessionId, this.config.session);
      this.agySessionId = res.sessionId;
      this.currentModelId = res.currentModelId ?? this.config.session.modelId;
      this.forked = true;
      return res.models;
    } catch (error) {
      if (this.dead || this.proc.connectionClosed) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      this.log("warn", `agy session/fork failed, opening a new session: ${detail}`);
      return this.openSession();
    }
  }

  /** Switches the active model on the live agy session in place when needed. */
  async ensureModel(modelId: string): Promise<void> {
    if (!this.agySessionId || this.currentModelId === modelId) {
      this.config.session.modelId = modelId;
      return;
    }
    let observedSize: number | undefined;
    const unsubscribe = this.proc.onUpdate(this.agySessionId, (u) => {
      const size = validContextLimit(u);
      if (size !== undefined) observedSize = size;
    });
    try {
      await this.proc.setModel(this.agySessionId, modelId);
    } finally {
      unsubscribe();
    }
    this.config.session.modelId = modelId;
    this.currentModelId = modelId;
    if (observedSize !== undefined) this.onContextLimit?.(modelId, observedSize);
  }

  private onPermission(req: AcpPermissionRequest): AcpPermissionResponse {
    const id = req.toolCall?.toolCallId;
    const toolCall = { ...this.toolCalls.get(id), ...definedOnly(req.toolCall) } as AcpToolCall;
    if (this.config.sideCall) {
      this.log("warn", `agy-acp: rejected agy tool ${toolCall.name ?? "(unknown)"} (call ${id}) in side call`);
      const reject = req.options?.find((o) => o.kind === "reject_once");
      if (reject) return { outcome: { outcome: "selected", optionId: reject.optionId } };
      return { outcome: { outcome: "cancelled" } };
    }
    const { response, allowed } = decidePermission({ ...req, toolCall });
    if (allowed && classifyToolCall(toolCall).kind === "bridge") {
      // Bridge calls wait on OpenCode; nothing else is allowed.
      this.parkBridgeCall(id);
    } else if (!allowed) {
      this.log("warn", `agy-acp: rejected agy tool ${toolCall.name ?? "(unknown)"} (call ${id})`);
    }
    return response;
  }

  private markClaimed(id: string): void {
    this.parkBridgeCall(id);
  }

  private parkBridgeCall(id: string): void {
    const turn = this.turn;
    if (!turn) return;
    turn.parked.add(id);
    this.flushParkedBridgeCalls(turn);
    turn.signal.fire();
  }

  private flushParkedBridgeCalls(turn: LiveTurn): void {
    for (const [id, part] of turn.pendingBridgeParts) {
      if (!turn.parked.has(id)) break;
      turn.pendingBridgeParts.delete(id);
      turn.queue.push({ kind: "part", part, bridgeCallId: id });
    }
  }

  private dropUnparkedBridgeCall(turn: LiveTurn, id: string): void {
    if (turn.parked.has(id) || !turn.pendingBridgeParts.delete(id)) return;
    this.pending.drop(id);
    const i = this.callOrder.indexOf(id);
    if (i >= 0) this.callOrder.splice(i, 1);
    this.flushParkedBridgeCalls(turn);
  }

  startTurn(blocks: AcpContentBlock[], idPrefix = ""): LiveTurn {
    const sessionId = this.agySessionId!;
    const turn = new LiveTurn(idPrefix);
    this.turn = turn;
    const unsubscribe = this.proc.onUpdate(sessionId, (u) => {
      if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
        const merged = { ...this.toolCalls.get(u.toolCallId), ...definedOnly(u as AcpToolCall) } as AcpToolCall;
        this.toolCalls.set(u.toolCallId, merged);
      }
      if (
        u.sessionUpdate === "tool_call_update" &&
        (u.status === "failed" || u.status === "completed") &&
        turn.pendingBridgeParts.has(u.toolCallId)
      ) {
        this.dropUnparkedBridgeCall(turn, u.toolCallId);
      }
      if (u.sessionUpdate === "usage_update" && typeof u.used === "number" && Number.isFinite(u.used)) {
        turn.contextUsed = u.used;
        if (u.used > 0) turn.pendingStepUsed = u.used;
      }
      const turnUsage = validTurnUsage(u);
      if (turnUsage) turn.pendingStepTurnUsage = turnUsage;
      const contextSize = validContextLimit(u);
      if (contextSize !== undefined) {
        const modelId = this.currentModelId ?? this.config.session.modelId;
        if (modelId) this.onContextLimit?.(modelId, contextSize);
      }
      const ev = turn.mapper.map(u);
      const terminalOnArrival =
        u.sessionUpdate === "tool_call" && (u.status === "failed" || u.status === "completed");
      if (ev.bridgeCall && (this.config.sideCall || terminalOnArrival)) {
        // Side calls have no bridge, and already-terminal tool_call updates will never park.
        ev.parts = ev.parts.filter((p) => !(p.type === "tool-call" && p.toolCallId === ev.bridgeCall!.callId));
        ev.bridgeCall = undefined;
      }
      if (ev.bridgeCall) {
        this.pending.expect(ev.bridgeCall);
        this.callOrder.push(ev.bridgeCall.callId);
      }
      for (const part of ev.parts) {
        const isBridge = part.type === "tool-call" && part.toolCallId === ev.bridgeCall?.callId;
        if (isBridge) {
          turn.pendingBridgeParts.set(part.toolCallId, part);
          this.flushParkedBridgeCalls(turn);
        } else {
          turn.queue.push({ kind: "part", part });
        }
      }
      if (ev.violation) {
        turn.queue.push({ kind: "violation", toolName: ev.violation.toolName });
        this.proc.cancel(sessionId);
      }
      turn.signal.fire();
    });
    const cleanupOnSettle = () => {
      for (const id of [...turn.pendingBridgeParts.keys()]) {
        this.dropUnparkedBridgeCall(turn, id);
      }
      for (const id of turn.parked) {
        this.pending.abandonById(id);
      }
    };
    turn.done = this.proc.prompt(sessionId, blocks).then(
      (result) => {
        try {
          cleanupOnSettle();
        } finally {
          turn.settled = { result };
        }
      },
      (error) => {
        try {
          cleanupOnSettle();
        } finally {
          turn.settled = { error };
        }
      },
    );
    void turn.done.finally(() => {
      unsubscribe();
      turn.signal.fire();
    });
    return turn;
  }

  /** Cancels the open turn (if any) and fails every pending bridge call. */
  cancelTurn(): void {
    const turn = this.turn;
    if (turn && !turn.settled && this.agySessionId) this.proc.cancel(this.agySessionId);
    this.pending.rejectAll(CANCELLED_TEXT);
  }

  async dispose(): Promise<void> {
    this.deferredBlocks.length = 0;
    this.turn?.detachAbort?.();
    this.pending.rejectAll(CANCELLED_TEXT);
    await this.proc.dispose();
    await this.bridge?.close();
  }
}
