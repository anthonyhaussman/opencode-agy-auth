import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  APICallError,
  type LanguageModelV3CallOptions,
  type LanguageModelV3FunctionTool,
  type LanguageModelV3Message,
  type LanguageModelV3StreamPart,
} from "@ai-sdk/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGY_ACP_PROVIDER_ID,
  AGY_SIDE_SPAWN_ARGS,
  CANCELLED_TEXT,
  FORK_HEADER,
  MAX_PROMPT_BYTES,
  SIDE_POOL_KEY,
  STILL_RUNNING_TEXT,
  TOOL_REMOVED_TEXT,
} from "../../src/acp/constants";
import { AgyAcpError, BRIDGE_NOT_CONNECTED_TEXT, TOS_DISABLED_TEXT } from "../../src/acp/errors";
import {
  AgyAcpLanguageModel,
  COMPACTION_SYSTEM_TEXT,
  LiveSession,
  SIDE_CALL_SYSTEM_TEXT,
  type AgyAcpDeps,
} from "../../src/acp/language-model";
import { McpBridge, PendingTools } from "../../src/acp/mcp-bridge";
import { decidePermission } from "../../src/acp/permission";
import { AgyProcessPool } from "../../src/acp/process";
import { lockSession } from "../../src/acp/session-lock";
import { SessionStore } from "../../src/acp/session-sync";

const fixture = path.resolve(__dirname, "../fixtures/fake-acp-agent.mjs");

const INIT = { expect: "initialize", reply: { protocolVersion: 1 } };
const AUTH = { expect: "authenticate", reply: {} };
const MODELS = [{ modelId: "m1", name: "M1" }, { modelId: "claude-sonnet-4-6" }];
const NEW = { expect: "session/new", reply: { sessionId: "s1", models: { availableModels: MODELS, currentModelId: "m1" } } };
const CLOSE = { expect: "session/close", reply: {} };
const END = { stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 4, thoughtTokens: 1 } };

function chunk(text: string, kind = "agent_message_chunk", sessionId = "s1") {
  return { method: "session/update", params: { sessionId, update: { sessionUpdate: kind, content: { type: "text", text } } } };
}

const READ_TOOL: LanguageModelV3FunctionTool = {
  type: "function",
  name: "read",
  description: "Read a file\nmore detail",
  inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
};

/** A prompt step that answers with text (a thinking-only turn is an error). */
const PROMPT_OK = { expect: "session/prompt", notify: [chunk("ok")], reply: END };
const user = (text: string): LanguageModelV3Message => ({ role: "user", content: [{ type: "text", text }] });
const system = (content: string): LanguageModelV3Message => ({ role: "system", content });
const assistantCall = (id: string, input: unknown, toolName = "read"): LanguageModelV3Message => ({
  role: "assistant",
  content: [{ type: "tool-call", toolCallId: id, toolName, input }],
});
const toolResult = (id: string, value: string, toolName = "read"): LanguageModelV3Message => ({
  role: "tool",
  content: [{ type: "tool-result", toolCallId: id, toolName, output: { type: "text", value } }],
});

interface Harness {
  dir: string;
  deps: AgyAcpDeps;
  model: AgyAcpLanguageModel;
  entries: () => any[];
  recv: (method: string) => any[];
  replies: () => any[];
  bridge: (method: string) => any[];
  starts: () => any[];
}

let pools: AgyProcessPool<LiveSession>[] = [];
let extraCleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(pools.map((p) => p.disposeAll()));
  await Promise.all(extraCleanup.map((f) => f()));
  pools = [];
  extraCleanup = [];
});

function harness(
  steps: unknown[] | { runs: unknown[][] },
  o: {
    env?: NodeJS.ProcessEnv;
    deps?: Partial<AgyAcpDeps>;
    modelId?: string;
    pool?: AgyProcessPool<LiveSession>;
    store?: SessionStore;
  } = {},
): Harness {
  const dir = mkdtempSync(path.join(os.tmpdir(), "agy-lm-"));
  const scenario = path.join(dir, "scenario.json");
  const log = path.join(dir, "log.ndjson");
  writeFileSync(scenario, JSON.stringify(steps));
  const launcher = path.join(dir, "agy");
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`);
  chmodSync(launcher, 0o755);
  const pool = o.pool ?? new AgyProcessPool<LiveSession>();
  pools.push(pool);
  const deps: AgyAcpDeps = {
    pool,
    store: o.store ?? new SessionStore(path.join(dir, "sessions.json")),
    agyPath: launcher,
    cwd: dir,
    env: { PATH: process.env.PATH, FAKE_ACP_SCENARIO: scenario, FAKE_ACP_LOG: log, ...o.env },
    auth: async () => ({ method: "oauth-personal", identity: "none" }),
    ensurePlugin: vi.fn(async () => {}),
    log: vi.fn(),
    ...o.deps,
  };
  const entries = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  return {
    dir,
    deps,
    model: new AgyAcpLanguageModel(o.modelId ?? "m1", deps),
    entries,
    recv: (method) => entries().filter((e) => e.kind === "recv" && e.message.method === method),
    replies: () => entries().filter((e) => e.kind === "recv" && e.message.method === undefined),
    bridge: (method) => entries().filter((e) => e.kind === "bridge" && e.method === method),
    starts: () => entries().filter((e) => e.kind === "start"),
  };
}

function opts(prompt: LanguageModelV3Message[], extra: Partial<LanguageModelV3CallOptions> = {}, session = "ses-1") {
  return {
    prompt,
    headers: session === "" ? {} : { "X-OpenCode-Session-Id": session },
    ...extra,
  } as LanguageModelV3CallOptions;
}

async function collect(stream: ReadableStream<LanguageModelV3StreamPart>): Promise<LanguageModelV3StreamPart[]> {
  const parts: LanguageModelV3StreamPart[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
}

async function run(h: Harness, o: LanguageModelV3CallOptions): Promise<LanguageModelV3StreamPart[]> {
  return collect((await h.model.doStream(o)).stream);
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function trackClaims() {
  const counts = new Map<PendingTools, number>();
  const orig = PendingTools.prototype.claim;
  const spy = vi.spyOn(PendingTools.prototype, "claim").mockImplementation(function (this: PendingTools, ...args) {
    const res = orig.apply(this, args);
    counts.set(this, (counts.get(this) ?? 0) + 1);
    return res;
  });
  extraCleanup.push(async () => spy.mockRestore());
  return (pending: PendingTools) => counts.get(pending) ?? 0;
}

const finishOf = (parts: LanguageModelV3StreamPart[]) => parts.find((p) => p.type === "finish") as any;
const errorsOf = (parts: LanguageModelV3StreamPart[]) => parts.filter((p) => p.type === "error") as any[];
const promptTexts = (h: Harness) =>
  h.recv("session/prompt").map((e) => e.message.params.prompt.map((b: any) => b.text ?? `[${b.type}]`));
const bridgeTexts = (h: Harness) =>
  h.bridge("tools/call").map((e) => e.response?.result?.content?.[0]?.text as string | undefined);
const permissionReplies = (h: Harness) =>
  h.replies().filter((e) => e.message.result?.outcome).map((e) => e.message.result.outcome);

describe("AgyAcpLanguageModel", () => {
  it("streams_text_and_finishes", async () => {
    let logExistedAtInstall = true;
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        { expect: "session/prompt", notify: [chunk("thinking", "agent_thought_chunk"), chunk("Hel"), chunk("lo")], reply: END },
      ],
      { env: {} },
    );
    h.deps.ensurePlugin = vi.fn(async () => {
      logExistedAtInstall = h.starts().length > 0;
    });
    expect(h.model.specificationVersion).toBe("v3");
    expect(h.model.provider).toBe("google-agy-acp");
    expect(h.model.modelId).toBe("m1");
    expect(h.model.supportedUrls).toEqual({});

    const parts = await run(h, opts([system("You are OpenCode."), system("Be terse."), user("hi")], { tools: [READ_TOOL] }));
    expect(parts[0]).toEqual({ type: "stream-start", warnings: [] });
    expect(parts.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["Hel", "lo"]);
    expect(parts.some((p) => p.type === "reasoning-delta")).toBe(true);
    expect(parts.filter((p) => p.type === "text-start")).toHaveLength(1);
    expect(parts.filter((p) => p.type === "text-end")).toHaveLength(1);
    const finish = finishOf(parts);
    expect(finish.finishReason).toEqual({ unified: "stop", raw: "end_turn" });
    expect(finish.usage.inputTokens.total).toBe(10);
    expect(finish.usage.outputTokens.reasoning).toBe(1);
    expect(parts[parts.length - 1]!.type).toBe("finish");

    expect(h.deps.ensurePlugin).toHaveBeenCalledTimes(1);
    expect(logExistedAtInstall).toBe(false);
    const start = h.starts()[0];
    expect(start.argv).toEqual(["acp", "--agent", "opencode"]);
    expect(start.env.AGY_ACP_BRIDGE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(start.env.AGY_ACP_BRIDGE_TOKEN).toBe("set");
    const newParams = h.recv("session/new")[0].message.params;
    expect(newParams.mcpServers).toEqual([]);
    const append: string = newParams._meta.antigravity.systemPrompt.append;
    expect(append.startsWith("You are OpenCode.\n\nBe terse.")).toBe(true);
    expect(append).toContain("- read(path: string): Read a file");
    expect(h.recv("authenticate")[0].message.params).toEqual({ methodId: "oauth-personal" });
    expect(promptTexts(h)).toEqual([["hi"]]);

    const record = await h.deps.store.get("ses-1");
    expect(record).toMatchObject({ agySessionId: "s1", interrupted: false });
    expect(record!.messageHashes).toHaveLength(1);
  });

  it("reports agy context use on tool-call steps from usage_update", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [
          {
            method: "session/update",
            params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 4321, size: 1048576 } },
          },
        ],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        reply: END,
      },
    ]);
    const parts = await run(h, opts([user("read a")], { tools: [READ_TOOL] }));
    const f = finishOf(parts);
    expect(f.finishReason.unified).toBe("tool-calls");
    expect(f.usage.inputTokens.total).toBe(4321);
    expect(f.usage.inputTokens.noCache).toBe(4321);
    expect(f.usage.inputTokens.cacheRead).toBeUndefined();
    expect(f.usage.outputTokens.total).toBeUndefined();
  });

  it("reconciles multi-step tool-call usage against cumulative PromptResult.usage", async () => {
    const usageUpdate = (used: number) => ({
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used, size: 1048576 } },
    });
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [usageUpdate(5000)],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        rounds: [
          { notify: [usageUpdate(6200)], callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" } },
          { notify: [usageUpdate(7000), chunk("done")] },
        ],
        reply: {
          stopReason: "end_turn",
          usage: {
            inputTokens: 7000,
            cachedReadTokens: 11200,
            cachedWriteTokens: 0,
            outputTokens: 300,
            thoughtTokens: 100,
            totalTokens: 18500,
          },
        },
      },
    ]);
    const h1 = [user("read a and b")];
    const s1 = finishOf(await run(h, opts(h1, { tools: [READ_TOOL] })));
    expect(s1.finishReason.unified).toBe("tool-calls");
    expect(s1.usage.inputTokens).toEqual({ total: 5000, noCache: 5000, cacheRead: undefined, cacheWrite: undefined });

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const s2 = finishOf(await run(h, opts(h2, { tools: [READ_TOOL] })));
    expect(s2.finishReason.unified).toBe("tool-calls");
    expect(s2.usage.inputTokens).toEqual({ total: 6200, noCache: 1200, cacheRead: 5000, cacheWrite: undefined });

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "B")];
    const s3 = finishOf(await run(h, opts(h3, { tools: [READ_TOOL] })));
    expect(s3.finishReason.unified).toBe("stop");
    expect(s3.usage.inputTokens).toEqual({ total: 7000, noCache: 800, cacheRead: 6200, cacheWrite: 0 });
    expect(s3.usage.outputTokens).toEqual({ total: 300, text: 200, reasoning: 100 });
  });

  it("emits empty usage for subsequent tool calls in the same parallel batch without a new usage_update", async () => {
    const usageUpdate = (used: number) => ({
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used, size: 1048576 } },
    });
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [usageUpdate(5000)],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        rounds: [
          { callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" } },
          { notify: [usageUpdate(6000), chunk("done")] },
        ],
        reply: {
          stopReason: "end_turn",
          usage: { inputTokens: 6000, cachedReadTokens: 5000, outputTokens: 100, totalTokens: 11100 },
        },
      },
    ]);
    const h1 = [user("read a and b")];
    const s1 = finishOf(await run(h, opts(h1, { tools: [READ_TOOL] })));
    expect(s1.usage.inputTokens).toEqual({ total: 5000, noCache: 5000, cacheRead: undefined, cacheWrite: undefined });

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const s2 = finishOf(await run(h, opts(h2, { tools: [READ_TOOL] })));
    expect(s2.finishReason.unified).toBe("tool-calls");
    expect(s2.usage.inputTokens).toEqual({
      total: undefined,
      noCache: undefined,
      cacheRead: undefined,
      cacheWrite: undefined,
    });

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "B")];
    const s3 = finishOf(await run(h, opts(h3, { tools: [READ_TOOL] })));
    expect(s3.finishReason.unified).toBe("stop");
    expect(s3.usage.inputTokens).toEqual({ total: 6000, noCache: 1000, cacheRead: 5000, cacheWrite: undefined });
  });

  it("carries warm context across turns within cache TTL and resets to cold after TTL expires", async () => {
    const usageUpdate = (used: number) => ({
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used, size: 1048576 } },
    });
    let clock = 1_000_000;
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        {
          expect: "session/prompt",
          notify: [usageUpdate(4000), chunk("hi")],
          reply: { stopReason: "end_turn", usage: { inputTokens: 4000, cachedReadTokens: 0, outputTokens: 50 } },
        },
        {
          expect: "session/prompt",
          notify: [usageUpdate(4800)],
          callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
          rounds: [{ notify: [usageUpdate(5200), chunk("ok")] }],
          reply: { stopReason: "end_turn", usage: { inputTokens: 1200, cachedReadTokens: 8800, outputTokens: 60 } },
        },
        {
          expect: "session/prompt",
          notify: [usageUpdate(6000)],
          callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" },
          rounds: [{ notify: [usageUpdate(6500), chunk("fresh")] }],
          reply: { stopReason: "end_turn", usage: { inputTokens: 6500, cachedReadTokens: 6000, outputTokens: 40 } },
        },
      ],
      { deps: { now: () => clock } },
    );

    const turn1 = [user("hello")];
    const f1 = finishOf(await run(h, opts(turn1, { tools: [READ_TOOL] })));
    expect(f1.usage.inputTokens).toEqual({ total: 4000, noCache: 4000, cacheRead: 0, cacheWrite: undefined });

    // 1 minute later: still warm -> attributes 4000 cacheRead on step 1
    clock += 60_000;
    const turn2a = [...turn1, { role: "assistant" as const, content: [{ type: "text" as const, text: "hi" }] }, user("next")];
    const f2a = finishOf(await run(h, opts(turn2a, { tools: [READ_TOOL] })));
    expect(f2a.usage.inputTokens).toEqual({ total: 4800, noCache: 800, cacheRead: 4000, cacheWrite: undefined });

    const turn2b = [...turn2a, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const f2b = finishOf(await run(h, opts(turn2b, { tools: [READ_TOOL] })));
    expect(f2b.usage.inputTokens).toEqual({ total: 5200, noCache: 400, cacheRead: 4800, cacheWrite: undefined });

    // >5 minutes later: cache TTL expired -> step 1 assumes cold
    clock += 300_001;
    const turn3a = [...turn2b, { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }] }, user("later")];
    const f3a = finishOf(await run(h, opts(turn3a, { tools: [READ_TOOL] })));
    expect(f3a.usage.inputTokens).toEqual({ total: 6000, noCache: 6000, cacheRead: undefined, cacheWrite: undefined });

    const turn3b = [...turn3a, assistantCall("t2", { path: "b" }), toolResult("t2", "B")];
    const f3b = finishOf(await run(h, opts(turn3b, { tools: [READ_TOOL] })));
    expect(f3b.usage.inputTokens).toEqual({ total: 6500, noCache: 500, cacheRead: 6000, cacheWrite: undefined });
  });

  it("clamps final residual usage to zero when intermediate step attribution overshoots PromptResult.usage", async () => {
    const usageUpdate = (used: number) => ({
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used, size: 1048576 } },
    });
    let clock = 1_000_000;
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        {
          expect: "session/prompt",
          notify: [usageUpdate(5000), chunk("hi")],
          reply: { stopReason: "end_turn", usage: { inputTokens: 5000, cachedReadTokens: 0, outputTokens: 20 } },
        },
        {
          expect: "session/prompt",
          notify: [usageUpdate(5500)],
          callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
          rounds: [{ notify: [usageUpdate(5600), chunk("done")] }],
          reply: { stopReason: "end_turn", usage: { inputTokens: 400, cachedReadTokens: 1000, outputTokens: 50 } },
        },
      ],
      { deps: { now: () => clock } },
    );

    const turn1 = [user("hello")];
    await run(h, opts(turn1, { tools: [READ_TOOL] }));
    clock += 10_000;
    const turn2a = [...turn1, { role: "assistant" as const, content: [{ type: "text" as const, text: "hi" }] }, user("next")];
    const f2a = finishOf(await run(h, opts(turn2a, { tools: [READ_TOOL] })));
    expect(f2a.usage.inputTokens).toEqual({ total: 5500, noCache: 500, cacheRead: 5000, cacheWrite: undefined });

    const turn2b = [...turn2a, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const f2b = finishOf(await run(h, opts(turn2b, { tools: [READ_TOOL] })));
    expect(f2b.usage.inputTokens).toEqual({ total: 0, noCache: 0, cacheRead: 0, cacheWrite: undefined });
    expect(f2b.usage.outputTokens.total).toBe(50);
  });

  it("resets cached context prior when session resets after history rewrite", async () => {
    const usageUpdate = (used: number, sessionId = "s1") => ({
      method: "session/update",
      params: { sessionId, update: { sessionUpdate: "usage_update", used, size: 1048576 } },
    });
    let clock = 1_000_000;
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        {
          expect: "session/prompt",
          notify: [usageUpdate(5000, "s1"), chunk("hi")],
          reply: { stopReason: "end_turn", usage: { inputTokens: 5000, cachedReadTokens: 0, outputTokens: 20 } },
        },
        CLOSE,
        { expect: "session/new", reply: { sessionId: "s2", models: { availableModels: MODELS, currentModelId: "m1" } } },
        {
          expect: "session/prompt",
          notify: [usageUpdate(6000, "s2")],
          callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
          rounds: [{ notify: [usageUpdate(6500, "s2"), chunk("fresh")] }],
          reply: { stopReason: "end_turn", usage: { inputTokens: 6500, cachedReadTokens: 6000, outputTokens: 30 } },
        },
      ],
      { deps: { now: () => clock } },
    );

    const turn1 = [system("sys-1"), user("hello")];
    await run(h, opts(turn1, { tools: [READ_TOOL] }));
    clock += 10_000;
    // History rewritten (e.g. compaction) with same fingerprint -> closeSession + session/new -> must start cold
    const turn2 = [system("sys-1"), user("compacted summary")];
    const f2 = finishOf(await run(h, opts(turn2, { tools: [READ_TOOL] })));
    expect(f2.usage.inputTokens).toEqual({ total: 6000, noCache: 6000, cacheRead: undefined, cacheWrite: undefined });
  });

  it("uses usage_update._meta.antigravity.turnUsage deltas across tool-call steps and reconciles exact totals", async () => {
    const turnUsageUpdate = (used: number, turnUsage?: Record<string, unknown>) => ({
      method: "session/update",
      params: {
        sessionId: "s1",
        update: {
          sessionUpdate: "usage_update",
          used,
          size: 1048576,
          ...(turnUsage ? { _meta: { antigravity: { turnUsage } } } : {}),
        },
      },
    });
    const round1 = {
      inputTokens: 5852,
      cachedReadTokens: 0,
      cachedWriteTokens: 100,
      outputTokens: 136,
      thoughtTokens: 93,
      totalTokens: 6088,
    };
    const round2 = {
      inputTokens: 8259,
      cachedReadTokens: 3607,
      cachedWriteTokens: 150,
      outputTokens: 194,
      thoughtTokens: 109,
      totalTokens: 12210,
    };
    const round3 = {
      inputTokens: 10392,
      cachedReadTokens: 7572,
      cachedWriteTokens: 150,
      outputTokens: 204,
      thoughtTokens: 117,
      totalTokens: 18318,
    };
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [turnUsageUpdate(0), turnUsageUpdate(5988, round1)],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        rounds: [
          { notify: [turnUsageUpdate(6072, round2)], callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" } },
          { notify: [turnUsageUpdate(6108, round3), chunk("done")] },
        ],
        reply: { stopReason: "end_turn", usage: round3 },
      },
    ]);
    const h1 = [user("read a and b")];
    const s1 = finishOf(await run(h, opts(h1, { tools: [READ_TOOL] })));
    expect(s1.finishReason.unified).toBe("tool-calls");
    expect(s1.usage.inputTokens).toEqual({ total: 5952, noCache: 5852, cacheRead: 0, cacheWrite: 100 });
    expect(s1.usage.outputTokens).toEqual({ total: 136, text: 43, reasoning: 93 });

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const s2 = finishOf(await run(h, opts(h2, { tools: [READ_TOOL] })));
    expect(s2.finishReason.unified).toBe("tool-calls");
    expect(s2.usage.inputTokens).toEqual({ total: 6064, noCache: 2407, cacheRead: 3607, cacheWrite: 50 });
    expect(s2.usage.outputTokens).toEqual({ total: 58, text: 42, reasoning: 16 });

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "B")];
    const s3 = finishOf(await run(h, opts(h3, { tools: [READ_TOOL] })));
    expect(s3.finishReason.unified).toBe("stop");
    expect(s3.usage.inputTokens).toEqual({ total: 6098, noCache: 2133, cacheRead: 3965, cacheWrite: 0 });
    expect(s3.usage.outputTokens).toEqual({ total: 10, text: 2, reasoning: 8 });
  });

  it("emits empty usage for subsequent parallel tool calls after consuming turnUsage", async () => {
    const turnUsageUpdate = (used: number, turnUsage: Record<string, unknown>) => ({
      method: "session/update",
      params: {
        sessionId: "s1",
        update: { sessionUpdate: "usage_update", used, size: 1048576, _meta: { antigravity: { turnUsage } } },
      },
    });
    const round1 = { inputTokens: 4000, cachedReadTokens: 1000, outputTokens: 80, thoughtTokens: 30 };
    const round2 = { inputTokens: 5200, cachedReadTokens: 5000, outputTokens: 110, thoughtTokens: 40 };
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [turnUsageUpdate(5080, round1)],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        rounds: [
          { callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" } },
          { notify: [turnUsageUpdate(5230, round2), chunk("done")] },
        ],
        reply: { stopReason: "end_turn", usage: round2 },
      },
    ]);
    const h1 = [user("read a and b")];
    const s1 = finishOf(await run(h, opts(h1, { tools: [READ_TOOL] })));
    expect(s1.usage.inputTokens).toEqual({ total: 5000, noCache: 4000, cacheRead: 1000, cacheWrite: undefined });
    expect(s1.usage.outputTokens).toEqual({ total: 80, text: 50, reasoning: 30 });

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const s2 = finishOf(await run(h, opts(h2, { tools: [READ_TOOL] })));
    expect(s2.finishReason.unified).toBe("tool-calls");
    expect(s2.usage.inputTokens).toEqual({
      total: undefined,
      noCache: undefined,
      cacheRead: undefined,
      cacheWrite: undefined,
    });
    expect(s2.usage.outputTokens).toEqual({ total: undefined, text: undefined, reasoning: undefined });

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "B")];
    const s3 = finishOf(await run(h, opts(h3, { tools: [READ_TOOL] })));
    expect(s3.finishReason.unified).toBe("stop");
    expect(s3.usage.inputTokens).toEqual({ total: 5200, noCache: 1200, cacheRead: 4000, cacheWrite: undefined });
    expect(s3.usage.outputTokens).toEqual({ total: 30, text: 20, reasoning: 10 });
  });

  it("coalesces multiple turnUsage updates before a pause and resets counters on the next turn", async () => {
    const turnUsageUpdate = (used: number, turnUsage: Record<string, unknown>) => ({
      method: "session/update",
      params: {
        sessionId: "s1",
        update: { sessionUpdate: "usage_update", used, size: 1048576, _meta: { antigravity: { turnUsage } } },
      },
    });
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [
          turnUsageUpdate(3000, { inputTokens: 2900, cachedReadTokens: 0, outputTokens: 100, thoughtTokens: 40 }),
          turnUsageUpdate(3500, { inputTokens: 3400, cachedReadTokens: 2800, outputTokens: 150, thoughtTokens: 60 }),
        ],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        rounds: [
          {
            notify: [
              turnUsageUpdate(3600, { inputTokens: 3800, cachedReadTokens: 6000, outputTokens: 180, thoughtTokens: 70 }),
              chunk("first"),
            ],
          },
        ],
        reply: {
          stopReason: "end_turn",
          usage: { inputTokens: 3800, cachedReadTokens: 6000, outputTokens: 180, thoughtTokens: 70 },
        },
      },
      {
        expect: "session/prompt",
        notify: [
          turnUsageUpdate(4000, { inputTokens: 800, cachedReadTokens: 3150, outputTokens: 50, thoughtTokens: 10 }),
        ],
        callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" },
        rounds: [
          {
            notify: [
              turnUsageUpdate(4100, { inputTokens: 1100, cachedReadTokens: 6950, outputTokens: 75, thoughtTokens: 15 }),
              chunk("second"),
            ],
          },
        ],
        reply: {
          stopReason: "end_turn",
          usage: { inputTokens: 1100, cachedReadTokens: 6950, outputTokens: 75, thoughtTokens: 15 },
        },
      },
    ]);

    const t1a = [user("read a")];
    const f1a = finishOf(await run(h, opts(t1a, { tools: [READ_TOOL] })));
    expect(f1a.usage.inputTokens).toEqual({ total: 6200, noCache: 3400, cacheRead: 2800, cacheWrite: undefined });
    expect(f1a.usage.outputTokens).toEqual({ total: 150, text: 90, reasoning: 60 });

    const t1b = [...t1a, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const f1b = finishOf(await run(h, opts(t1b, { tools: [READ_TOOL] })));
    expect(f1b.usage.inputTokens).toEqual({ total: 3600, noCache: 400, cacheRead: 3200, cacheWrite: undefined });
    expect(f1b.usage.outputTokens).toEqual({ total: 30, text: 20, reasoning: 10 });

    const t2a = [
      ...t1b,
      { role: "assistant" as const, content: [{ type: "text" as const, text: "first" }] },
      user("read b"),
    ];
    const f2a = finishOf(await run(h, opts(t2a, { tools: [READ_TOOL] })));
    expect(f2a.usage.inputTokens).toEqual({ total: 3950, noCache: 800, cacheRead: 3150, cacheWrite: undefined });
    expect(f2a.usage.outputTokens).toEqual({ total: 50, text: 40, reasoning: 10 });

    const t2b = [...t2a, assistantCall("t2", { path: "b" }), toolResult("t2", "B")];
    const f2b = finishOf(await run(h, opts(t2b, { tools: [READ_TOOL] })));
    expect(f2b.usage.inputTokens).toEqual({ total: 4100, noCache: 300, cacheRead: 3800, cacheWrite: undefined });
    expect(f2b.usage.outputTokens).toEqual({ total: 25, text: 20, reasoning: 5 });
  });

  it("ignores invalid turnUsage metadata and clamps regressive deltas to zero", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [
          {
            method: "session/update",
            params: {
              sessionId: "s1",
              update: {
                sessionUpdate: "usage_update",
                used: 4321,
                size: 1048576,
                _meta: { antigravity: { turnUsage: { inputTokens: "bad", outputTokens: -5 } } },
              },
            },
          },
        ],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        rounds: [
          {
            notify: [
              {
                method: "session/update",
                params: {
                  sessionId: "s1",
                  update: {
                    sessionUpdate: "usage_update",
                    used: 5000,
                    size: 1048576,
                    _meta: {
                      antigravity: {
                        turnUsage: {
                          inputTokens: 1000,
                          cachedReadTokens: 0,
                          cachedWriteTokens: 20,
                          outputTokens: 60,
                          thoughtTokens: 25,
                        },
                      },
                    },
                  },
                },
              },
            ],
            callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" },
          },
          { notify: [chunk("done")] },
        ],
        reply: {
          stopReason: "end_turn",
          usage: {
            inputTokens: 500,
            cachedReadTokens: 0,
            cachedWriteTokens: 10,
            outputTokens: 40,
            thoughtTokens: 10,
          },
        },
      },
    ]);
    const h1 = [user("read a and b")];
    const s1 = finishOf(await run(h, opts(h1, { tools: [READ_TOOL] })));
    expect(s1.usage.inputTokens).toEqual({ total: 4321, noCache: 4321, cacheRead: undefined, cacheWrite: undefined });
    expect(s1.usage.outputTokens.total).toBeUndefined();

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "A")];
    const s2 = finishOf(await run(h, opts(h2, { tools: [READ_TOOL] })));
    expect(s2.usage.inputTokens).toEqual({ total: 20, noCache: 0, cacheRead: 0, cacheWrite: 20 });
    expect(s2.usage.outputTokens).toEqual({ total: 60, text: 35, reasoning: 25 });

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "B")];
    const s3 = finishOf(await run(h, opts(h3, { tools: [READ_TOOL] })));
    expect(s3.usage.inputTokens).toEqual({ total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 });
    expect(s3.usage.outputTokens).toEqual({ total: 0, text: 0, reasoning: 0 });
  });

  it("bridge_tool_round_trip", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("done")],
        reply: END,
      },
    ]);
    const history = [user("read a")];
    const first = await run(h, opts(history, { tools: [READ_TOOL] }));
    const call = first.find((p) => p.type === "tool-call") as any;
    expect(call).toEqual({ type: "tool-call", toolCallId: "t1", toolName: "read", input: '{"path":"a"}' });
    expect(call.providerExecuted).toBeUndefined();
    const f1 = finishOf(first);
    expect(f1.finishReason.unified).toBe("tool-calls");
    expect(f1.usage.inputTokens.total).toBeUndefined();
    expect(f1.usage.outputTokens.total).toBeUndefined();
    await waitFor(() => permissionReplies(h).length === 1);
    expect(permissionReplies(h)).toEqual([{ outcome: "selected", optionId: "allow" }]);

    const second = await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    expect(bridgeTexts(h)).toEqual(["file A"]);
    expect(second.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["done"]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.recv("session/prompt")).toHaveLength(1);
    expect((await h.deps.store.get("ses-1"))!.messageHashes).toHaveLength(3);
  });

  it("emits concurrent bridge calls in one step and resolves them in issue order", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcps: [
          { tool: "read", args: { path: "a" }, toolCallId: "t1" },
          { tool: "read", args: { path: "b" }, toolCallId: "t2" },
        ],
        notifyAfter: [chunk("done")],
        reply: END,
      },
    ]);
    const first = await run(h, opts([user("read both")], { tools: [READ_TOOL] }));
    expect(first.filter((p) => p.type === "tool-call").map((p: any) => p.toolCallId)).toEqual(["t1", "t2"]);
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");

    const live = h.deps.pool.get("ses-1")!;
    const resolve = vi.spyOn(live.pending, "resolve");
    const second = await run(
      h,
      opts(
        [
          user("read both"),
          {
            role: "assistant",
            content: [
              { type: "tool-call", toolCallId: "t1", toolName: "read", input: { path: "a" } },
              { type: "tool-call", toolCallId: "t2", toolName: "read", input: { path: "b" } },
            ],
          },
          {
            role: "tool",
            content: [
              { type: "tool-result", toolCallId: "t2", toolName: "read", output: { type: "text", value: "B" } },
              { type: "tool-result", toolCallId: "t1", toolName: "read", output: { type: "text", value: "A" } },
            ],
          },
        ],
        { tools: [READ_TOOL] },
      ),
    );
    expect(resolve.mock.calls.map((c) => c[0])).toEqual(["t1", "t2"]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(bridgeTexts(h).sort()).toEqual(["A", "B"]);
  });

  it("late_result_prepended", async () => {
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        { expect: "session/prompt", callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" }, reply: END },
        { expect: "session/prompt", notify: [chunk("thanks")], reply: END },
      ],
      { deps: { softTimeoutMs: 20 } },
    );
    const history = [user("read a")];
    const first = await run(h, opts(history, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    await waitFor(() => bridgeTexts(h)[0] === STILL_RUNNING_TEXT);

    const second = await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "late A")], { tools: [READ_TOOL] }),
    );
    expect(finishOf(second).finishReason.unified).toBe("stop");
    const prompts = promptTexts(h);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]![0]).toBe('<tool-result id="t1">\nlate A\n</tool-result>');
    expect((await h.deps.store.get("ses-1"))!.interrupted).toBe(false);
  });

  it("uses distinct part ids when a follow-up turn runs after draining a resumed turn", async () => {
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        {
          expect: "session/prompt",
          callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
          notifyAfter: [chunk("thinking...", "agent_thought_chunk"), chunk("waiting")],
          reply: END,
        },
        {
          expect: "session/prompt",
          notify: [chunk("next thought", "agent_thought_chunk"), chunk("thanks")],
          reply: END,
        },
      ],
      { deps: { softTimeoutMs: 20 } },
    );
    const history = [user("read a")];
    const first = await run(h, opts(history, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    await waitFor(() => bridgeTexts(h)[0] === STILL_RUNNING_TEXT);

    const second = await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "late A")], { tools: [READ_TOOL] }),
    );
    expect(finishOf(second).finishReason.unified).toBe("stop");
    const startIds = second
      .filter((p) => p.type === "text-start" || p.type === "reasoning-start")
      .map((p: any) => p.id);
    expect(startIds).toHaveLength(4);
    expect(new Set(startIds).size).toBe(startIds.length);
  });

  it("late tool-result images reach agy as image blocks", async () => {
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        { expect: "session/prompt", callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" }, reply: END },
        PROMPT_OK,
      ],
      { deps: { softTimeoutMs: 20 } },
    );
    const history = [user("read a")];
    await run(h, opts(history, { tools: [READ_TOOL] }));
    await waitFor(() => bridgeTexts(h)[0] === STILL_RUNNING_TEXT);
    const imageResult: LanguageModelV3Message = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "t1",
          toolName: "read",
          output: { type: "content", value: [{ type: "text", text: "pic" }, { type: "image-data", data: "AAA", mediaType: "image/png" }] },
        },
      ],
    };
    await run(h, opts([...history, assistantCall("t1", { path: "a" }), imageResult], { tools: [READ_TOOL] }));
    const blocks = h.recv("session/prompt")[1]!.message.params.prompt;
    expect(blocks.slice(0, 2)).toEqual([
      { type: "text", text: '<tool-result id="t1">\npic\n</tool-result>' },
      { type: "image", data: "AAA", mimeType: "image/png" },
    ]);
  });

  it("bridge_not_connected_is_error", async () => {
    const h = harness([INIT, AUTH, NEW], { env: { FAKE_ACP_SKIP_BRIDGE: "1" }, deps: { bridgeConnectTimeoutMs: 50 } });
    const parts = await run(h, opts([user("hi")], { tools: [READ_TOOL] }));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toBe(BRIDGE_NOT_CONNECTED_TEXT);
    expect(h.recv("session/prompt")).toHaveLength(0);
    expect(h.deps.pool.get("ses-1")).toBeUndefined();
    await waitFor(() => h.entries().length > 0);
  });

  it("reports agy's 429 give-up text as one rate_limited APICallError", async () => {
    const retry = "\n⚠ API error (attempt 1): RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n";
    const final = "\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n";
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk(retry), chunk(final)], reply: END }]);
    const parts = await run(h, opts([user("hi")]));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    const err = errors[0].error;
    expect(APICallError.isInstance(err)).toBe(true);
    expect(err.statusCode).toBe(429);
    expect(err.isRetryable).toBe(false);
    expect(err.cause).toBeInstanceOf(AgyAcpError);
    expect(err.cause.code).toBe("rate_limited");
    expect(JSON.parse(err.responseBody).error.code).toBe("rate_limit_exceeded");
    expect(err.message).toContain("RESOURCE_EXHAUSTED (code 429)");
    expect(err.message).toContain("agy already retried");
    expect(parts.filter((p: any) => p.type === "text-delta")).toHaveLength(0);
    expect(finishOf(parts)).toBeUndefined();
    expect((await h.deps.store.get("ses-1"))?.interrupted).toBe(true);
  });

  it.each([
    ["\n⚠ 5-hour usage limit reached\n", "agy reported 5-hour usage limit reached. Wait for the quota to reset or switch model."],
    ["\n⚠ third-party quota reached\n", "agy reported third-party quota reached. Wait for the quota to reset or switch model."],
    [
      "\n⚠ NON_RETRYABLE_QUOTA_EXCEEDED: quota exhausted\n",
      "agy reported NON_RETRYABLE_QUOTA_EXCEEDED: quota exhausted. Wait for the quota to reset or switch model.",
    ],
  ])("reports non-retryable quota warning %j as quota_exceeded APICallError without claiming a retry", async (final, expected) => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk(final)], reply: END }]);
    const parts = await run(h, opts([user("hi")]));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    const err = errors[0].error;
    expect(APICallError.isInstance(err)).toBe(true);
    expect(err.statusCode).toBe(429);
    expect(err.isRetryable).toBe(false);
    expect(err.cause).toBeInstanceOf(AgyAcpError);
    expect(err.cause.code).toBe("rate_limited");
    expect(JSON.parse(err.responseBody).error.code).toBe("quota_exceeded");
    expect(err.message).toBe(expected);
    expect(parts.filter((p: any) => p.type === "text-delta")).toHaveLength(0);
    expect(finishOf(parts)).toBeUndefined();
    expect((await h.deps.store.get("ses-1"))?.interrupted).toBe(true);
  });

  it("attaches retry-after header and local reset time for quota warnings with ISO UTC timestamp", async () => {
    const nowMs = Date.parse("2026-12-21T22:00:00Z");
    const final = "\n⚠ 5-hour usage limit reached. Resets at 2026-12-21T23:30:00Z\n";
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk(final)], reply: END }], {
      deps: { now: () => nowMs },
    });
    const parts = await run(h, opts([user("hi")]));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    const err = errors[0].error;
    expect(APICallError.isInstance(err)).toBe(true);
    expect(err.statusCode).toBe(429);
    expect(err.responseHeaders).toEqual({ "retry-after": "5400" });
    expect(err.message).toContain("(resets ");
    expect(err.cause).toBeInstanceOf(AgyAcpError);
    expect(err.cause.code).toBe("rate_limited");
    expect(JSON.parse(err.responseBody).error.code).toBe("quota_exceeded");
  });

  it("emits APICallError 401 for auth_required and 400 for invalid_prompt", async () => {
    const hAuth = harness([INIT, { expect: "authenticate", error: { code: -32000, message: "Authentication required" } }]);
    const authParts = await run(hAuth, opts([user("hi")]));
    const authErr = errorsOf(authParts)[0]?.error;
    expect(APICallError.isInstance(authErr)).toBe(true);
    expect(authErr.statusCode).toBe(401);
    expect(authErr.isRetryable).toBe(false);
    expect(authErr.cause).toBeInstanceOf(AgyAcpError);
    expect(authErr.cause.code).toBe("auth_required");

    const hPrompt = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", error: { code: -32602, message: "Invalid prompt: exceeds token limit" } },
    ]);
    const promptParts = await run(hPrompt, opts([user("hi")]));
    const promptErr = errorsOf(promptParts)[0]?.error;
    expect(APICallError.isInstance(promptErr)).toBe(true);
    expect(promptErr.statusCode).toBe(400);
    expect(promptErr.isRetryable).toBe(false);
    expect(promptErr.cause).toBeInstanceOf(AgyAcpError);
    expect(promptErr.cause.code).toBe("invalid_prompt");
    expect(JSON.parse(promptErr.responseBody).error.code).toBe("context_length_exceeded");
  });

  it("plugin_install_failure_is_error", async () => {
    const h = harness([INIT, AUTH, NEW], {
      deps: { ensurePlugin: vi.fn(async () => Promise.reject(new Error("install failed"))) },
    });
    const parts = await run(h, opts([user("hi")]));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toContain("install failed");
    expect(errors[0].error.code).toBe("plugin_install");
    expect(h.starts()).toHaveLength(0);
  });

  it("abort_while_tool_pending", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        reply: { stopReason: "cancelled" },
      },
      PROMPT_OK,
    ]);
    const ac = new AbortController();
    const history = [user("read a")];
    const first = await run(h, opts(history, { tools: [READ_TOOL], abortSignal: ac.signal }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    ac.abort();
    await waitFor(() => h.recv("session/cancel").length === 1);
    await waitFor(() => bridgeTexts(h)[0] === CANCELLED_TEXT);
    const record = await waitForRecord(h, (r) => r?.interrupted === true);
    expect(record.interrupted).toBe(true);

    const second = await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "A"), user("again")], { tools: [READ_TOOL] }),
    );
    expect(finishOf(second).finishReason.unified).toBe("stop");
    const prompts = promptTexts(h);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]![0]).toContain("<conversation-checkpoint>");
    expect(prompts[1]![0]).toContain("again");
    expect((await h.deps.store.get("ses-1"))!.interrupted).toBe(false);
  });

  it("cancels parked turn instead of resolving pending MCP call when toolAborted is true", async () => {
    const abortedToolResult = (id: string, value: string): LanguageModelV3Message => ({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName: "read",
          output: { type: "text", value },
          providerOptions: { [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: true } },
        } as any,
      ],
    });

    // Subcase 1: aborted tool result alone (no trailing user message).
    const claims = trackClaims();
    const h1 = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        reply: { stopReason: "cancelled" },
      },
      PROMPT_OK,
    ]);
    const hist1 = [user("read a")];
    const first1 = await run(h1, opts(hist1, { tools: [READ_TOOL] }));
    expect(finishOf(first1).finishReason.unified).toBe("tool-calls");
    const live1 = h1.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live1.pending) >= 1);
    const resolve1 = vi.spyOn(live1.pending, "resolve");

    const second1 = await run(
      h1,
      opts([...hist1, assistantCall("t1", { path: "a" }), abortedToolResult("t1", "Tool execution aborted")], {
        tools: [READ_TOOL],
      }),
    );
    expect(resolve1).not.toHaveBeenCalled();
    expect(h1.recv("session/cancel")).toHaveLength(1);
    expect(bridgeTexts(h1)).toEqual([CANCELLED_TEXT]);
    expect(finishOf(second1).finishReason.unified).toBe("stop");
    expect(second1.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["ok"]);
    const prompts1 = promptTexts(h1);
    expect(prompts1).toHaveLength(2);
    expect(prompts1[1]).toHaveLength(1);
    expect(prompts1[1]![0]).toContain("<conversation-checkpoint>");
    expect(prompts1[1]![0]).toContain("Tool execution aborted");

    // Subcase 2: aborted tool result followed by a new user message.
    const h2 = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" },
        reply: { stopReason: "cancelled" },
      },
      PROMPT_OK,
    ]);
    const hist2 = [user("read b")];
    const first2 = await run(h2, opts(hist2, { tools: [READ_TOOL] }));
    expect(finishOf(first2).finishReason.unified).toBe("tool-calls");
    const live2 = h2.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live2.pending) >= 1);
    const resolve2 = vi.spyOn(live2.pending, "resolve");

    const second2 = await run(
      h2,
      opts(
        [
          ...hist2,
          assistantCall("t2", { path: "b" }),
          abortedToolResult("t2", "Tool execution aborted"),
          user("skip that file"),
        ],
        { tools: [READ_TOOL] },
      ),
    );
    expect(resolve2).not.toHaveBeenCalled();
    expect(h2.recv("session/cancel")).toHaveLength(1);
    expect(bridgeTexts(h2)).toEqual([CANCELLED_TEXT]);
    expect(finishOf(second2).finishReason.unified).toBe("stop");
    expect(second2.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["ok"]);
    const prompts2 = promptTexts(h2);
    expect(prompts2).toHaveLength(2);
    expect(prompts2[1]).toHaveLength(2);
    expect(prompts2[1]![0]).toContain("<conversation-checkpoint>");
    expect(prompts2[1]![0]).toContain("Tool execution aborted");
    expect(prompts2[1]![1]).toBe("skip that file");
  });

  it("aborts mid-stream with an error part", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", notify: [chunk("partial")], delayMs: 0, reply: undefined },
      { expect: "session/cancel", reply: undefined },
    ]);
    const ac = new AbortController();
    const { stream } = await h.model.doStream(opts([user("go")], { abortSignal: ac.signal }));
    const reader = stream.getReader();
    const parts: LanguageModelV3StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      if (value.type === "text-delta") ac.abort(new Error("stop now"));
    }
    expect(errorsOf(parts)).toHaveLength(1);
    expect(errorsOf(parts)[0].error.message).toBe("stop now");
    await waitFor(() => h.recv("session/cancel").length === 1);
    expect((await h.deps.store.get("ses-1"))!.interrupted).toBe(true);
  });

  it("errors immediately when the signal is already aborted", async () => {
    const h = harness([INIT, AUTH, NEW]);
    const ac = new AbortController();
    ac.abort();
    const parts = await run(h, opts([user("go")], { abortSignal: ac.signal }));
    expect(errorsOf(parts)).toHaveLength(1);
    expect(h.recv("session/prompt")).toHaveLength(0);
  });

  it("cancels_turn_on_unlisted_builtin and permission_rejects_builtin", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", toolCall: { name: "run_command", toolCallId: "r1", rawInput: { cmd: "ls" } }, reply: END },
    ]);
    const parts = await run(h, opts([user("ls")], { tools: [READ_TOOL] }));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toContain("run_command");
    expect(parts.some((p) => p.type === "tool-call")).toBe(false);
    await waitFor(() => h.recv("session/cancel").length === 1);
    await waitFor(() => permissionReplies(h).length === 1);
    expect(permissionReplies(h)).toEqual([{ outcome: "selected", optionId: "deny" }]);
    expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("run_command"));
    expect((await h.deps.store.get("ses-1"))!.interrupted).toBe(true);
  });

  it("cancels a stale read_file call and points the model at OpenCode read", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", toolCall: { name: "read_file", toolCallId: "rf1", rawInput: { Path: ".env" } }, reply: END },
    ]);
    const parts = await run(h, opts([user("read .env")], { tools: [READ_TOOL] }));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toContain("read_file");
    expect(errors[0].error.message).toContain("use the OpenCode read tool through call_mcp_tool");
    expect(parts.some((p) => p.type === "tool-call")).toBe(false);
    await waitFor(() => h.recv("session/cancel").length === 1);
  });

  it("permission_rejects_foreign_server", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "search", serverName: "lean-ctx_server", args: { q: "x" }, toolCallId: "f1" },
        notifyAfter: [chunk("could not")],
        reply: END,
      },
    ]);
    const parts = await run(h, opts([user("search")], { tools: [READ_TOOL] }));
    expect(permissionReplies(h)).toEqual([{ outcome: "selected", optionId: "deny" }]);
    const calls = parts.filter((p) => p.type === "tool-call") as any[];
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ toolName: "lean-ctx_server/search", providerExecuted: true });
    const result = parts.find((p) => p.type === "tool-result") as any;
    expect(result).toMatchObject({ toolCallId: "f1", isError: true });
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("call_mcp_tool"));
  });

  it("shows allowed built-ins as provider-executed calls", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        toolCall: { name: "manage_task", toolCallId: "b1", rawInput: { action: "list" }, output: "contents" },
        reply: END,
      },
    ]);
    const parts = await run(h, opts([user("read")]));
    expect(parts.find((p) => p.type === "tool-call")).toMatchObject({ toolName: "manage_task", providerExecuted: true });
    expect(parts.find((p) => p.type === "tool-result")).toMatchObject({ toolCallId: "b1", result: "contents" });
    expect(finishOf(parts).finishReason.unified).toBe("stop");
  });

  it("crash_mid_turn_then_recovers", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("par")], stderr: "segfault", exit: 1 }]);
    const parts = await run(h, opts([user("go")]));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toContain("segfault");
    expect(errors[0].error.code).toBe("crash");
    expect(h.deps.pool.get("ses-1")).toBeUndefined();
    expect((await h.deps.store.get("ses-1"))!.interrupted).toBe(true);

    writeFileSync(
      path.join(h.dir, "scenario.json"),
      JSON.stringify([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("ok")], reply: END }]),
    );
    const second = await run(h, opts([user("go"), { role: "assistant", content: [{ type: "text", text: "par" }] }, user("retry")]));
    expect(finishOf(second).finishReason.unified).toBe("stop");
    const starts = h.starts();
    expect(starts).toHaveLength(2);
    expect(starts[0].env.AGY_ACP_BRIDGE_URL).not.toBe(starts[1].env.AGY_ACP_BRIDGE_URL);
    const prompts = promptTexts(h);
    expect(prompts[1]![0]).toContain("<conversation-checkpoint>");
    expect(prompts[1]![1]).toBe("retry");
  });

  it("concurrent_sessions_isolated", async () => {
    const pool = new AgyProcessPool<LiveSession>();
    const store = new SessionStore(path.join(mkdtempSync(path.join(os.tmpdir(), "agy-lm-store-")), "s.json"));
    const steps = (text: string) => [
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk(text)],
        reply: END,
      },
    ];
    const a = harness(steps("from A"), { pool, store });
    const b = harness(steps("from B"), { pool, store });
    const [pa, pb] = await Promise.all([
      run(a, opts([user("A asks")], { tools: [READ_TOOL] }, "ses-A")),
      run(b, opts([user("B asks")], { tools: [READ_TOOL] }, "ses-B")),
    ]);
    expect(finishOf(pa).finishReason.unified).toBe("tool-calls");
    expect(finishOf(pb).finishReason.unified).toBe("tool-calls");
    expect(a.starts()[0].env.AGY_ACP_BRIDGE_URL).not.toBe(b.starts()[0].env.AGY_ACP_BRIDGE_URL);
    expect(promptTexts(a)).toEqual([["A asks"]]);
    expect(promptTexts(b)).toEqual([["B asks"]]);

    const resolvedA = await run(
      a,
      opts([user("A asks"), assistantCall("t1", { path: "a" }), toolResult("t1", "result A")], { tools: [READ_TOOL] }, "ses-A"),
    );
    expect(resolvedA.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["from A"]);
    expect(bridgeTexts(a)).toEqual(["result A"]);
    expect(bridgeTexts(b)).toEqual([]);
    expect(pool.get("ses-B")!.pending.size).toBe(1);

    const resolvedB = await run(
      b,
      opts([user("B asks"), assistantCall("t1", { path: "a" }), toolResult("t1", "result B")], { tools: [READ_TOOL] }, "ses-B"),
    );
    expect(resolvedB.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["from B"]);
    expect(bridgeTexts(b)).toEqual(["result B"]);
  });

  it("api_key_env", async () => {
    const h = harness([INIT, { expect: "authenticate", reply: {} }, NEW, PROMPT_OK], {
      env: { GOOGLE_API_KEY: "g" },
      deps: { auth: async () => ({ method: "gemini-api-key", apiKey: "k", identity: "key:c1" }) },
    });
    await run(h, opts([user("hi")]));
    const env = h.starts()[0].env;
    expect(env.GEMINI_API_KEY).toBe("set");
    expect(env.GOOGLE_API_KEY).toBe("unset");
    expect(h.recv("authenticate")[0].message.params).toEqual({ methodId: "gemini-api-key" });
  });

  it("selects the model and ignores a tier option", async () => {
    const onModels = vi.fn();
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        { expect: "session/set_model", reply: {} },
        PROMPT_OK,
      ],
      { modelId: "claude-sonnet-4-6", deps: { onModels } },
    );
    await run(h, opts([user("hi")], { providerOptions: { "google-agy-acp": { tier: "low" } } }));
    expect(h.recv("session/set_model")[0].message.params).toEqual({ sessionId: "s1", modelId: "claude-sonnet-4-6" });
    expect(h.recv("session/set_config_option")).toHaveLength(0);
    expect(onModels).toHaveBeenCalledWith(MODELS);
  });

  it("no_session_header_uses_side_pool_without_bridge", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("Title")], reply: END }, CLOSE]);
    const parts = await run(h, opts([system("Generate a title"), user("hello")], { tools: [READ_TOOL] }, ""));
    expect(errorsOf(parts)).toHaveLength(0);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    const start = h.starts()[0];
    expect(start.argv).toEqual([...AGY_SIDE_SPAWN_ARGS]);
    expect(start.env.AGY_ACP_BRIDGE_URL).toBe("unset");
    expect(start.env.AGY_ACP_BRIDGE_TOKEN).toBe("unset");
    expect(h.bridge("tools/list")).toHaveLength(0);
    expect(h.bridge("tools/call")).toHaveLength(0);
    const warm = h.deps.pool.get(SIDE_POOL_KEY);
    expect(warm).toBeDefined();
    expect(warm!.bridge).toBeUndefined();
    expect(warm!.agySessionId).toBeUndefined();
    expect(h.recv("session/new")).toHaveLength(1);
    expect(h.recv("session/close")).toHaveLength(1);
    expect(existsSync(path.join(h.dir, "sessions.json"))).toBe(false);
    const append = h.recv("session/new")[0].message.params._meta.antigravity.systemPrompt.append;
    expect(append.startsWith("Generate a title\n\n")).toBe(true);
    expect(append).toContain(SIDE_CALL_SYSTEM_TEXT);
  });

  it("title_kind_uses_side_pool_even_with_session_header", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("Title")], reply: END }, CLOSE]);
    const parts = await run(
      h,
      opts([system("Generate a title"), user("hello")], {
        tools: [READ_TOOL],
        headers: { "X-OpenCode-Session-Id": "ses-1", "X-OpenCode-Request-Kind": "title" },
      }),
    );
    expect(errorsOf(parts)).toHaveLength(0);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    const start = h.starts()[0];
    expect(start.argv).toEqual([...AGY_SIDE_SPAWN_ARGS]);
    expect(start.env.AGY_ACP_BRIDGE_URL).toBe("unset");
    expect(start.env.AGY_ACP_BRIDGE_TOKEN).toBe("unset");
    expect(h.bridge("tools/list")).toHaveLength(0);
    expect(h.bridge("tools/call")).toHaveLength(0);
    expect(h.deps.pool.get(SIDE_POOL_KEY)?.bridge).toBeUndefined();
    expect(h.recv("session/new")).toHaveLength(1);
    expect(h.recv("session/close")).toHaveLength(1);
    expect(existsSync(path.join(h.dir, "sessions.json"))).toBe(false);
  });

  const THINK_ONLY = { expect: "session/prompt", notify: [chunk("hmm", "agent_thought_chunk")], reply: END };
  const SIDE = (kind: string) => ({ headers: { "X-OpenCode-Session-Id": "ses-1", "X-OpenCode-Request-Kind": kind } });
  const textOf = (parts: LanguageModelV3StreamPart[]) =>
    parts
      .filter((p) => p.type === "text-delta")
      .map((p: any) => p.delta)
      .join("");

  it("retries a side call once on the same warm process when agy answers with thinking only", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      THINK_ONLY,
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("Title", "agent_message_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    const parts = await run(h, opts([system("Generate a title"), user("hello")], SIDE("title")));
    expect(errorsOf(parts)).toHaveLength(0);
    expect(textOf(parts)).toBe("Title");
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(2);
    expect(h.recv("session/close")).toHaveLength(2);
    expect(h.recv("session/close").map((e) => e.message.params.sessionId)).toEqual(["s1", "s2"]);
  });

  it("reports an empty reply when a side call answers with thinking only twice on the warm process", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      THINK_ONLY,
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("hmm", "agent_thought_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    const parts = await run(h, opts([system("Summarize"), user("hello")], SIDE("compaction")));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.code).toBe("empty_reply");
    expect(finishOf(parts)).toBeUndefined();
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(2);
    expect(h.recv("session/close")).toHaveLength(2);
  });

  it("reports an empty reply when a primary turn ends with thinking only", async () => {
    const h = harness([INIT, AUTH, NEW, THINK_ONLY]);
    const parts = await run(h, opts([user("hello")]));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.code).toBe("empty_reply");
    expect(finishOf(parts)).toBeUndefined();
    expect(h.starts()).toHaveLength(1);
    expect((await h.deps.store.get("ses-1"))?.interrupted).toBe(true);
  });

  const toolUpdate = (update: Record<string, unknown>) => ({
    method: "session/update",
    params: { sessionId: "s1", update },
  });
  const DENIED_BATCH = {
    expect: "session/prompt",
    notify: [
      toolUpdate({ sessionUpdate: "tool_call", toolCallId: "r1", name: "list_resources", rawInput: { Path: "/x/a.md" } }),
      toolUpdate({ sessionUpdate: "tool_call_update", toolCallId: "r1", status: "failed", rawOutput: "user denied permission" }),
      toolUpdate({ sessionUpdate: "tool_call", toolCallId: "r2", name: "list_resources", status: "failed", rawInput: { Path: "/x/b.md" } }),
    ],
    reply: END,
  };

  it("continues once in the same step when agy ends the turn after a denied built-in batch", async () => {
    const h = harness([INIT, AUTH, NEW, DENIED_BATCH, PROMPT_OK]);
    const parts = await run(h, opts([user("hello")]));
    expect(errorsOf(parts)).toHaveLength(0);
    expect(textOf(parts)).toBe("ok");
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    const prompts = h.recv("session/prompt");
    expect(prompts).toHaveLength(2);
    const nudge = JSON.stringify(prompts[1].message.params.prompt);
    expect(nudge).toContain("list_resources");
    expect(nudge).toContain("use the OpenCode read tool through call_mcp_tool");
    expect(nudge).not.toContain("only works inside the workspace");
    const results = parts.filter((p) => p.type === "tool-result") as any[];
    expect(results.map((r) => r.toolCallId)).toEqual(["r1", "r2"]);
  });

  it("continues only once per step", async () => {
    const again = {
      ...DENIED_BATCH,
      notify: [toolUpdate({ sessionUpdate: "tool_call", toolCallId: "r3", name: "list_resources", status: "failed" })],
    };
    const h = harness([INIT, AUTH, NEW, DENIED_BATCH, again]);
    const parts = await run(h, opts([user("hello")]));
    expect(h.recv("session/prompt")).toHaveLength(2);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
  });

  it("continues once when a resumed turn ends after a denied built-in batch", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: DENIED_BATCH.notify,
        reply: END,
      },
      PROMPT_OK,
    ]);
    const history = [user("read a")];
    await run(h, opts(history, { tools: [READ_TOOL] }));
    const second = await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("ok");
    expect(finishOf(second).finishReason.unified).toBe("stop");
    const prompts = h.recv("session/prompt");
    expect(prompts).toHaveLength(2);
    expect(JSON.stringify(prompts[1].message.params.prompt)).toContain("OpenCode read tool");
  });

  it("does not continue when agy answered after the failed call", async () => {
    const h = harness([INIT, AUTH, NEW, { ...DENIED_BATCH, notify: [...DENIED_BATCH.notify, chunk("cannot read it")] }]);
    const parts = await run(h, opts([user("hello")]));
    expect(h.recv("session/prompt")).toHaveLength(1);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
  });

  it("reports an empty reply when a post-tool resumed turn ends with thinking only", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("hmm", "agent_thought_chunk")],
        reply: END,
      },
    ]);
    const history = [user("read a")];
    const first = await run(h, opts(history, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");

    const second = await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    const errors = errorsOf(second);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.code).toBe("empty_reply");
    expect(finishOf(second)).toBeUndefined();
    expect((await h.deps.store.get("ses-1"))?.interrupted).toBe(true);
  });

  it("finishes cleanly without emitting tool calls when agy fails bridge calls before parking them and answers", async () => {
    // agy can advertise bridge tool_call updates and then reject them internally before ever
    // requesting permission or calling the MCP bridge, recovering with a full text answer.
    const bridgeToolCall = (toolCallId: string, pathArg: string) =>
      toolUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        name: "call_mcp_tool",
        title: "MCP Tool read",
        kind: "execute",
        rawInput: {
          ServerName: "opencode-bridge_bridge",
          ToolName: "read",
          Arguments: { path: pathArg },
        },
      });
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [
          bridgeToolCall("t1", "a"),
          bridgeToolCall("t2", "b"),
          chunk("tool validation failed internally, answering directly", "agent_thought_chunk"),
          chunk("Here is the answer without tools."),
        ],
        reply: END,
      },
      PROMPT_OK,
    ]);

    const firstHistory = [user("check a and b")];
    const first = await run(h, opts(firstHistory, { tools: [READ_TOOL] }));

    // OpenCode must not see bogus client-executed tool-calls or a "tool-calls" finish reason,
    // which would cause it to execute the abandoned tools and hit empty_reply on the next step.
    expect(errorsOf(first)).toHaveLength(0);
    expect(first.filter((p) => p.type === "tool-call")).toEqual([]);
    expect(textOf(first)).toBe("Here is the answer without tools.");
    expect(finishOf(first).finishReason.unified).toBe("stop");

    // Unparked bridge calls must be cleaned out of live session state so they cannot leak into later turns.
    const live = h.deps.pool.get("ses-1")!;
    expect(live.turn).toBeUndefined();
    expect(live.pending.size).toBe(0);
    expect(live.callOrder).toEqual([]);
    const record = await h.deps.store.get("ses-1");
    expect(record?.interrupted).toBe(false);
    expect(record?.pendingTurn).toBeUndefined();

    // A follow-up turn continues cleanly on the same agy session.
    const second = await run(
      h,
      opts(
        [
          ...firstHistory,
          { role: "assistant", content: [{ type: "text", text: "Here is the answer without tools." }] },
          user("thanks"),
        ],
        { tools: [READ_TOOL] },
      ),
    );
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("ok");
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.recv("session/prompt")).toHaveLength(2);
  });

  it("unblocks a parallel batch when one bridge call parks and siblings fail before parking", async () => {
    const bridgeToolCall = (toolCallId: string, pathArg: string, status?: string) =>
      toolUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        name: "call_mcp_tool",
        title: "MCP Tool read",
        kind: "execute",
        ...(status ? { status } : {}),
        rawInput: {
          ServerName: "opencode-bridge_bridge",
          ToolName: "read",
          Arguments: { path: pathArg },
        },
      });
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        // Sibling t2 fails via a follow-up tool_call_update; sibling t3 arrives already failed
        // on its initial tool_call with no follow-up update. Neither should stall valid sibling t1.
        notify: [
          bridgeToolCall("t2", "b"),
          toolUpdate({ sessionUpdate: "tool_call_update", toolCallId: "t2", status: "failed" }),
          bridgeToolCall("t3", "c", "failed"),
        ],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("done")],
        reply: END,
      },
    ]);

    const history = [user("read a, b, and c")];
    const first = await run(h, opts(history, { tools: [READ_TOOL] }));
    expect(errorsOf(first)).toHaveLength(0);
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    expect((first.filter((p) => p.type === "tool-call") as any[]).map((p) => p.toolCallId)).toEqual(["t1"]);

    const live = h.deps.pool.get("ses-1")!;
    expect(live.pending.has("t2")).toBe(false);
    expect(live.pending.has("t3")).toBe(false);
    expect(live.callOrder).toEqual(["t1"]);

    const second = await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("done");
    expect(finishOf(second).finishReason.unified).toBe("stop");
  });

  it("preserves advertised issue order when parallel bridge calls park out of order", async () => {
    const bridgeToolCall = (toolCallId: string, pathArg: string) =>
      toolUpdate({
        sessionUpdate: "tool_call",
        toolCallId,
        name: "call_mcp_tool",
        title: "MCP Tool read",
        kind: "execute",
        rawInput: {
          ServerName: "opencode-bridge_bridge",
          ToolName: "read",
          Arguments: { path: pathArg },
        },
      });
    const h = harness([
      INIT,
      AUTH,
      NEW,
      PROMPT_OK,
      {
        expect: "session/prompt",
        notify: [bridgeToolCall("t1", "a"), bridgeToolCall("t2", "b")],
        waitCancel: true,
        reply: { stopReason: "cancelled" },
      },
    ]);
    await run(h, opts([user("warm")], { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;

    const turn = live.startTurn([{ type: "text", text: "parallel" }]);
    await waitFor(() => turn.pendingBridgeParts.size === 2);

    // Claim t2 before t1: t2 must wait behind t1 so OpenCode sees [t1, t2] in advertised order.
    const c2 = live.pending.claim("read", { path: "b" });
    expect(turn.queue).toEqual([]);
    const c1 = live.pending.claim("read", { path: "a" });
    expect(turn.pendingBridgeParts.size).toBe(0);
    expect(
      turn.queue.filter((e) => e.kind === "part" && e.bridgeCallId).map((e) => (e as { bridgeCallId: string }).bridgeCallId),
    ).toEqual(["t1", "t2"]);

    live.cancelTurn();
    await Promise.all([c1, c2, turn.done]);
  });

  it("side-call thinking-only retry via doGenerate uses distinct part ids on the same warm process", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      THINK_ONLY,
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("Title", "agent_message_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    let streamed!: Promise<LanguageModelV3StreamPart[]>;
    const origDoStream = h.model.doStream.bind(h.model);
    vi.spyOn(h.model, "doStream").mockImplementation(async (opt) => {
      const { stream } = await origDoStream(opt);
      const [copy, forGenerate] = stream.tee();
      streamed = collect(copy);
      return { stream: forGenerate };
    });

    const res = await h.model.doGenerate(opts([system("Generate a title"), user("hello")], SIDE("title")));
    const parts = await streamed;
    const startIds = parts
      .filter((p) => p.type === "reasoning-start" || p.type === "text-start")
      .map((p: any) => p.id);

    expect(startIds).toEqual(["reasoning-0", "r1-text-0"]);
    expect(res.content).toEqual([
      { type: "reasoning", text: "hmm" },
      { type: "text", text: "Title" },
    ]);
    expect(res.finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(2);
    expect(h.recv("session/close")).toHaveLength(2);
  });

  it("aborting a side call while LiveSession.create is in flight errors immediately and disposes the late session", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const ensurePlugin = vi.fn(() => gate);
    const h = harness([INIT, AUTH, NEW, PROMPT_OK, CLOSE], {
      deps: { ensurePlugin },
    });
    let lateLive: LiveSession | undefined;
    let disposeDone: Promise<void> | undefined;
    const origDispose = LiveSession.prototype.dispose;
    const disposeSpy = vi.spyOn(LiveSession.prototype, "dispose").mockImplementation(function (this: LiveSession) {
      lateLive = this;
      disposeDone = origDispose.call(this);
      return disposeDone;
    });
    let pending: Promise<LanguageModelV3StreamPart[]> | undefined;
    extraCleanup.push(async () => {
      open();
      try {
        if (pending) await pending;
        if (disposeDone) await disposeDone;
      } finally {
        disposeSpy.mockRestore();
      }
    });

    const ac = new AbortController();
    pending = run(h, opts([user("hello")], { abortSignal: ac.signal }, ""));
    await waitFor(() => ensurePlugin.mock.calls.length === 1);
    ac.abort(new Error("abort startup"));

    const raced = await Promise.race([
      pending.then((parts) => ({ kind: "settled" as const, parts })),
      new Promise<{ kind: "hung" }>((resolve) => setTimeout(() => resolve({ kind: "hung" }), 100)),
    ]);
    expect(raced.kind).toBe("settled");
    if (raced.kind !== "settled") return;
    expect(errorsOf(raced.parts).map((e) => e.error.message)).toEqual(["abort startup"]);
    expect(finishOf(raced.parts)).toBeUndefined();

    open();
    await waitFor(() => disposeSpy.mock.calls.length === 1);
    await disposeDone!;
    expect(lateLive!.dead).toBe(true);
    expect(lateLive!.bridge).toBeUndefined();
    expect(h.deps.pool.get(SIDE_POOL_KEY)).toBeUndefined();
    expect(h.recv("session/prompt")).toHaveLength(0);
  });

  it("swallows a rejection when late side-call disposal fails after abort", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const ensurePlugin = vi.fn(() => gate);
    const h = harness([INIT, AUTH, NEW, PROMPT_OK, CLOSE], {
      deps: { ensurePlugin },
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    let disposeAttempted!: () => void;
    const disposeSeen = new Promise<void>((resolve) => {
      disposeAttempted = resolve;
    });
    const origDispose = LiveSession.prototype.dispose;
    const disposeSpy = vi.spyOn(LiveSession.prototype, "dispose").mockImplementation(async function (this: LiveSession) {
      await origDispose.call(this);
      disposeAttempted();
      throw new Error("late dispose failed");
    });

    let pending: Promise<LanguageModelV3StreamPart[]> | undefined;
    extraCleanup.push(async () => {
      open();
      try {
        if (pending) await pending;
      } finally {
        disposeSpy.mockRestore();
        process.off("unhandledRejection", onUnhandled);
      }
    });

    const ac = new AbortController();
    pending = run(h, opts([user("hello")], { abortSignal: ac.signal }, ""));
    await waitFor(() => ensurePlugin.mock.calls.length === 1);
    ac.abort(new Error("abort startup"));

    const parts = await pending;
    expect(errorsOf(parts).map((e) => e.error.message)).toEqual(["abort startup"]);

    open();
    await disposeSeen;
    await new Promise((r) => setTimeout(r, 30));
    expect(unhandled).toEqual([]);
    expect(h.deps.pool.get(SIDE_POOL_KEY)).toBeUndefined();
  });

  it("aborting a side call while auth is in flight errors without starting agy", async () => {
    let resolveAuth!: () => void;
    const authGate = new Promise<void>((resolve) => {
      resolveAuth = resolve;
    });
    const auth = vi.fn(async () => {
      await authGate;
      return { method: "oauth-personal" as const, identity: "none" };
    });
    const h = harness([INIT, AUTH, NEW, PROMPT_OK, CLOSE], {
      deps: { auth },
    });
    const ac = new AbortController();
    const pending = run(h, opts([user("hello")], { abortSignal: ac.signal }, ""));
    await waitFor(() => auth.mock.calls.length === 1);
    ac.abort(new Error("abort auth"));
    resolveAuth();
    const parts = await pending;
    expect(errorsOf(parts).map((e) => e.error.message)).toEqual(["abort auth"]);
    expect(finishOf(parts)).toBeUndefined();
    expect(h.starts()).toHaveLength(0);
  });

  it("aborting a side call between retries errors without opening a second session or process", async () => {
    const ac = new AbortController();
    const log = vi.fn((_level: "info" | "warn" | "error", msg: string) => {
      if (msg.includes("retrying once")) ac.abort(new Error("stop retry"));
    });
    const h = harness([INIT, AUTH, NEW, THINK_ONLY, CLOSE], { deps: { log } });
    const parts = await run(h, opts([system("Generate a title"), user("hello")], { ...SIDE("title"), abortSignal: ac.signal }));
    expect(errorsOf(parts).map((e) => e.error.message)).toEqual(["stop retry"]);
    expect(finishOf(parts)).toBeUndefined();
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(1);
    expect(h.recv("session/close")).toHaveLength(1);
  });

  it("replaces the caller system prompt in compaction side calls", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("## Objective")], reply: END }, CLOSE]);
    const parts = await run(h, opts([system("You are an explorer"), user("hello")], SIDE("compaction")));
    expect(errorsOf(parts)).toHaveLength(0);
    const append = h.recv("session/new")[0].message.params._meta.antigravity.systemPrompt.append;
    expect(append).toBe(`${COMPACTION_SYSTEM_TEXT}\n\n${SIDE_CALL_SYSTEM_TEXT}`);
    expect(append).not.toContain("You are an explorer");
  });

  it("keeps the caller system prompt and skips compaction text in title side calls", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("T")], reply: END }, CLOSE]);
    await run(h, opts([system("Generate a title"), user("hello")], SIDE("title")));
    const append = h.recv("session/new")[0].message.params._meta.antigravity.systemPrompt.append;
    expect(append).not.toContain(COMPACTION_SYSTEM_TEXT);
    expect(append).toContain("Generate a title");
    expect(append).toContain(SIDE_CALL_SYSTEM_TEXT);
  });

  it("budgets compaction side-call prompts so the trailing template survives under MAX_PROMPT_BYTES", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("## Objective\nDone")], reply: END }, CLOSE]);
    const template = "<template>\n## Objective\n## Work State\n## Next Move\n</template>";
    const parts = await run(
      h,
      opts(
        [
          system("Huge primary system prompt"),
          user("initial task"),
          assistantCall("c1", { path: "big.log" }),
          toolResult("c1", "x".repeat(250_000)),
          user(template),
        ],
        SIDE("compaction"),
      ),
    );
    expect(errorsOf(parts)).toHaveLength(0);
    const promptBlocks = h.recv("session/prompt")[0].message.params.prompt as Array<{ type: string; text: string }>;
    const totalBytes = promptBlocks.reduce((sum, b, i) => sum + Buffer.byteLength(b.text, "utf8") + (i > 0 ? 2 : 0), 0);
    expect(totalBytes).toBeLessThanOrEqual(MAX_PROMPT_BYTES);
    expect(promptBlocks[promptBlocks.length - 1]).toEqual({ type: "text", text: template });
  });

  it("side calls never start a bridge or send bridge traffic even when tools are passed", async () => {
    const startSpy = vi.spyOn(McpBridge, "start");
    extraCleanup.push(async () => startSpy.mockRestore());
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("Title")], reply: END }, CLOSE], {
      env: { AGY_ACP_BRIDGE_URL: "http://127.0.0.1:9999/mcp", AGY_ACP_BRIDGE_TOKEN: "stale-tok" },
    });
    const parts = await run(
      h,
      opts([system("Generate a title"), user("hello")], {
        tools: [READ_TOOL],
        headers: { "X-OpenCode-Session-Id": "ses-1", "X-OpenCode-Request-Kind": "title" },
      }),
    );
    expect(errorsOf(parts)).toHaveLength(0);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    expect(startSpy).not.toHaveBeenCalled();
    expect(h.starts()[0].argv).toEqual([...AGY_SIDE_SPAWN_ARGS]);
    expect(h.starts()[0].env.AGY_ACP_BRIDGE_URL).toBe("unset");
    expect(h.starts()[0].env.AGY_ACP_BRIDGE_TOKEN).toBe("unset");
    expect(h.bridge("tools/list")).toHaveLength(0);
    expect(h.bridge("tools/call")).toHaveLength(0);
    expect(h.deps.pool.get(SIDE_POOL_KEY)?.bridge).toBeUndefined();
  });

  it("reuses one warm side process across consecutive side calls with model and kind switches", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", notify: [chunk("Title")], reply: END },
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/set_model", reply: {} },
      { expect: "session/prompt", notify: [chunk("## Objective", "agent_message_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    const first = await run(h, opts([system("Generate a title"), user("hello")], SIDE("title")));
    expect(errorsOf(first)).toHaveLength(0);
    expect(textOf(first)).toBe("Title");

    const switched = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (await switched.doStream(opts([system("Primary prompt"), user("summarize")], SIDE("compaction")))).stream,
    );
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("## Objective");
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.starts()[0].argv).toEqual([...AGY_SIDE_SPAWN_ARGS]);
    expect(h.recv("session/new")).toHaveLength(2);
    expect(h.recv("session/close")).toHaveLength(2);
    expect(h.recv("session/set_model")).toHaveLength(1);
    expect(h.recv("session/set_model")[0].message.params).toEqual({ sessionId: "s2", modelId: "claude-sonnet-4-6" });
    const appends = h.recv("session/new").map((e) => e.message.params._meta.antigravity.systemPrompt.append as string);
    expect(appends[0]).toContain("Generate a title");
    expect(appends[0]).not.toContain(COMPACTION_SYSTEM_TEXT);
    expect(appends[1]).toBe(`${COMPACTION_SYSTEM_TEXT}\n\n${SIDE_CALL_SYSTEM_TEXT}`);
  });

  it("replaces the warm side process when auth changes between side calls", async () => {
    let auth: { method: "oauth-personal" | "gemini-api-key"; apiKey?: string; identity: string } = {
      method: "oauth-personal",
      identity: "oauth:1",
    };
    const h = harness(
      {
        runs: [
          [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("First")], reply: END }, CLOSE],
          [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("Second", "agent_message_chunk", "s2")], reply: END }, CLOSE],
        ],
      },
      { deps: { auth: async () => auth } },
    );
    const first = await run(h, opts([user("one")], SIDE("title")));
    expect(textOf(first)).toBe("First");
    const firstWarm = h.deps.pool.get(SIDE_POOL_KEY)!;

    auth = { method: "gemini-api-key", apiKey: "k-new", identity: "key:2" };
    const second = await run(h, opts([user("two")], SIDE("title")));
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("Second");
    expect(h.starts()).toHaveLength(2);
    expect(firstWarm.dead).toBe(true);
    expect(h.starts()[1].env.GEMINI_API_KEY).toBe("set");
    expect(h.starts()[1].env.AGY_ACP_BRIDGE_URL).toBe("unset");
  });

  it("respawns transparently when the warm side process dies between calls", async () => {
    const h = harness({
      runs: [
        [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("One")], reply: END }, CLOSE],
        [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("Two", "agent_message_chunk", "s2")], reply: END }, CLOSE],
      ],
    });
    expect(textOf(await run(h, opts([user("one")], SIDE("title"))))).toBe("One");
    const warm = h.deps.pool.get(SIDE_POOL_KEY)!;
    await warm.proc.dispose();
    await warm.proc.exited;
    expect(warm.dead).toBe(true);

    const second = await run(h, opts([user("two")], SIDE("title")));
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("Two");
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(2);
  });

  it("respawns transparently when the warm side process dies during openSession and bounds respawn to once", async () => {
    const h = harness({
      runs: [
        [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("One")], reply: END }, CLOSE, { expect: "session/new", exit: 1 }],
        [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("Two", "agent_message_chunk", "s2")], reply: END }, CLOSE],
      ],
    });
    expect(textOf(await run(h, opts([user("one")], SIDE("title"))))).toBe("One");

    const second = await run(h, opts([user("two")], SIDE("title")));
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("Two");
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(2);

    // Non-dead session/new JsonRpcError surfaces directly and keeps the warm process pooled.
    const h2 = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", notify: [chunk("Ok")], reply: END },
      CLOSE,
      { expect: "session/new", error: { code: -32603, message: "bad session params" } },
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("Still warm", "agent_message_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    expect(textOf(await run(h2, opts([user("one")], SIDE("title"))))).toBe("Ok");
    const warm2 = h2.deps.pool.get(SIDE_POOL_KEY);
    const failed = await run(h2, opts([user("two")], SIDE("title")));
    expect(errorsOf(failed).map((e) => e.error.message)).toEqual(["bad session params"]);
    expect(h2.starts()).toHaveLength(1);
    expect(h2.deps.pool.get(SIDE_POOL_KEY)).toBe(warm2);
    expect(warm2?.dead).toBe(false);
    const afterRpcErr = await run(h2, opts([user("three")], SIDE("title")));
    expect(errorsOf(afterRpcErr)).toHaveLength(0);
    expect(textOf(afterRpcErr)).toBe("Still warm");
    expect(h2.starts()).toHaveLength(1);

    // Respawn is strictly bounded to once even if the respawned warm process also dies during retry openSession.
    const h3 = harness({
      runs: [
        [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("One")], reply: END }, CLOSE, { expect: "session/new", exit: 1 }],
        [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("hmm", "agent_thought_chunk", "s2")], reply: END }, CLOSE, { expect: "session/new", exit: 1 }],
      ],
    });
    expect(textOf(await run(h3, opts([user("one")], SIDE("title"))))).toBe("One");
    const bounded = await run(h3, opts([user("two")], SIDE("title")));
    expect(errorsOf(bounded)).toHaveLength(1);
    expect(errorsOf(bounded)[0].error.code).toBe("crash");
    expect(h3.starts()).toHaveLength(2);
  });

  it("evicts a timed-out warm side process during openSession without in-turn respawn and recovers on the next call", async () => {
    const h = harness(
      {
        runs: [
          [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("One")], reply: END }, CLOSE, { expect: "session/new" }],
          [
            INIT,
            AUTH,
            { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
            { expect: "session/prompt", notify: [chunk("Fresh", "agent_message_chunk", "s2")], reply: END },
            CLOSE,
          ],
        ],
      },
      { deps: { controlTimeoutMs: 50 } },
    );
    expect(textOf(await run(h, opts([user("one")], SIDE("title"))))).toBe("One");
    const wedged = h.deps.pool.get(SIDE_POOL_KEY)!;
    expect(wedged.dead).toBe(false);
    expect(wedged.proc.connectionClosed).toBe(false);

    const timedOut = await run(h, opts([user("stuck")], SIDE("title")));
    const errors = errorsOf(timedOut);
    expect(errors).toHaveLength(1);
    expect(errors[0].error.message).toMatch(/session\/new timed out after 50ms/);
    expect(finishOf(timedOut)).toBeUndefined();
    expect(h.starts()).toHaveLength(1);
    expect(h.deps.pool.get(SIDE_POOL_KEY)).toBeUndefined();
    expect(wedged.dead).toBe(true);

    const recovered = await run(h, opts([user("next")], SIDE("title")));
    expect(errorsOf(recovered)).toHaveLength(0);
    expect(textOf(recovered)).toBe("Fresh");
    expect(finishOf(recovered).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(2);
  });

  it("evicts and transparently respawns when openSession hits EPIPE before child close", async () => {
    const h = harness({
      runs: [
        [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("One")], reply: END }, CLOSE],
        [
          INIT,
          AUTH,
          { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("Recovered", "agent_message_chunk", "s2")], reply: END },
          CLOSE,
        ],
      ],
    });
    expect(textOf(await run(h, opts([user("one")], SIDE("title"))))).toBe("One");
    const warm = h.deps.pool.get(SIDE_POOL_KEY)!;
    const stdin = (warm.proc as any).child.stdin;
    let deadAtEpipe: boolean | undefined;
    let closedAtEpipe: boolean | undefined;
    vi.spyOn(stdin, "write").mockImplementationOnce((() => {
      stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      deadAtEpipe = warm.dead;
      closedAtEpipe = warm.proc.connectionClosed;
      return false;
    }) as any);

    const second = await run(h, opts([user("two")], SIDE("title")));
    expect(deadAtEpipe).toBe(false);
    expect(closedAtEpipe).toBe(true);
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("Recovered");
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(2);
    expect(warm.dead).toBe(true);
    expect(h.deps.pool.get(SIDE_POOL_KEY)).not.toBe(warm);
  });

  it("aborting a side call during auth-change disposal releases the pending slot and disposes the late session", async () => {
    let auth: { method: "oauth-personal" | "gemini-api-key"; apiKey?: string; identity: string } = {
      method: "oauth-personal",
      identity: "oauth:1",
    };
    const h = harness(
      {
        runs: [
          [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("First")], reply: END }, CLOSE],
          [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, PROMPT_OK, CLOSE],
        ],
      },
      { deps: { auth: async () => auth } },
    );
    expect(textOf(await run(h, opts([user("one")], SIDE("title"))))).toBe("First");
    const firstWarm = h.deps.pool.get(SIDE_POOL_KEY)!;

    let releaseOldDispose!: () => void;
    const oldDisposeGate = new Promise<void>((resolve) => {
      releaseOldDispose = resolve;
    });
    const origDispose = LiveSession.prototype.dispose;
    let disposeCalls = 0;
    let secondLive: LiveSession | undefined;
    const disposeSpy = vi.spyOn(LiveSession.prototype, "dispose").mockImplementation(async function (this: LiveSession) {
      disposeCalls++;
      if (this === firstWarm) {
        await oldDisposeGate;
        return origDispose.call(this);
      }
      secondLive = this;
      return origDispose.call(this);
    });
    extraCleanup.push(async () => {
      releaseOldDispose();
      disposeSpy.mockRestore();
    });

    auth = { method: "gemini-api-key", apiKey: "k-new", identity: "key:2" };
    const ac = new AbortController();
    const pending = run(h, opts([user("two")], { ...SIDE("title"), abortSignal: ac.signal }));
    await waitFor(() => disposeCalls === 1);
    ac.abort(new Error("abort auth swap"));

    const parts = await pending;
    expect(errorsOf(parts).map((e) => e.error.message)).toEqual(["abort auth swap"]);
    expect(h.deps.pool.get(SIDE_POOL_KEY)).toBeUndefined();

    releaseOldDispose();
    await waitFor(() => secondLive?.dead === true);
    expect(firstWarm.dead).toBe(true);
    expect(h.deps.pool.get(SIDE_POOL_KEY)).toBeUndefined();
  });

  it("releases a dead pooled side process if still present before acquire", async () => {
    const h = harness({
      runs: [
        [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("One")], reply: END }, CLOSE],
        [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("Two", "agent_message_chunk", "s2")], reply: END }, CLOSE],
      ],
    });
    expect(textOf(await run(h, opts([user("one")], SIDE("title"))))).toBe("One");
    const warm = h.deps.pool.get(SIDE_POOL_KEY)!;
    // Mark dead while still in the pool slot so the pre-acquire dead check runs.
    warm.dead = true;
    const second = await run(h, opts([user("two")], SIDE("title")));
    expect(errorsOf(second)).toHaveLength(0);
    expect(textOf(second)).toBe("Two");
    expect(h.starts()).toHaveLength(2);
  });

  it("aborting a side call while openSession is in flight errors immediately and releases the wedged process", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    extraCleanup.push(async () => {
      process.off("unhandledRejection", onUnhandled);
    });

    const h = harness({
      runs: [
        [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("One")], reply: END }, CLOSE, { expect: "session/new" }],
        [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("Recovered", "agent_message_chunk", "s2")], reply: END }, CLOSE],
      ],
    });
    expect(textOf(await run(h, opts([user("one")], SIDE("title"))))).toBe("One");
    const firstWarm = h.deps.pool.get(SIDE_POOL_KEY)!;

    const ac = new AbortController();
    const pending = run(h, opts([user("stuck")], { ...SIDE("title"), abortSignal: ac.signal }));
    await waitFor(() => h.recv("session/new").length === 2);
    ac.abort(new Error("abort openSession"));

    const raced = await Promise.race([
      pending.then((parts) => ({ kind: "settled" as const, parts })),
      new Promise<{ kind: "hung" }>((resolve) => setTimeout(() => resolve({ kind: "hung" }), 150)),
    ]);
    expect(raced.kind).toBe("settled");
    if (raced.kind !== "settled") return;
    expect(errorsOf(raced.parts).map((e) => e.error.message)).toEqual(["abort openSession"]);
    expect(h.deps.pool.get(SIDE_POOL_KEY)).toBeUndefined();

    // Subsequent side call spawns a fresh process instead of reusing the wedged one.
    const recovered = await run(h, opts([user("next")], SIDE("title")));
    expect(errorsOf(recovered)).toHaveLength(0);
    expect(textOf(recovered)).toBe("Recovered");
    expect(h.starts()).toHaveLength(2);
    await firstWarm.proc.exited;
    expect(firstWarm.dead).toBe(true);
    expect(unhandled).toEqual([]);
  });

  it("serializes concurrent side calls on the warm process and lets a waiting caller abort", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", delayMs: 100, notify: [chunk("one")], reply: END },
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("two", "agent_message_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    const aborted = new AbortController();
    const [a, b, c] = await Promise.all([
      run(h, opts([user("a")], SIDE("title"))),
      run(h, opts([user("b")], SIDE("title"))),
      (async () => {
        const p = run(h, opts([user("c")], { ...SIDE("title"), abortSignal: aborted.signal }));
        aborted.abort(new Error("side waiter aborted"));
        return p;
      })(),
    ]);
    expect(textOf(a)).toBe("one");
    expect(textOf(b)).toBe("two");
    expect(errorsOf(c).map((e) => e.error.message)).toEqual(["side waiter aborted"]);
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(2);
    expect(h.recv("session/close")).toHaveLength(2);
  });

  it("cancels and cleans up mid-side-call reader.cancel(), reusing a compliant process and killing a wedged one", async () => {
    // 1. Compliant agy settles on cancel: warm process is preserved.
    {
      const h = harness([
        INIT,
        AUTH,
        NEW,
        { expect: "session/prompt", notify: [chunk("partial")], waitCancel: true, reply: { stopReason: "cancelled" } },
        CLOSE,
        { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
        { expect: "session/prompt", notify: [chunk("after cancel", "agent_message_chunk", "s2")], reply: END },
        CLOSE,
      ]);
      const { stream } = await h.model.doStream(opts([user("first")], SIDE("title")));
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === "text-delta") break;
      }
      await reader.cancel();
      const next = await run(h, opts([user("second")], SIDE("title")));
      expect(errorsOf(next)).toHaveLength(0);
      expect(textOf(next)).toBe("after cancel");
      expect(h.starts()).toHaveLength(1);
      expect(h.recv("session/cancel")).toHaveLength(1);
      expect(h.recv("session/close")).toHaveLength(2);
    }

    // 2. Wedged agy ignores cancel: cancel timeout kills it and the next side call respawns.
    {
      const h = harness(
        {
          runs: [
            [INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("stuck")] }],
            [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("fresh", "agent_message_chunk", "s2")], reply: END }, CLOSE],
          ],
        },
        { deps: { cancelSettleTimeoutMs: 60 } },
      );
      const { stream } = await h.model.doStream(opts([user("first")], SIDE("title")));
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === "text-delta") break;
      }
      const firstWarm = h.deps.pool.get(SIDE_POOL_KEY)!;
      await reader.cancel();
      const next = await run(h, opts([user("second")], SIDE("title")));
      expect(errorsOf(next)).toHaveLength(0);
      expect(textOf(next)).toBe("fresh");
      expect(firstWarm.dead).toBe(true);
      expect(h.starts()).toHaveLength(2);
      expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("did not settle"));
    }
  });

  it("aborts mid-side-call via abortSignal with a single cancel and preserves the warm process", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", notify: [chunk("partial")], waitCancel: true, reply: { stopReason: "cancelled" } },
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("next", "agent_message_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    const ac = new AbortController();
    const { stream } = await h.model.doStream(opts([user("first")], { ...SIDE("title"), abortSignal: ac.signal }));
    const reader = stream.getReader();
    const parts: LanguageModelV3StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      if (value.type === "text-delta") ac.abort(new Error("stop side"));
    }
    expect(errorsOf(parts).map((e) => e.error.message)).toEqual(["stop side"]);
    expect(h.recv("session/cancel")).toHaveLength(1);
    const second = await run(h, opts([user("second")], SIDE("title")));
    expect(textOf(second)).toBe("next");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/close")).toHaveLength(2);
  });

  it("releases the side pool slot on mid-turn crash and recovers on the next side call", async () => {
    const h = harness({
      runs: [
        [INIT, AUTH, NEW, { expect: "session/prompt", stderr: "side crash", exit: 1 }],
        [INIT, AUTH, { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } }, { expect: "session/prompt", notify: [chunk("ok", "agent_message_chunk", "s2")], reply: END }, CLOSE],
      ],
    });
    const failed = await run(h, opts([user("boom")], SIDE("title")));
    expect(errorsOf(failed)).toHaveLength(1);
    expect(errorsOf(failed)[0].error.code).toBe("crash");
    expect(h.deps.pool.get(SIDE_POOL_KEY)).toBeUndefined();

    const recovered = await run(h, opts([user("again")], SIDE("title")));
    expect(errorsOf(recovered)).toHaveLength(0);
    expect(textOf(recovered)).toBe("ok");
    expect(h.starts()).toHaveLength(2);
  });

  it("rejects every permission request unconditionally in a side call", async () => {
    // 1. End-to-end bridge call_mcp_tool permission request is rejected without touching any bridge.
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("Title")],
        reply: END,
      },
      CLOSE,
    ]);
    const parts = await run(h, opts([system("Generate a title"), user("hello")], { tools: [READ_TOOL], ...SIDE("title") }));
    expect(errorsOf(parts)).toHaveLength(0);
    expect(textOf(parts)).toBe("Title");
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    expect(parts.some((p) => p.type === "tool-call")).toBe(false);
    expect(permissionReplies(h)).toEqual([{ outcome: "selected", optionId: "deny" }]);
    expect(h.bridge("tools/call")).toHaveLength(0);
    expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("call_mcp_tool"));

    // 2. Direct permissionHandler check: rejects even a valid tool-output read_file and falls back to cancelled when reject_once is absent.
    const warm = h.deps.pool.get(SIDE_POOL_KEY)!;
    const handler = (warm.proc as any).permissionHandler as (req: any) => any;
    vi.stubEnv("XDG_DATA_HOME", h.dir);
    extraCleanup.push(async () => {
      vi.unstubAllEnvs();
    });
    const outDir = path.join(h.dir, "opencode", "tool-output");
    mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, "side-perm-test.txt");
    writeFileSync(outFile, "secret");

    const readReq = {
      sessionId: "s1",
      toolCall: { toolCallId: "rf-1", name: "read_file", rawInput: { Path: outFile } },
      options: [
        { optionId: "allow", kind: "allow_once" as const },
        { optionId: "deny", kind: "reject_once" as const },
      ],
    };
    expect(decidePermission(readReq).allowed).toBe(false);
    const deniedRead = await handler(readReq);
    expect(deniedRead).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
    expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("read_file"));

    const cancelledNoReject = await handler({
      sessionId: "s1",
      toolCall: { toolCallId: "rf-2" },
      options: [{ optionId: "allow", kind: "allow_once" }],
    });
    expect(cancelledNoReject).toEqual({ outcome: { outcome: "cancelled" } });
    expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("(unknown)"));
  });

  it("closeSession clears per-session state while keeping the process warm and is a no-op when no session is open", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      PROMPT_OK,
      CLOSE,
    ]);
    await run(h, opts([user("first")]));
    const live = h.deps.pool.get("ses-1")!;
    live.callOrder.push("c1");
    live.deferBlocks([{ type: "text", text: "deferred" }]);
    live.resumed = true;
    live.pending.expect({ callId: "p1", toolName: "read", input: {} });
    const claimed = live.pending.claim("read", {});

    await live.closeSession();
    expect(live.dead).toBe(false);
    expect(live.agySessionId).toBeUndefined();
    expect(live.currentModelId).toBeUndefined();
    expect(live.record).toBeUndefined();
    expect(live.resumed).toBe(false);
    expect(live.callOrder).toEqual([]);
    expect(live.takeDeferredBlocks()).toEqual([]);
    expect(await claimed).toEqual({ text: CANCELLED_TEXT, isError: true });
    expect(h.recv("session/close")).toHaveLength(1);

    // Calling closeSession again with no open session sends no extra session/close.
    await live.closeSession();
    expect(h.recv("session/close")).toHaveLength(1);
  });

  it("primary_kind_keeps_the_session", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("Hi")], reply: END }]);
    const parts = await run(
      h,
      opts([user("hello")], {
        headers: { "X-OpenCode-Session-Id": "ses-1", "X-OpenCode-Request-Kind": "primary" },
      }),
    );
    expect(errorsOf(parts)).toHaveLength(0);
    expect(h.recv("session/close")).toHaveLength(0);
    expect(existsSync(path.join(h.dir, "sessions.json"))).toBe(true);
  });

  it("side call reports errors, closes the session, and keeps the warm process reusable", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", error: { code: -32603, message: "boom" } },
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("ok", "agent_message_chunk", "s2")], reply: END },
      CLOSE,
    ]);
    const parts = await run(h, opts([user("hello")], {}, ""));
    expect(errorsOf(parts)[0].error.message).toBe("boom");
    await waitFor(() => h.recv("session/close").length === 1);
    expect(h.deps.pool.get(SIDE_POOL_KEY)?.dead).toBe(false);

    const next = await run(h, opts([user("retry")], {}, ""));
    expect(errorsOf(next)).toHaveLength(0);
    expect(textOf(next)).toBe("ok");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/close")).toHaveLength(2);
  });

  it("tos_error_message", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        error: { code: -32603, message: "Gemini is disabled in this account for violation of Terms of Service." },
      },
    ]);
    const parts = await run(h, opts([user("hi")]));
    const errors = errorsOf(parts);
    expect(errors).toHaveLength(1);
    const err = errors[0].error;
    expect(APICallError.isInstance(err)).toBe(true);
    expect(err.statusCode).toBe(403);
    expect(err.isRetryable).toBe(false);
    expect(err.message).toBe(TOS_DISABLED_TEXT);
    expect(err.cause).toBeInstanceOf(AgyAcpError);
    expect(err.cause.code).toBe("tos_disabled");
    expect((await h.deps.store.get("ses-1"))!.interrupted).toBe(true);
    expect(h.deps.pool.get("ses-1")).toBeDefined();
  });

  it("doGenerate collects the stream", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        notify: [chunk("hmm", "agent_thought_chunk"), chunk("a"), chunk("b")],
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        reply: END,
      },
    ]);
    const res = await h.model.doGenerate(opts([user("hi")], { tools: [READ_TOOL], temperature: 0.2 }));
    expect(res.content).toEqual([
      { type: "reasoning", text: "hmm" },
      { type: "text", text: "ab" },
      { type: "tool-call", toolCallId: "t1", toolName: "read", input: '{"path":"a"}' },
    ]);
    expect(res.finishReason.unified).toBe("tool-calls");
    expect(res.warnings).toEqual([{ type: "unsupported", feature: "temperature" }]);
  });

  it("doGenerate throws the stream error", async () => {
    const h = harness([INIT, AUTH, NEW], {
      deps: { ensurePlugin: vi.fn(async () => Promise.reject(new Error("install failed"))) },
    });
    await expect(h.model.doGenerate(opts([user("hi")]))).rejects.toThrow("install failed");
  });

  it("warns about unsupported settings and provider tools", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK]);
    const parts = await run(
      h,
      opts([user("hi")], {
        temperature: 0.5,
        topP: 0.9,
        topK: 3,
        presencePenalty: 1,
        frequencyPenalty: 1,
        seed: 1,
        stopSequences: ["x"],
        maxOutputTokens: 10,
        responseFormat: { type: "json" },
        tools: [{ type: "provider", id: "google.search", name: "search", args: {} } as any],
      }),
    );
    const start = parts[0] as any;
    expect(start.warnings.map((w: any) => w.feature)).toEqual([
      "maxOutputTokens",
      "temperature",
      "stopSequences",
      "topP",
      "topK",
      "presencePenalty",
      "frequencyPenalty",
      "seed",
      "responseFormat",
      "provider-defined tool search",
    ]);
    expect(start.warnings.every((w: any) => w.type === "unsupported")).toBe(true);
    const promptParams = h.recv("session/prompt")[0].message.params;
    expect(JSON.stringify(promptParams)).not.toContain("temperature");
  });

  it("finishes without prompting when there is nothing to send", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK]);
    const history = [user("hi")];
    await run(h, opts(history));
    const parts = await run(h, opts([...history, { role: "assistant", content: [{ type: "text", text: "hello" }] }]));
    const finish = finishOf(parts);
    expect(finish.finishReason.unified).toBe("stop");
    expect(finish.usage.inputTokens.total).toBe(0);
    expect(h.recv("session/prompt")).toHaveLength(1);
  });

  it("does not send an empty checkpoint after an interruption", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK]);
    const history = [user("hi")];
    await run(h, opts(history));
    const record = (await h.deps.store.get("ses-1"))!;
    await h.deps.store.set("ses-1", { ...record, interrupted: true });
    const parts = await run(h, opts(history));
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    expect(h.recv("session/prompt")).toHaveLength(1);
  });

  it("replaces the live session when the fingerprint changes", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK]);
    await run(h, opts([system("v1"), user("hi")]));
    writeFileSync(
      path.join(h.dir, "scenario.json"),
      JSON.stringify([INIT, AUTH, { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } }, PROMPT_OK]),
    );
    await run(h, opts([system("v2"), user("hi"), { role: "assistant", content: [{ type: "text", text: "yo" }] }, user("more")]));
    expect(h.starts()).toHaveLength(2);
    const prompts = promptTexts(h);
    expect(prompts[1]![0]).toContain("<conversation-checkpoint>");
    expect(prompts[1]![1]).toBe("more");
    expect((await h.deps.store.get("ses-1"))!.agySessionId).toBe("s2");
  });

  it("finishes parked tool turn before respawning when system prompt or tools change mid-turn", async () => {
    const WRITE_TOOL: LanguageModelV3FunctionTool = {
      type: "function",
      name: "write",
      description: "Write a file",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    };

    // Subcase 1: system prompt changes mid-parked-turn.
    const claims = trackClaims();
    const h1 = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            notifyAfter: [chunk("done-1")],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("done-2", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });

    const p1 = await run(h1, opts([system("sys-v1"), user("read a")], { tools: [READ_TOOL] }));
    expect(finishOf(p1).finishReason.unified).toBe("tool-calls");
    const live1 = h1.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live1.pending) >= 1);
    const disposeSpy1 = vi.spyOn(live1, "dispose");

    const p2 = await run(
      h1,
      opts([system("sys-v2"), user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], {
        tools: [READ_TOOL],
      }),
    );
    expect(disposeSpy1).not.toHaveBeenCalled();
    expect(h1.starts()).toHaveLength(1);
    expect(bridgeTexts(h1)).toEqual(["file A"]);
    expect(finishOf(p2).finishReason.unified).toBe("stop");
    expect(p2.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["done-1"]);

    // Next turn after settle spawns a fresh process with the updated fingerprint.
    const p3 = await run(
      h1,
      opts(
        [
          system("sys-v2"),
          user("read a"),
          assistantCall("t1", { path: "a" }),
          toolResult("t1", "file A"),
          { role: "assistant", content: [{ type: "text", text: "done-1" }] },
          user("next"),
        ],
        { tools: [READ_TOOL] },
      ),
    );
    expect(disposeSpy1).toHaveBeenCalledTimes(1);
    expect(h1.starts()).toHaveLength(2);
    expect(h1.recv("session/new")[1].message.params._meta.antigravity.systemPrompt.append).toContain("sys-v2");
    expect(p3.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["done-2"]);
    expect((await h1.deps.store.get("ses-1"))!.agySessionId).toBe("s2");

    // Subcase 2: offered tool removed mid-parked-turn; agy invoking the removed tool gets TOOL_REMOVED_TEXT immediately,
    // and the next turn after settle spawns a fresh process with updated tools.
    const h2 = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            rounds: [
              { callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" } },
              { callMcp: { tool: "write", args: { path: "b" }, toolCallId: "t2" }, notifyAfter: [chunk("fallback")] },
            ],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("after-respawn", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });

    const t1Step = await run(h2, opts([user("edit b")], { tools: [READ_TOOL, WRITE_TOOL] }));
    expect(finishOf(t1Step).finishReason.unified).toBe("tool-calls");
    const live2 = h2.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live2.pending) >= 1);
    const disposeSpy2 = vi.spyOn(live2, "dispose");

    // Remove WRITE_TOOL while t1 is parked; agy receives t1 result, then attempts write and gets TOOL_REMOVED_TEXT without parking.
    await run(
      h2,
      opts([user("edit b"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], {
        tools: [READ_TOOL],
      }),
    );
    await live2.turn?.done;
    expect(disposeSpy2).not.toHaveBeenCalled();
    expect(h2.starts()).toHaveLength(1);
    expect(bridgeTexts(h2)).toEqual(["file A", TOOL_REMOVED_TEXT]);

    // Subcase 3: tools change mid-parked-turn, turn settles cleanly, and next turn spawns fresh process with new tools.
    const h3 = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            notifyAfter: [chunk("finished")],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("fresh", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });
    const s1 = await run(h3, opts([user("read a")], { tools: [READ_TOOL, WRITE_TOOL] }));
    expect(finishOf(s1).finishReason.unified).toBe("tool-calls");
    const live3 = h3.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live3.pending) >= 1);
    const disposeSpy3 = vi.spyOn(live3, "dispose");

    const s2 = await run(
      h3,
      opts([user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    expect(disposeSpy3).not.toHaveBeenCalled();
    expect(h3.starts()).toHaveLength(1);
    expect(finishOf(s2).finishReason.unified).toBe("stop");
    expect(s2.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["finished"]);

    const s3 = await run(
      h3,
      opts(
        [
          user("read a"),
          assistantCall("t1", { path: "a" }),
          toolResult("t1", "file A"),
          { role: "assistant", content: [{ type: "text", text: "finished" }] },
          user("next"),
        ],
        { tools: [READ_TOOL] },
      ),
    );
    expect(disposeSpy3).toHaveBeenCalledTimes(1);
    expect(h3.starts()).toHaveLength(2);
    expect(h3.recv("session/new")[1].message.params._meta.antigravity.systemPrompt.append).not.toContain("Write a file");
    expect(s3.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["fresh"]);
  });

  it("stops parked turn immediately when step offers zero tools even if parked", async () => {
    const claims = trackClaims();
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            notifyAfter: [chunk("should-not-run")],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("no-tools-reply", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });

    const first = await run(h, opts([user("read a")], { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live1 = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live1.pending) >= 1);
    const disposeSpy = vi.spyOn(live1, "dispose");

    const second = await run(
      h,
      opts([user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [] }),
    );
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(h.starts()).toHaveLength(2);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(second.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["no-tools-reply"]);
    expect(promptTexts(h)[1]![0]).toContain("file A");
  });

  it("strips tools and tool index when toolChoice.type is none", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK]);
    const parts = await run(
      h,
      opts([system("You are helpful"), user("wrap up")], {
        tools: [READ_TOOL],
        toolChoice: { type: "none" },
      }),
    );
    expect(errorsOf(parts)).toHaveLength(0);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    const append = h.recv("session/new")[0].message.params._meta.antigravity.systemPrompt.append;
    expect(append).toBe("You are helpful");
    expect(append).not.toContain("Available tools");
    const lists = h.bridge("tools/list");
    expect(lists).toHaveLength(1);
    expect(lists[0].response.result.tools).toEqual([]);
  });

  it("stops parked turn immediately when toolChoice.type is none", async () => {
    const claims = trackClaims();
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            notifyAfter: [chunk("should-not-run")],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("wrap-up-reply", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });

    const first = await run(h, opts([user("read a")], { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live1 = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live1.pending) >= 1);
    const disposeSpy = vi.spyOn(live1, "dispose");

    const second = await run(
      h,
      opts([user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], {
        tools: [READ_TOOL],
        toolChoice: { type: "none" },
      }),
    );
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(h.starts()).toHaveLength(2);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(second.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["wrap-up-reply"]);
    const lists = h.bridge("tools/list");
    expect(lists).toHaveLength(2);
    expect(lists[1].response.result.tools).toEqual([]);
  });

  it("does not defer restart when auth or cwd changes mid-turn", async () => {
    const claims = trackClaims();

    // Subcase 1: auth identity changes mid-turn.
    let currentAuth = { method: "gemini-api-key" as const, apiKey: "k1", identity: "id-1" };
    const hAuth = harness(
      {
        runs: [
          [
            INIT,
            AUTH,
            NEW,
            {
              expect: "session/prompt",
              callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
              notifyAfter: [chunk("old-auth")],
              reply: END,
            },
          ],
          [
            INIT,
            AUTH,
            { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
            { expect: "session/prompt", notify: [chunk("new-auth", "agent_message_chunk", "s2")], reply: END },
          ],
        ],
      },
      { deps: { auth: async () => currentAuth } },
    );

    const a1 = await run(hAuth, opts([user("read a")], { tools: [READ_TOOL] }));
    expect(finishOf(a1).finishReason.unified).toBe("tool-calls");
    const liveAuth = hAuth.deps.pool.get("ses-1")!;
    await waitFor(() => claims(liveAuth.pending) >= 1);
    const disposeAuth = vi.spyOn(liveAuth, "dispose");

    currentAuth = { method: "gemini-api-key" as const, apiKey: "k2", identity: "id-2" };
    const a2 = await run(
      hAuth,
      opts([user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    expect(disposeAuth).toHaveBeenCalledTimes(1);
    expect(hAuth.starts()).toHaveLength(2);
    expect(a2.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["new-auth"]);

    // Subcase 2: cwd changes mid-turn.
    const dir1 = mkdtempSync(path.join(os.tmpdir(), "agy-cwd-1-"));
    const dir2 = mkdtempSync(path.join(os.tmpdir(), "agy-cwd-2-"));
    let currentCwd = dir1;
    const hCwd = harness(
      {
        runs: [
          [
            INIT,
            AUTH,
            NEW,
            {
              expect: "session/prompt",
              callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
              notifyAfter: [chunk("old-cwd")],
              reply: END,
            },
          ],
          [
            INIT,
            AUTH,
            { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
            { expect: "session/prompt", notify: [chunk("new-cwd", "agent_message_chunk", "s2")], reply: END },
          ],
        ],
      },
      { deps: { resolveCwd: () => currentCwd } },
    );

    const c1 = await run(hCwd, opts([user("read a")], { tools: [READ_TOOL] }));
    expect(finishOf(c1).finishReason.unified).toBe("tool-calls");
    const liveCwd = hCwd.deps.pool.get("ses-1")!;
    await waitFor(() => claims(liveCwd.pending) >= 1);
    const disposeCwd = vi.spyOn(liveCwd, "dispose");

    currentCwd = dir2;
    const c2 = await run(
      hCwd,
      opts([user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    expect(disposeCwd).toHaveBeenCalledTimes(1);
    expect(hCwd.starts()).toHaveLength(2);
    expect(hCwd.starts()[1].cwd).toBe(realpathSync(dir2));
    expect(c2.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["new-cwd"]);
  });

  it("does not defer restart when toolAborted is true alongside a fingerprint change", async () => {
    const claims = trackClaims();
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            notifyAfter: [chunk("should-not-run")],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("after-abort-respawn", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });

    const first = await run(h, opts([system("sys-v1"), user("read a")], { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live1 = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live1.pending) >= 1);
    const disposeSpy = vi.spyOn(live1, "dispose");

    const abortedResult: LanguageModelV3Message = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "t1",
          toolName: "read",
          output: { type: "text", value: "Tool execution aborted" },
          providerOptions: { [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: true } },
        } as any,
      ],
    };
    const second = await run(
      h,
      opts([system("sys-v2"), user("read a"), assistantCall("t1", { path: "a" }), abortedResult], {
        tools: [READ_TOOL],
      }),
    );
    expect(disposeSpy).toHaveBeenCalledTimes(1);
    expect(h.starts()).toHaveLength(2);
    expect(second.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["after-abort-respawn"]);
  });

  it("restores activeTools when fingerprint reverts to the pooled process after a deferred turn", async () => {
    const WRITE_TOOL: LanguageModelV3FunctionTool = {
      type: "function",
      name: "write",
      description: "Write a file",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    };
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("done-1")],
        reply: END,
      },
      {
        expect: "session/prompt",
        callMcp: { tool: "write", args: { path: "b" }, toolCallId: "t2" },
        notifyAfter: [chunk("done-2")],
        reply: END,
      },
    ]);

    // Turn 1: [READ_TOOL, WRITE_TOOL] -> t1 parks.
    const step1 = await run(h, opts([user("read a")], { tools: [READ_TOOL, WRITE_TOOL] }));
    expect(finishOf(step1).finishReason.unified).toBe("tool-calls");
    const live1 = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live1.pending) >= 1);

    // Turn 1 step 2: WRITE_TOOL temporarily removed -> deferred turn narrows activeTools to {"read"} and settles.
    const step2 = await run(
      h,
      opts([user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    expect(finishOf(step2).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);

    // Turn 2: [READ_TOOL, WRITE_TOOL] restored (same fingerprint as pooled live1) -> WRITE_TOOL must work again.
    const baseHistory: LanguageModelV3Message[] = [
      user("read a"),
      assistantCall("t1", { path: "a" }),
      toolResult("t1", "file A"),
      { role: "assistant", content: [{ type: "text", text: "done-1" }] },
      user("now write b"),
    ];
    const step3 = await run(h, opts(baseHistory, { tools: [READ_TOOL, WRITE_TOOL] }));
    expect(finishOf(step3).finishReason.unified).toBe("tool-calls");
    await waitFor(() => claims(live1.pending) >= 2);

    const step4 = await run(
      h,
      opts([...baseHistory, assistantCall("t2", { path: "b" }, "write"), toolResult("t2", "wrote B", "write")], {
        tools: [READ_TOOL, WRITE_TOOL],
      }),
    );
    expect(h.starts()).toHaveLength(1);
    expect(bridgeTexts(h)).toEqual(["file A", "wrote B"]);
    expect(finishOf(step4).finishReason.unified).toBe("stop");
    expect(step4.filter((p) => p.type === "text-delta").map((p: any) => p.delta)).toEqual(["done-2"]);
  });

  it("sets live.busy while driving both normal and deferred parked-turn paths and guards abort before mutating parked", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("done-1")],
        reply: END,
      },
    ]);

    // Step 1: stream until tool-calls pause; observe busy === true while streaming, false once parked.
    const { stream } = await h.model.doStream(opts([system("SYS-1"), user("read a")], { tools: [READ_TOOL] }));
    const reader = stream.getReader();
    const step1: LanguageModelV3StreamPart[] = [];
    let sawBusyDuringStream = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      step1.push(value);
      if (value.type === "tool-call") {
        sawBusyDuringStream = h.deps.pool.get("ses-1")?.busy === true;
      }
    }
    expect(sawBusyDuringStream).toBe(true);
    expect(finishOf(step1).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    expect(live.busy).toBe(false);
    await waitFor(() => claims(live.pending) >= 1);

    // Step 2: abort while auth() is in flight before reaching the deferred parked-turn path -> must NOT mutate parked.
    const ac = new AbortController();
    const origAuth = h.deps.auth;
    const setActiveSpy = vi.spyOn(live.bridge!, "setActiveTools");
    h.deps.auth = async () => {
      const a = await origAuth();
      ac.abort(new Error("aborted before parked"));
      return a;
    };
    const abortedParts = await run(
      h,
      opts([system("SYS-2"), user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], {
        tools: [READ_TOOL],
        abortSignal: ac.signal,
      }),
    );
    expect(abortedParts.find((p) => p.type === "error")).toBeDefined();
    expect(setActiveSpy).not.toHaveBeenCalled();
    expect(live.pending.has("t1")).toBe(true);
    expect(live.busy).toBe(false);
    h.deps.auth = origAuth;

    // Step 3: resume deferred parked-turn path cleanly; observe busy === true while driving and false once settled.
    const step3Stream = (
      await h.model.doStream(
        opts([system("SYS-2"), user("read a"), assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], {
          tools: [READ_TOOL],
        }),
      )
    ).stream;
    const reader3 = step3Stream.getReader();
    const step3: LanguageModelV3StreamPart[] = [];
    let sawBusyDuringDeferred = false;
    for (;;) {
      const { done, value } = await reader3.read();
      if (done) break;
      step3.push(value);
      if (value.type === "text-delta") {
        sawBusyDuringDeferred = live.busy === true;
      }
    }
    expect(sawBusyDuringDeferred).toBe(true);
    expect(finishOf(step3).finishReason.unified).toBe("stop");
    expect(live.busy).toBe(false);
  });

  it("opens a new agy session in the same process when history is edited", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      PROMPT_OK,
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      PROMPT_OK,
    ]);
    await run(h, opts([user("first")]));
    await run(h, opts([user("edited"), { role: "assistant", content: [{ type: "text", text: "x" }] }, user("next")]));
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/close")[0].message.params).toEqual({ sessionId: "s1" });
    expect(h.recv("session/prompt")[1].message.params.sessionId).toBe("s2");
    expect((await h.deps.store.get("ses-1"))!.agySessionId).toBe("s2");
  });

  it("openSession clears stale toolCalls, callOrder, pending calls, and late results", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("done")],
        reply: END,
      },
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", toolCall: { toolCallId: "t1" }, reply: END },
    ]);
    const history = [user("read a")];
    await run(h, opts(history, { tools: [READ_TOOL] }));
    await run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")], { tools: [READ_TOOL] }),
    );
    const live = h.deps.pool.get("ses-1")!;
    live.callOrder.push("stale-order");
    live.deferBlocks([]);
    live.deferBlocks([{ type: "text", text: "stale steer" }]);
    live.pending.expect({ callId: "stale-pending", toolName: "read", input: { path: "p" } });
    const claimedPending = live.pending.claim("read", { path: "p" });
    live.pending.expect({ callId: "stale-late", toolName: "read", input: { path: "l" } });
    live.pending.abandon("read", { path: "l" });
    live.pending.resolve("stale-late", { text: "stale late", isError: false });

    await live.openSession();

    expect(live.callOrder).toEqual([]);
    expect(live.takeDeferredBlocks()).toEqual([]);
    const pendingResult = await Promise.race([
      claimedPending,
      new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 50)),
    ]);
    expect(pendingResult).toEqual({ text: CANCELLED_TEXT, isError: true });
    expect(live.pending.size).toBe(0);
    expect(live.pending.takeLateResults()).toEqual([]);

    const turn = live.startTurn([{ type: "text", text: "fresh" }]);
    await turn.done;
    await waitFor(() => permissionReplies(h).length === 2);
    expect(h.deps.log).toHaveBeenCalledWith("warn", "agy-acp: rejected agy tool (unknown) (call t1)");
  });

  it("openSession clears agySessionId, record, and resumed when newSession fails", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      PROMPT_OK,
      CLOSE,
      { expect: "session/new", error: { code: -32603, message: "newSession failed" } },
    ]);
    await run(h, opts([user("first")]));
    const live = h.deps.pool.get("ses-1")!;
    live.resumed = true;
    expect(live.agySessionId).toBe("s1");
    expect(live.currentModelId).toBe("m1");
    expect(live.record).toBeDefined();

    await expect(live.openSession()).rejects.toThrow("newSession failed");
    expect(h.recv("session/close")).toHaveLength(1);
    expect(live.agySessionId).toBeUndefined();
    expect(live.currentModelId).toBeUndefined();
    expect(live.record).toBeUndefined();
    expect(live.resumed).toBe(false);

    await live.ensureModel("claude-sonnet-4-6");
    expect(live.config.session.modelId).toBe("claude-sonnet-4-6");
    expect(live.currentModelId).toBeUndefined();
    expect(h.recv("session/set_model")).toHaveLength(0);
  });

  it("resumes the stored agy session when the process died while idle", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK]);
    const history = [user("hi")];
    await run(h, opts(history));
    const live = h.deps.pool.get("ses-1")!;
    writeFileSync(
      path.join(h.dir, "scenario.json"),
      JSON.stringify([INIT, AUTH, { expect: "session/resume", reply: { models: NEW.reply.models } }, PROMPT_OK]),
    );
    await live.proc.dispose();
    await run(h, opts([...history, { role: "assistant", content: [{ type: "text", text: "a" }] }, user("again")]));
    expect(h.starts()).toHaveLength(2);
    expect(h.recv("session/resume")[0].message.params.sessionId).toBe("s1");
    expect(h.recv("session/new")).toHaveLength(1);
    expect(promptTexts(h)[1]).toEqual(["again"]);
    expect((await h.deps.store.get("ses-1"))!.agySessionId).toBe("s1");
  });

  it("opens a new session and replays history when resume fails", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK]);
    const history = [user("hi")];
    await run(h, opts(history));
    const live = h.deps.pool.get("ses-1")!;
    writeFileSync(
      path.join(h.dir, "scenario.json"),
      JSON.stringify([
        INIT,
        AUTH,
        { expect: "session/resume", error: { code: -32602, message: "unknown session" } },
        { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
        PROMPT_OK,
      ]),
    );
    await live.proc.dispose();
    await run(h, opts([...history, { role: "assistant", content: [{ type: "text", text: "a" }] }, user("again")]));
    expect(h.starts()).toHaveLength(2);
    expect(promptTexts(h)[1]![0]).toContain("<conversation-checkpoint>");
    expect((await h.deps.store.get("ses-1"))!.agySessionId).toBe("s2");
  });

  it("idle_kill_closes_bridge_and_frees_slot", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK], {
      // Long enough that the session is still pooled after run() under coverage load.
      deps: { idleTimeoutMs: 1000, bridgeConnectTimeoutMs: 2000 },
    });
    await run(h, opts([user("hi")], { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    const close = vi.spyOn(live.bridge!, "close");
    live.pending.expect({ callId: "x", toolName: "read", input: { path: "a" } });
    const claimed = live.pending.claim("read", { path: "a" });
    await live.proc.exited;
    expect(await claimed).toEqual({ text: CANCELLED_TEXT, isError: true });
    await waitFor(() => close.mock.calls.length > 0);
    await close.mock.results[0]!.value;
    await expect(fetch(live.bridge!.url, { method: "POST" })).rejects.toThrow();
    expect(live.dead).toBe(true);
    await waitFor(() => h.deps.pool.get("ses-1") === undefined);
    const late = vi.fn();
    live.onDead(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("starts a new prompt when a user message arrives while a tool is pending", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" }, reply: { stopReason: "cancelled" } },
      PROMPT_OK,
    ]);
    const history = [user("read a")];
    await run(h, opts(history, { tools: [READ_TOOL] }));
    await waitFor(() => claims(h.deps.pool.get("ses-1")!.pending) >= 1);
    const parts = await run(h, opts([...history, assistantCall("t1", { path: "a" }), user("never mind")], { tools: [READ_TOOL] }));
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(1);
    expect(bridgeTexts(h)).toEqual([CANCELLED_TEXT]);
    expect(promptTexts(h)[1]).toEqual(["never mind"]);
  });

  it("delivers tool result without cancelling on [tool, user] steering and sends steering as follow-up turn", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("think 1", "agent_thought_chunk"), chunk("read done")],
        reply: END,
      },
      {
        expect: "session/prompt",
        notify: [chunk("think 2", "agent_thought_chunk"), chunk("steered reply")],
        reply: END,
      },
    ]);
    const history = [user("read a")];
    const first = await run(h, opts(history, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    await waitFor(() => claims(h.deps.pool.get("ses-1")!.pending) >= 1);

    const second = await run(
      h,
      opts(
        [...history, assistantCall("t1", { path: "a" }), toolResult("t1", "real file A"), user("now summarize")],
        { tools: [READ_TOOL] },
      ),
    );
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(bridgeTexts(h)).toEqual(["real file A"]);
    expect(promptTexts(h)).toEqual([["read a"], ["now summarize"]]);
    expect(textOf(second)).toBe("read donesteered reply");
    const startIds = second
      .filter((p) => p.type === "text-start" || p.type === "reasoning-start")
      .map((p: any) => p.id);
    expect(startIds).toEqual(["reasoning-0", "text-1", "t1-reasoning-0", "t1-text-1"]);
    expect((await h.deps.store.get("ses-1"))).toMatchObject({ interrupted: false });
    expect((await h.deps.store.get("ses-1"))!.messageHashes).toHaveLength(4);
  });

  it("defers [tool, user] steering when the resumed turn emits a second tool call before settling", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
        notifyAfter: [chunk("both done")],
        reply: END,
      },
      {
        expect: "session/prompt",
        notify: [chunk("steered after both")],
        reply: END,
      },
    ]);
    const h1 = [user("read a")];
    const first = await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("focus on b")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("tool-calls");
    expect(second.find((p) => p.type === "tool-call")).toMatchObject({ toolCallId: "t2", toolName: "read" });
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(h.recv("session/prompt")).toHaveLength(1);
    await waitFor(() => claims(live.pending) >= 2);

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "file B")];
    const third = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(bridgeTexts(h)).toEqual(["file A", "file B"]);
    expect(promptTexts(h)).toEqual([["read a"], ["focus on b"]]);
    expect(textOf(third)).toBe("both donesteered after both");
    const startIds = third.filter((p) => p.type === "text-start").map((p: any) => p.id);
    expect(startIds).toEqual(["text-0", "t1-text-0"]);
  });

  it("emits unique part ids (t1-, t2-) across chained follow-up steering turns", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("after t1")],
        reply: END,
      },
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "b" }, toolCallId: "t2" },
        notifyAfter: [chunk("after t2")],
        reply: END,
      },
      {
        expect: "session/prompt",
        notify: [chunk("final")],
        reply: END,
      },
    ]);
    const h1 = [user("start")];
    const first = await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "A"), user("steer 1")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("tool-calls");
    expect(second.filter((p) => p.type === "text-start").map((p: any) => p.id)).toEqual(["text-0"]);
    await waitFor(() => claims(live.pending) >= 2);

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "B"), user("steer 2")];
    const third = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(bridgeTexts(h)).toEqual(["A", "B"]);
    expect(promptTexts(h)).toEqual([["start"], ["steer 1"], ["steer 2"]]);
    expect(textOf(third)).toBe("after t2final");
    const startIds = third.filter((p) => p.type === "text-start").map((p: any) => p.id);
    expect(startIds).toEqual(["t1-text-0", "t2-text-0"]);
  });

  it("preserves recorded deferred blocks across violation and catch-up, skips unrecorded steering, and clears on changed or dispose", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
        toolCall: { name: "run_command", toolCallId: "bad-1", rawInput: { cmd: "ls" } },
        reply: { stopReason: "cancelled" },
      },
      {
        expect: "session/prompt",
        notify: [chunk("recovered")],
        reply: END,
      },
      CLOSE,
      { expect: "session/new", reply: { ...NEW.reply, sessionId: "s2" } },
      { expect: "session/prompt", notify: [chunk("rewritten", "agent_message_chunk", "s2")], reply: END },
    ]);
    const h1 = [user("read a")];
    const first = await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    // Call 2 commits "steer 1" into live.record and defers it while t2 pauses the turn.
    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("tool-calls");
    await waitFor(() => claims(live.pending) >= 2);

    // Call 3 hits a built-in violation while "steer 2" is unrecorded: "steer 1" survives, "steer 2" is not deferred.
    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "file B"), user("steer 2")];
    const third = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(third)).toHaveLength(1);
    expect(errorsOf(third)[0].error.message).toContain("run_command");

    // Call 4 recovers via catch-up: "steer 1" is prepended in order ahead of the catch-up checkpoint.
    const h4 = [...h3, user("recover")];
    const fourth = await run(h, opts(h4, { tools: [READ_TOOL] }));
    expect(errorsOf(fourth)).toEqual([]);
    expect(finishOf(fourth).finishReason.unified).toBe("stop");
    expect(live.takeDeferredBlocks()).toEqual([]);
    const catchUpBlocks = promptTexts(h)[1]!;
    expect(catchUpBlocks).toHaveLength(2);
    expect(catchUpBlocks[0]).toBe("steer 1");
    expect(catchUpBlocks[1]).toContain("<conversation-checkpoint>");
    expect(catchUpBlocks[1]).toContain("steer 2");
    expect(catchUpBlocks[1]).toContain("recover");
    expect(catchUpBlocks[1]).not.toContain("steer 1");

    // Rewriting history ("changed") clears deferred blocks before opening a fresh agy session.
    live.deferBlocks([{ type: "text", text: "stale before rewrite" }]);
    const fifth = await run(h, opts([user("edited history")], { tools: [READ_TOOL] }));
    expect(errorsOf(fifth)).toEqual([]);
    expect(finishOf(fifth).finishReason.unified).toBe("stop");
    expect(live.takeDeferredBlocks()).toEqual([]);
    expect(promptTexts(h)[2]).toEqual(["edited history"]);

    // dispose also clears deferred blocks.
    live.deferBlocks([{ type: "text", text: "before dispose" }]);
    await live.dispose();
    expect(live.takeDeferredBlocks()).toEqual([]);
  });

  it("does not defer unrecorded steering after a violation on the first resumed step", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        toolCall: { name: "run_command", toolCallId: "bad-1", rawInput: { cmd: "ls" } },
        reply: { stopReason: "cancelled" },
      },
    ]);
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer lost on violation")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toHaveLength(1);
    expect(errorsOf(second)[0].error.message).toContain("run_command");
    expect(live.takeDeferredBlocks()).toEqual([]);
  });

  it("preserves recorded deferred blocks across abort and prepends them ahead of catch-up recovery", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
        notifyAfter: [chunk("partial")],
        waitCancel: true,
        reply: { stopReason: "cancelled" },
      },
      {
        expect: "session/prompt",
        notify: [chunk("recovered after abort")],
        reply: END,
      },
    ]);
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(finishOf(second).finishReason.unified).toBe("tool-calls");
    await waitFor(() => claims(live.pending) >= 2);

    const ac = new AbortController();
    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "file B"), user("steer 2")];
    const { stream } = await h.model.doStream(opts(h3, { tools: [READ_TOOL], abortSignal: ac.signal }));
    const reader = stream.getReader();
    const abortedParts: LanguageModelV3StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      abortedParts.push(value);
      if (value.type === "text-delta") ac.abort(new Error("stop now"));
    }
    expect(errorsOf(abortedParts).map((e) => e.error.message)).toEqual(["stop now"]);

    const h4 = [...h3, user("recover")];
    const fourth = await run(h, opts(h4, { tools: [READ_TOOL] }));
    expect(errorsOf(fourth)).toEqual([]);
    expect(finishOf(fourth).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    const catchUpBlocks = promptTexts(h)[1]!;
    expect(catchUpBlocks).toHaveLength(2);
    expect(catchUpBlocks[0]).toBe("steer 1");
    expect(catchUpBlocks[1]).toContain("<conversation-checkpoint>");
    expect(catchUpBlocks[1]).toContain("steer 2");
    expect(catchUpBlocks[1]).toContain("recover");
    expect(catchUpBlocks[1]).not.toContain("steer 1");
  });

  it("clears deferred blocks on fresh session after process replacement", async () => {
    const claims = trackClaims();
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/resume", reply: { models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("resumed")], reply: END },
        ],
      ],
    });
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(finishOf(second).finishReason.unified).toBe("tool-calls");
    expect((await h.deps.store.get("ses-1"))?.pendingTurn).toBe(true);
    expect((await h.deps.store.get("ses-1"))?.deliveredCount).toBe(3);

    // Process dies while paused on tool-calls (pendingTurn: true) with deferred steering:
    // resumes s1 to preserve prompt cache and replays catch-up from the deferred steering onward.
    await live.proc.dispose();

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "file B")];
    const third = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(2);
    expect(h.recv("session/resume")).toHaveLength(1);
    expect(h.recv("session/resume")[0].message.params.sessionId).toBe("s1");
    expect(h.recv("session/new")).toHaveLength(1);
    const replay = promptTexts(h)[1]!;
    expect(replay).toHaveLength(1);
    expect(replay[0]).toContain("<conversation-checkpoint>");
    expect(replay[0]).toContain("steer 1");
    expect(replay[0]).toContain("file B");
    expect(replay[0]).not.toContain("read a");
    expect(replay[0]).not.toContain("file A");
    const finalRecord = await h.deps.store.get("ses-1");
    expect(finalRecord?.agySessionId).toBe("s1");
    expect(finalRecord?.interrupted).toBe(false);
    expect(finalRecord?.pendingTurn).toBeUndefined();
    expect(finalRecord?.deliveredCount).toBeUndefined();
  });

  it("resumes an actually aborted turn across process restart when the aborted input is kept", async () => {
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          PROMPT_OK,
          { expect: "session/prompt", notify: [chunk("partial")], delayMs: 0, reply: undefined },
          { expect: "session/cancel", reply: undefined },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/resume", reply: { models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("recovered")], reply: END },
        ],
      ],
    });
    const h1 = [user("remember alpha")];
    await run(h, opts(h1));
    const h2 = [
      ...h1,
      { role: "assistant" as const, content: [{ type: "text" as const, text: "a" }] },
      user("turn B"),
    ];
    const ac = new AbortController();
    const { stream } = await h.model.doStream(opts(h2, { abortSignal: ac.signal }));
    const reader = stream.getReader();
    const aborted: LanguageModelV3StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      aborted.push(value);
      if (value.type === "text-delta") ac.abort(new Error("stop"));
    }
    expect(errorsOf(aborted)).toHaveLength(1);
    expect((await h.deps.store.get("ses-1"))?.interrupted).toBe(true);
    await h.deps.pool.get("ses-1")!.proc.dispose();

    const h3 = [
      ...h2,
      { role: "assistant" as const, content: [{ type: "text" as const, text: "partial" }] },
      user("follow up after interrupt"),
    ];
    const third = await run(h, opts(h3));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(textOf(third)).toBe("recovered");
    expect(h.recv("session/resume")).toHaveLength(1);
    expect(h.recv("session/resume")[0].message.params.sessionId).toBe("s1");
    expect(h.recv("session/new")).toHaveLength(1);
    const catchUp = promptTexts(h)[2]!;
    expect(catchUp).toHaveLength(1);
    expect(catchUp[0]).toContain("<conversation-checkpoint>");
    expect(catchUp[0]).toContain("follow up after interrupt");
    expect(catchUp[0]).not.toContain("remember alpha");
    expect((await h.deps.store.get("ses-1"))?.interrupted).toBe(false);
  });

  it("does not resume an interrupted session when the user edits the aborted turn", async () => {
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          PROMPT_OK,
          { expect: "session/prompt", notify: [chunk("partial")], delayMs: 0, reply: undefined },
          { expect: "session/cancel", reply: undefined },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("fresh C", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });
    const h1 = [user("remember alpha")];
    await run(h, opts(h1));
    const h2 = [
      ...h1,
      { role: "assistant" as const, content: [{ type: "text" as const, text: "a" }] },
      user("discarded B"),
    ];
    const ac = new AbortController();
    const { stream } = await h.model.doStream(opts(h2, { abortSignal: ac.signal }));
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "text-delta") ac.abort(new Error("stop"));
    }
    await h.deps.pool.get("ses-1")!.proc.dispose();

    // User replaces aborted turn B with C: must open a new session instead of resuming s1 (which saw B).
    const hEdited = [
      ...h1,
      { role: "assistant" as const, content: [{ type: "text" as const, text: "a" }] },
      user("replacement C"),
    ];
    const third = await run(h, opts(hEdited));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(textOf(third)).toBe("fresh C");
    expect(h.recv("session/resume")).toHaveLength(0);
    expect(h.recv("session/new")).toHaveLength(2);
    const replay = promptTexts(h)[2]!;
    expect(replay[0]).toContain("remember alpha");
    expect(replay.join("\n")).toContain("replacement C");
    expect(replay.join("\n")).not.toContain("discarded B");
    expect((await h.deps.store.get("ses-1"))?.agySessionId).toBe("s2");
  });

  it("still recovers pendingTurn after aborting during a delayed session/resume", async () => {
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/resume", delayMs: 120, reply: { models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("recovered after retry")], reply: END },
        ],
      ],
    });
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect((await h.deps.store.get("ses-1"))?.pendingTurn).toBe(true);
    await h.deps.pool.get("ses-1")!.proc.dispose();

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")];
    // First attempt aborts while session/resume is still in flight; pool retains the resumed session.
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error("cancel during resume")), 25);
    const aborted = await run(h, opts(h2, { tools: [READ_TOOL], abortSignal: ac.signal }));
    expect(errorsOf(aborted)).toHaveLength(1);

    // Retry with a tool-result-only delta gets the pooled resumed session (created === false)
    // and must still send the catch-up prompt instead of silently emitting stop.
    const retried = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(retried)).toEqual([]);
    expect(finishOf(retried).finishReason.unified).toBe("stop");
    expect(textOf(retried)).toBe("recovered after retry");
    expect(h.recv("session/resume")).toHaveLength(1);
    expect(h.recv("session/prompt")).toHaveLength(2);
    expect(promptTexts(h)[1]![0]).toContain("file A");
  });

  it("falls back to full replay for legacy pendingTurn records lacking deliveredCount", async () => {
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("legacy replay", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const saved = (await h.deps.store.get("ses-1"))!;
    // Seed a pre-upgrade pendingTurn record without deliveredCount.
    const { deliveredCount: _drop, ...legacy } = saved;
    await h.deps.store.set("ses-1", legacy);
    await h.deps.pool.get("ses-1")!.proc.dispose();

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toEqual([]);
    expect(textOf(second)).toBe("legacy replay");
    expect(h.recv("session/resume")).toHaveLength(0);
    expect(h.recv("session/new")).toHaveLength(2);
    expect(promptTexts(h)[1]![0]).toContain("read a");
    expect(promptTexts(h)[1]![0]).toContain("file A");
  });

  it("preserves trailing user image attachments when recovering a pendingTurn session", async () => {
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/resume", reply: { models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("saw image")], reply: END },
        ],
      ],
    });
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    await h.deps.pool.get("ses-1")!.proc.dispose();

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const h2 = [
      ...h1,
      assistantCall("t1", { path: "a" }),
      toolResult("t1", "file A"),
      {
        role: "user" as const,
        content: [
          { type: "text" as const, text: "inspect this screenshot" },
          { type: "file" as const, mediaType: "image/png", data: pngBytes },
        ],
      },
    ];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toEqual([]);
    expect(textOf(second)).toBe("saw image");
    expect(h.recv("session/resume")).toHaveLength(1);
    const outgoing = h.recv("session/prompt")[1]!.message.params.prompt as Array<Record<string, unknown>>;
    expect(outgoing[0]).toEqual({ type: "text", text: expect.stringContaining("file A") });
    expect(outgoing).toContainEqual({ type: "text", text: "inspect this screenshot" });
    expect(outgoing).toContainEqual({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(pngBytes).toString("base64"),
    });
  });

  it("preserves resumed messageHashes if aborted during the first recovery prompt", async () => {
    const h = harness({
      runs: [
        [INIT, AUTH, NEW, PROMPT_OK],
        [
          INIT,
          AUTH,
          { expect: "session/resume", reply: { models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("partial")], delayMs: 0, reply: undefined },
          { expect: "session/cancel", reply: undefined },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/resume", reply: { models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("recovered 2")], reply: END },
        ],
      ],
    });
    const h1 = [user("remember alpha")];
    await run(h, opts(h1));
    await h.deps.pool.get("ses-1")!.proc.dispose();

    const h2 = [
      ...h1,
      { role: "assistant" as const, content: [{ type: "text" as const, text: "a" }] },
      user("turn 2"),
    ];
    const ac = new AbortController();
    const { stream } = await h.model.doStream(opts(h2, { abortSignal: ac.signal }));
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "text-delta") ac.abort(new Error("stop"));
    }
    const afterAbort = await h.deps.store.get("ses-1");
    expect(afterAbort?.interrupted).toBe(true);
    expect(afterAbort?.messageHashes).toHaveLength(1);
    await h.deps.pool.get("ses-1")!.proc.dispose();

    const third = await run(h, opts(h2));
    expect(errorsOf(third)).toEqual([]);
    expect(textOf(third)).toBe("recovered 2");
    expect(h.recv("session/resume")).toHaveLength(2);
    expect(h.recv("session/new")).toHaveLength(1);
    expect(promptTexts(h)[2]![0]).not.toContain("remember alpha");
  });

  it("falls back to a fresh session and full replay when resuming a pendingTurn session fails", async () => {
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/resume", error: { code: -32602, message: "unknown session" } },
          { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
          { expect: "session/prompt", notify: [chunk("replayed", "agent_message_chunk", "s2")], reply: END },
        ],
      ],
    });
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect((await h.deps.store.get("ses-1"))?.pendingTurn).toBe(true);
    await h.deps.pool.get("ses-1")!.proc.dispose();

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.recv("session/resume")).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(2);
    const replay = promptTexts(h)[1]!;
    expect(replay[0]).toContain("<conversation-checkpoint>");
    expect(replay[0]).toContain("read a");
    expect(replay[0]).toContain("file A");
    expect((await h.deps.store.get("ses-1"))?.agySessionId).toBe("s2");
  });

  it("clears pendingTurn once a tool-calls turn settles so idle restart still uses session/resume", async () => {
    const h = harness({
      runs: [
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            notifyAfter: [chunk("done")],
            reply: END,
          },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/resume", reply: { models: NEW.reply.models } },
          PROMPT_OK,
        ],
      ],
    });
    const h1 = [user("read a")];
    const first = await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    expect((await h.deps.store.get("ses-1"))?.pendingTurn).toBe(true);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect((await h.deps.store.get("ses-1"))?.pendingTurn).toBeUndefined();

    await h.deps.pool.get("ses-1")!.proc.dispose();

    const h3 = [...h2, { role: "assistant" as const, content: [{ type: "text" as const, text: "done" }] }, user("next")];
    const third = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(2);
    expect(h.recv("session/resume")).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(1);
    expect(promptTexts(h)[1]).toEqual(["next"]);
  });

  it("cancels detached follow-up steering turn on reattach and sends steering once without duplication", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("after t1")],
        reply: END,
      },
      {
        expect: "session/prompt",
        notify: [chunk("partial steer")],
        waitCancel: true,
        reply: { stopReason: "cancelled" },
      },
      {
        expect: "session/prompt",
        notify: [chunk("steered once")],
        reply: END,
      },
    ]);
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    // Call 2 resolves t1, drains tool turn, starts follow-up turn for "steer 1", then detaches.
    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    const { stream } = await h.model.doStream(opts(h2, { tools: [READ_TOOL] }));
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "text-delta" && value.delta === "partial steer") break;
    }
    await reader.cancel();

    // Call 3 reattaches with the same prompt: cancels the detached follow-up turn and sends "steer 1" once.
    const raced = await Promise.race([
      run(h, opts(h2, { tools: [READ_TOOL] })),
      new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 1000)),
    ]);
    expect(raced).not.toBe("hung");
    if (raced === "hung") return;
    expect(errorsOf(raced)).toEqual([]);
    expect(finishOf(raced).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/cancel")).toHaveLength(1);
    expect(textOf(raced)).toBe("steered once");
    expect(promptTexts(h)).toEqual([["read a"], ["steer 1"], ["steer 1"]]);
  });

  it("preserves priorDeferred without losing or duplicating when detaching mid-follow-up turn", async () => {
    const claims = trackClaims();
    for (const extraSteer of [false, true]) {
      const h = harness([
        INIT,
        AUTH,
        NEW,
        {
          expect: "session/prompt",
          callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
          callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
          notifyAfter: [chunk("both done")],
          reply: END,
        },
        {
          expect: "session/prompt",
          notify: [chunk("partial deferred")],
          waitCancel: true,
          reply: { stopReason: "cancelled" },
        },
        {
          expect: "session/prompt",
          notify: [chunk("deferred once")],
          reply: END,
        },
      ]);
      const h1 = [user("read a")];
      await run(h, opts(h1, { tools: [READ_TOOL] }));
      const live = h.deps.pool.get("ses-1")!;
      await waitFor(() => claims(live.pending) >= 1);

      const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
      const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
      expect(finishOf(second).finishReason.unified).toBe("tool-calls");
      await waitFor(() => claims(live.pending) >= 2);

      const h3 = [
        ...h2,
        assistantCall("t2", { path: "b" }),
        toolResult("t2", "file B"),
        ...(extraSteer ? [user("steer 2")] : []),
      ];
      const { stream } = await h.model.doStream(opts(h3, { tools: [READ_TOOL] }));
      const reader = stream.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.type === "text-delta" && value.delta === "partial deferred") break;
      }
      await reader.cancel();

      const raced = await Promise.race([
        run(h, opts(h3, { tools: [READ_TOOL] })),
        new Promise<"hung">((resolve) => setTimeout(() => resolve("hung"), 1000)),
      ]);
      expect(raced).not.toBe("hung");
      if (raced === "hung") return;
      expect(errorsOf(raced)).toEqual([]);
      expect(finishOf(raced).finishReason.unified).toBe("stop");
      expect(h.starts()).toHaveLength(1);
      expect(h.recv("session/cancel")).toHaveLength(1);
      expect(textOf(raced)).toBe("deferred once");
      const expectedBlocks = extraSteer ? ["steer 1", "steer 2"] : ["steer 1"];
      expect(promptTexts(h)).toEqual([["read a"], expectedBlocks, expectedBlocks]);
    }
  });

  it("finishes draining resumed tool turn without cancelling when detaching mid-tool-text with priorDeferred", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
        notifyAfter: [chunk("tool text")],
        afterDelayMs: 60,
        reply: END,
      },
      {
        expect: "session/prompt",
        notify: [chunk("steer reply")],
        reply: END,
      },
    ]);
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    await run(h, opts(h2, { tools: [READ_TOOL] }));
    await waitFor(() => claims(live.pending) >= 2);

    // Call 3 resolves t2, receives "tool text", then detaches before the tool turn finishes settling.
    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "file B")];
    const { stream } = await h.model.doStream(opts(h3, { tools: [READ_TOOL] }));
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "text-delta" && value.delta === "tool text") break;
    }
    await reader.cancel();

    // Call 4 reattaches with decisionBlocks = []: must NOT cancel the tool turn, then sends "steer 1" once.
    const fourth = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(fourth)).toEqual([]);
    expect(finishOf(fourth).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(promptTexts(h)).toEqual([["read a"], ["steer 1"]]);
    expect(textOf(fourth)).toBe("steer reply");
  });

  it("does not re-defer priorDeferred or cancel on later detach after a deferred follow-up turn yields tool-calls", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
        notifyAfter: [chunk("both done")],
        reply: END,
      },
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "c" }, toolCallId: "t3" },
        notifyAfter: [chunk("after t3")],
        afterDelayMs: 60,
        reply: END,
      },
    ]);
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    await run(h, opts(h2, { tools: [READ_TOOL] }));
    await waitFor(() => claims(live.pending) >= 2);

    // Call 3 drains t1/t2, sends "steer 1" in a follow-up turn, and pauses on t3 ("tool-calls").
    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "file B")];
    const third = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("tool-calls");
    expect(live.takeDeferredBlocks()).toEqual([]);
    await waitFor(() => claims(live.pending) >= 3);

    // Call 4 resolves t3, reads "after t3", and detaches before the turn finishes settling.
    const h4 = [...h3, assistantCall("t3", { path: "c" }), toolResult("t3", "file C")];
    const { stream } = await h.model.doStream(opts(h4, { tools: [READ_TOOL] }));
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "text-delta" && value.delta === "after t3") break;
    }
    await reader.cancel();

    // Call 5 reattaches: must NOT cancel the settled-from-tool turn and must NOT resend "steer 1".
    const fifth = await run(h, opts(h4, { tools: [READ_TOOL] }));
    expect(errorsOf(fifth)).toEqual([]);
    expect(finishOf(fifth).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(promptTexts(h)).toEqual([["read a"], ["steer 1"]]);
  });

  it("preserves priorDeferred and lateResults when session/set_model rejects mid-step", async () => {
    const claims = trackClaims();
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        {
          expect: "session/prompt",
          callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
          callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
          reply: END,
        },
        { expect: "session/set_model", error: { code: -32603, message: "unsupported model" } },
        { expect: "session/prompt", notify: [chunk("delivered")], reply: END },
      ],
      { deps: { softTimeoutMs: 40 } },
    );
    const h1 = [user("read a")];
    await run(h, opts(h1, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(finishOf(second).finishReason.unified).toBe("tool-calls");
    // Wait for t2 to soft-time-out so t2 becomes a late result when resolved in Call 3.
    await waitFor(() => bridgeTexts(h)[1] === STILL_RUNNING_TEXT);

    const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "late B"), user("steer 2")];
    const badModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const third = await collect((await badModel.doStream(opts(h3, { tools: [READ_TOOL] }))).stream);
    expect(errorsOf(third)).toHaveLength(1);
    expect(errorsOf(third)[0].error.message).toContain("unsupported model");

    // Switching back to the valid model delivers lateResults, priorDeferred, and decisionBlocks once in order.
    const fourth = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(fourth)).toEqual([]);
    expect(finishOf(fourth).finishReason.unified).toBe("stop");
    expect(textOf(fourth)).toBe("delivered");
    expect(promptTexts(h)).toEqual([
      ["read a"],
      ['<tool-result id="t2">\nlate B\n</tool-result>', "steer 1", "steer 2"],
    ]);
  });

  it("aborts promptly when session/set_model stalls in runLocked or step without unhandled rejections", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    extraCleanup.push(async () => {
      process.off("unhandledRejection", onUnhandled);
    });

    // 1. Stalled session/set_model in runLocked (between turns).
    {
      const h = harness([
        INIT,
        AUTH,
        NEW,
        PROMPT_OK,
        { expect: "session/set_model", delayMs: 120, error: { code: -32603, message: "late switch fail" } },
      ]);
      await run(h, opts([user("first")]));
      const switched = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
      const ac = new AbortController();
      const pending = collect(
        (
          await switched.doStream(
            opts([user("first"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("second")], {
              abortSignal: ac.signal,
            }),
          )
        ).stream,
      );
      await waitFor(() => h.recv("session/set_model").length === 1);
      ac.abort(new Error("abort runLocked switch"));
      const raced = await Promise.race([
        pending.then((parts) => ({ kind: "settled" as const, parts })),
        new Promise<{ kind: "hung" }>((resolve) => setTimeout(() => resolve({ kind: "hung" }), 80)),
      ]);
      expect(raced.kind).toBe("settled");
      if (raced.kind !== "settled") return;
      expect(errorsOf(raced.parts).map((e) => e.error.message)).toEqual(["abort runLocked switch"]);
      await new Promise((r) => setTimeout(r, 150));
      expect(unhandled).toEqual([]);
    }

    // 2. Stalled session/set_model in step() preserves priorDeferred and lateResults for recovery.
    {
      const claims = trackClaims();
      const h = harness(
        [
          INIT,
          AUTH,
          NEW,
          {
            expect: "session/prompt",
            callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
            callMcps: [{ tool: "read", args: { path: "b" }, toolCallId: "t2" }],
            reply: END,
          },
          { expect: "session/set_model", delayMs: 120, error: { code: -32603, message: "late step fail" } },
          { expect: "session/prompt", notify: [chunk("after abort")], reply: END },
        ],
        { deps: { softTimeoutMs: 40 } },
      );
      const h1 = [user("read a")];
      await run(h, opts(h1, { tools: [READ_TOOL] }));
      const live = h.deps.pool.get("ses-1")!;
      await waitFor(() => claims(live.pending) >= 1);

      const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
      await run(h, opts(h2, { tools: [READ_TOOL] }));
      await waitFor(() => bridgeTexts(h)[1] === STILL_RUNNING_TEXT);

      const h3 = [...h2, assistantCall("t2", { path: "b" }), toolResult("t2", "late B"), user("steer 2")];
      const switched = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
      const ac = new AbortController();
      const pending = collect((await switched.doStream(opts(h3, { tools: [READ_TOOL], abortSignal: ac.signal }))).stream);
      await waitFor(() => h.recv("session/set_model").length === 1);
      ac.abort(new Error("abort step switch"));

      const raced = await Promise.race([
        pending.then((parts) => ({ kind: "settled" as const, parts })),
        new Promise<{ kind: "hung" }>((resolve) => setTimeout(() => resolve({ kind: "hung" }), 80)),
      ]);
      expect(raced.kind).toBe("settled");
      if (raced.kind !== "settled") return;
      expect(errorsOf(raced.parts).map((e) => e.error.message)).toEqual(["abort step switch"]);

      await new Promise((r) => setTimeout(r, 150));
      expect(unhandled).toEqual([]);

      const fourth = await run(h, opts(h3, { tools: [READ_TOOL] }));
      expect(errorsOf(fourth)).toEqual([]);
      expect(finishOf(fourth).finishReason.unified).toBe("stop");
      expect(textOf(fourth)).toBe("after abort");
      expect(promptTexts(h)).toEqual([
        ["read a"],
        ['<tool-result id="t2">\nlate B\n</tool-result>', "steer 1", "steer 2"],
      ]);
    }
  });

  it("does not re-defer steering blocks when a resumed turn is aborted", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("partial")],
        reply: undefined,
      },
      { expect: "session/cancel", reply: undefined },
    ]);
    const h1 = [user("read a")];
    const first = await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const ac = new AbortController();
    const { stream } = await h.model.doStream(
      opts([...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer aborted")], {
        tools: [READ_TOOL],
        abortSignal: ac.signal,
      }),
    );
    const reader = stream.getReader();
    const parts: LanguageModelV3StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      if (value.type === "text-delta") ac.abort(new Error("stop steering"));
    }
    expect(errorsOf(parts).map((e) => e.error.message)).toEqual(["stop steering"]);
    expect(live.takeDeferredBlocks()).toEqual([]);
  });

  it("preserves prior deferred blocks without duplicating unrecorded steering blocks on reader.cancel() mid-resumed-turn", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        callMcps: [
          { tool: "read", args: { path: "b1" }, toolCallId: "t2a" },
          { tool: "read", args: { path: "b2" }, toolCallId: "t2b" },
        ],
        notifyAfter: [chunk("all done")],
        reply: END,
      },
      {
        expect: "session/prompt",
        notify: [chunk("steered once")],
        reply: END,
      },
    ]);
    const h1 = [user("read a")];
    const first = await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    // Call 2 commits "steer 1" into live.record and defers it while t2a/t2b pause the turn.
    const h2 = [...h1, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("steer 1")];
    const second = await run(h, opts(h2, { tools: [READ_TOOL] }));
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("tool-calls");
    await waitFor(() => claims(live.pending) >= 3);

    // Call 3 resolves only t2a and detaches mid-resumed-turn while waiting on t2b.
    const twoCalls: LanguageModelV3Message = {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "t2a", toolName: "read", input: { path: "b1" } },
        { type: "tool-call", toolCallId: "t2b", toolName: "read", input: { path: "b2" } },
      ],
    };
    const h3Partial = [...h2, twoCalls, toolResult("t2a", "file B1"), user("steer 2")];
    const { stream } = await h.model.doStream(opts(h3Partial, { tools: [READ_TOOL] }));
    const reader = stream.getReader();
    await waitFor(() => bridgeTexts(h).includes("file B1"));
    await reader.cancel();

    // Call 4 reattaches with both tool results and the same "steer 2" message.
    const h4 = [...h2, twoCalls, toolResult("t2a", "file B1"), toolResult("t2b", "file B2"), user("steer 2")];
    const fourth = await run(h, opts(h4, { tools: [READ_TOOL] }));
    expect(errorsOf(fourth)).toEqual([]);
    expect(finishOf(fourth).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(bridgeTexts(h)).toEqual(["file A", "file B1", "file B2"]);
    expect(promptTexts(h)).toEqual([["read a"], ["steer 1", "steer 2"]]);
    expect(textOf(fourth)).toBe("all donesteered once");
  });

  it("does not leak unrecorded steering blocks into a pure interruption after reader.cancel() mid-resumed-turn", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcps: [
          { tool: "read", args: { path: "a" }, toolCallId: "t1a" },
          { tool: "read", args: { path: "b" }, toolCallId: "t1b" },
        ],
        reply: { stopReason: "cancelled" },
      },
      {
        expect: "session/prompt",
        notify: [chunk("interrupted ok")],
        reply: END,
      },
    ]);
    const h1 = [user("read both")];
    const first = await run(h, opts(h1, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 2);

    const twoCalls: LanguageModelV3Message = {
      role: "assistant",
      content: [
        { type: "tool-call", toolCallId: "t1a", toolName: "read", input: { path: "a" } },
        { type: "tool-call", toolCallId: "t1b", toolName: "read", input: { path: "b" } },
      ],
    };
    const h2 = [...h1, twoCalls, toolResult("t1a", "file A"), user("stale steer")];
    const { stream } = await h.model.doStream(opts(h2, { tools: [READ_TOOL] }));
    const reader = stream.getReader();
    await waitFor(() => bridgeTexts(h).includes("file A"));
    await reader.cancel();

    // Next call replaces the prompt with a pure interruption without "stale steer".
    const h3 = [...h1, twoCalls, user("never mind")];
    const third = await run(h, opts(h3, { tools: [READ_TOOL] }));
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/cancel")).toHaveLength(1);
    expect(bridgeTexts(h)).toEqual(["file A", CANCELLED_TEXT]);
    expect(promptTexts(h)).toEqual([["read both"], ["never mind"]]);
    expect(textOf(third)).toBe("interrupted ok");
  });

  it("composes model switching with [tool, user] steering before the follow-up turn", async () => {
    const claims = trackClaims();
    const h = harness([
      INIT,
      AUTH,
      NEW,
      {
        expect: "session/prompt",
        callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
        notifyAfter: [chunk("read done")],
        reply: END,
      },
      { expect: "session/set_model", reply: {} },
      {
        expect: "session/prompt",
        notify: [chunk("steered on new model")],
        reply: END,
      },
    ]);
    const history = [user("read a")];
    await run(h, opts(history, { tools: [READ_TOOL] }));
    await waitFor(() => claims(h.deps.pool.get("ses-1")!.pending) >= 1);

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (
        await switchedModel.doStream(
          opts(
            [...history, assistantCall("t1", { path: "a" }), toolResult("t1", "file A"), user("switch and steer")],
            { tools: [READ_TOOL] },
          ),
        )
      ).stream,
    );
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(0);
    expect(bridgeTexts(h)).toEqual(["file A"]);
    const methods = h
      .entries()
      .filter((e) => e.kind === "recv" && (e.message.method === "session/prompt" || e.message.method === "session/set_model"))
      .map((e) => e.message.method);
    expect(methods).toEqual(["session/prompt", "session/set_model", "session/prompt"]);
    expect(promptTexts(h)).toEqual([["read a"], ["switch and steer"]]);
  });

  it("resolves per-session cwd via resolveCwd for both child process cwd and session/new cwd", async () => {
    const sessionDir = mkdtempSync(path.join(os.tmpdir(), "agy-lm-cwd-"));
    const resolveCwd = vi.fn(async (id: string) => (id === "ses-cwd" ? sessionDir : undefined));
    const h = harness([INIT, AUTH, NEW, PROMPT_OK], { deps: { resolveCwd } });

    const parts = await run(h, opts([user("hi")], {}, "ses-cwd"));
    expect(errorsOf(parts)).toEqual([]);
    expect(resolveCwd).toHaveBeenCalledWith("ses-cwd");
    expect(h.starts()[0].cwd).toBe(realpathSync(sessionDir));
    expect(h.recv("session/new")[0].message.params.cwd).toBe(sessionDir);
  });

  it("replaces the live session and checkpoints history when resolveCwd changes for the same session", async () => {
    const dirA = mkdtempSync(path.join(os.tmpdir(), "agy-lm-move-a-"));
    const dirB = mkdtempSync(path.join(os.tmpdir(), "agy-lm-move-b-"));
    let currentDir = dirA;
    const h = harness(
      {
        runs: [
          [INIT, AUTH, NEW, PROMPT_OK],
          [
            INIT,
            AUTH,
            { ...NEW, reply: { ...NEW.reply, sessionId: "s2" } },
            { expect: "session/prompt", notify: [chunk("ok", "agent_message_chunk", "s2")], reply: END },
          ],
        ],
      },
      { deps: { resolveCwd: async () => currentDir } },
    );

    const first = await run(h, opts([user("first")], {}, "ses-move"));
    expect(errorsOf(first)).toEqual([]);
    expect(h.starts()).toHaveLength(1);
    expect(h.starts()[0].cwd).toBe(realpathSync(dirA));
    expect(h.recv("session/new")[0].message.params.cwd).toBe(dirA);

    currentDir = dirB;
    const second = await run(
      h,
      opts([user("first"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("second")], {}, "ses-move"),
    );
    expect(errorsOf(second)).toEqual([]);
    expect(h.starts()).toHaveLength(2);
    expect(h.starts()[1].cwd).toBe(realpathSync(dirB));
    expect(h.recv("session/new")[1].message.params.cwd).toBe(dirB);
    const prompts = promptTexts(h);
    expect(prompts[1]![0]).toContain("<conversation-checkpoint>");
    expect(prompts[1]![1]).toBe("second");
    expect((await h.deps.store.get("ses-move"))!.agySessionId).toBe("s2");
  });

  it("falls back to deps.cwd when resolveCwd returns empty or rejects", async () => {
    const resolveCwd = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce(new Error("lookup failed"));
    const h = harness([INIT, AUTH, NEW, PROMPT_OK], { deps: { resolveCwd } });

    const first = await run(h, opts([user("first")], {}, "ses-fallback-1"));
    expect(errorsOf(first)).toEqual([]);
    expect(h.starts()[0].cwd).toBe(realpathSync(h.dir));
    expect(h.recv("session/new")[0].message.params.cwd).toBe(h.dir);

    const second = await run(h, opts([user("second")], {}, "ses-fallback-2"));
    expect(errorsOf(second)).toEqual([]);
    expect(h.starts()[1].cwd).toBe(realpathSync(h.dir));
    expect(h.recv("session/new")[1].message.params.cwd).toBe(h.dir);
    expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("lookup failed"));
  });

  it("switches models in place via session/set_model without restarting process or replaying history", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK, { expect: "session/set_model", reply: {} }, PROMPT_OK]);
    const first = await run(h, opts([user("first")]));
    expect(errorsOf(first)).toEqual([]);

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (
        await switchedModel.doStream(
          opts([user("first"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("second")]),
        )
      ).stream,
    );
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/close")).toHaveLength(0);
    expect(h.recv("session/new")).toHaveLength(1);
    expect(h.recv("session/set_model")).toHaveLength(1);
    expect(h.recv("session/set_model")[0].message.params).toEqual({
      sessionId: "s1",
      modelId: "claude-sonnet-4-6",
    });
    expect(promptTexts(h)).toEqual([["first"], ["second"]]);
  });

  it("does not emit redundant session/set_model on subsequent prompts with the same model", async () => {
    const h = harness([INIT, AUTH, NEW, PROMPT_OK, { expect: "session/set_model", reply: {} }, PROMPT_OK, PROMPT_OK]);
    await run(h, opts([user("first")]));

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const h1 = [user("first"), { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }] }, user("second")];
    await collect((await switchedModel.doStream(opts(h1))).stream);

    const h2 = [...h1, { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }] }, user("third")];
    const third = await collect((await switchedModel.doStream(opts(h2))).stream);
    expect(errorsOf(third)).toEqual([]);
    expect(finishOf(third).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/set_model")).toHaveLength(1);
    expect(promptTexts(h)).toEqual([["first"], ["second"], ["third"]]);
  });

  it("resumes stored agy session and switches model after an idle process exit without checkpoint replay", async () => {
    const h = harness({
      runs: [
        [INIT, AUTH, NEW, PROMPT_OK],
        [
          INIT,
          AUTH,
          { expect: "session/resume", reply: { models: NEW.reply.models } },
          { expect: "session/set_model", reply: {} },
          PROMPT_OK,
        ],
      ],
    });
    const history = [user("hi")];
    await run(h, opts(history));
    const live = h.deps.pool.get("ses-1")!;
    await live.proc.dispose();

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (
        await switchedModel.doStream(
          opts([...history, { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("again")]),
        )
      ).stream,
    );
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(2);
    expect(h.recv("session/new")).toHaveLength(1);
    expect(h.recv("session/resume")).toHaveLength(1);
    expect(h.recv("session/resume")[0].message.params.sessionId).toBe("s1");
    expect(h.recv("session/set_model")).toHaveLength(1);
    expect(h.recv("session/set_model")[0].message.params).toEqual({
      sessionId: "s1",
      modelId: "claude-sonnet-4-6",
    });
    expect(promptTexts(h)).toEqual([["hi"], ["again"]]);
  });

  it("opens a new session directly on the new model when editing history while switching model", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      PROMPT_OK,
      CLOSE,
      {
        expect: "session/new",
        reply: {
          sessionId: "s2",
          models: NEW.reply.models,
          modes: { currentModeId: "auto" },
        },
      },
      { expect: "session/set_model", reply: {} },
      { expect: "session/set_config_option", reply: {} },
      { expect: "session/prompt", notify: [chunk("ok", "agent_message_chunk", "s2")], reply: END },
    ]);
    await run(h, opts([user("first")]));

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (
        await switchedModel.doStream(
          opts([user("edited"), { role: "assistant", content: [{ type: "text", text: "x" }] }, user("next")]),
        )
      ).stream,
    );
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/close")[0].message.params).toEqual({ sessionId: "s1" });
    expect(h.recv("session/new")).toHaveLength(2);
    expect(h.recv("session/set_model")).toHaveLength(1);
    expect(h.recv("session/set_model")[0].message.params).toEqual({
      sessionId: "s2",
      modelId: "claude-sonnet-4-6",
    });
    const postNewMethods = h
      .entries()
      .filter((e) => e.kind === "recv" && e.message.params?.sessionId === "s2")
      .map((e) => e.message.method);
    expect(postNewMethods).toEqual(["session/set_model", "session/set_config_option", "session/prompt"]);
    expect((await h.deps.store.get("ses-1"))!.agySessionId).toBe("s2");
  });

  it("switches model before a follow-up turn after a resumed turn settles", async () => {
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        { expect: "session/prompt", callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" }, reply: END },
        { expect: "session/set_model", reply: {} },
        { expect: "session/prompt", notify: [chunk("thanks")], reply: END },
      ],
      { deps: { softTimeoutMs: 20 } },
    );
    const history = [user("read a")];
    const first = await run(h, opts(history, { tools: [READ_TOOL] }));
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    await waitFor(() => bridgeTexts(h)[0] === STILL_RUNNING_TEXT);

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (
        await switchedModel.doStream(
          opts([...history, assistantCall("t1", { path: "a" }), toolResult("t1", "late A")], { tools: [READ_TOOL] }),
        )
      ).stream,
    );
    expect(errorsOf(second)).toEqual([]);
    expect(finishOf(second).finishReason.unified).toBe("stop");
    expect(h.starts()).toHaveLength(1);
    const sessionMethods = h
      .entries()
      .filter((e) => e.kind === "recv" && (e.message.method === "session/prompt" || e.message.method === "session/set_model"))
      .map((e) => e.message.method);
    expect(sessionMethods).toEqual(["session/prompt", "session/set_model", "session/prompt"]);
    expect(h.recv("session/set_model")[0].message.params).toEqual({
      sessionId: "s1",
      modelId: "claude-sonnet-4-6",
    });
    expect(promptTexts(h)[1]![0]).toBe('<tool-result id="t1">\nlate A\n</tool-result>');
  });

  it("invokes onContextLimit from usage_update during session/prompt and ignores invalid sizes", async () => {
    const onContextLimit = vi.fn();
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        {
          expect: "session/prompt",
          notify: [
            {
              method: "session/update",
              params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 100, size: 0 } },
            },
            {
              method: "session/update",
              params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 120, size: -5 } },
            },
            {
              method: "session/update",
              params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 4321, size: 1_048_576 } },
            },
            chunk("ok"),
          ],
          reply: END,
        },
      ],
      { deps: { onContextLimit } },
    );

    const parts = await run(h, opts([user("hi")]));
    expect(errorsOf(parts)).toEqual([]);
    expect(onContextLimit).toHaveBeenCalledTimes(1);
    expect(onContextLimit).toHaveBeenCalledWith("m1", 1_048_576);
  });

  it("invokes onContextLimit with the new modelId when usage_update arrives during session/set_model", async () => {
    const onContextLimit = vi.fn();
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        PROMPT_OK,
        {
          expect: "session/set_model",
          notify: [
            {
              method: "session/update",
              params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 500, size: 1_000_000 } },
            },
          ],
          reply: {},
        },
        PROMPT_OK,
      ],
      { deps: { onContextLimit } },
    );

    const first = await run(h, opts([user("first")]));
    expect(errorsOf(first)).toEqual([]);
    expect(onContextLimit).not.toHaveBeenCalled();

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (
        await switchedModel.doStream(
          opts([user("first"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("second")]),
        )
      ).stream,
    );
    expect(errorsOf(second)).toEqual([]);
    expect(onContextLimit).toHaveBeenCalledTimes(1);
    expect(onContextLimit).toHaveBeenCalledWith("claude-sonnet-4-6", 1_000_000);
  });

  it("does not invoke onContextLimit when session/set_model rejects after emitting usage_update", async () => {
    const onContextLimit = vi.fn();
    const h = harness(
      [
        INIT,
        AUTH,
        NEW,
        PROMPT_OK,
        {
          expect: "session/set_model",
          notify: [
            {
              method: "session/update",
              params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 500, size: 1_000_000 } },
            },
          ],
          error: { code: -32603, message: "unsupported model" },
        },
        {
          expect: "session/prompt",
          notify: [
            {
              method: "session/update",
              params: { sessionId: "s1", update: { sessionUpdate: "usage_update", used: 600, size: 1_048_576 } },
            },
            chunk("still m1"),
          ],
          reply: END,
        },
      ],
      { deps: { onContextLimit } },
    );

    const first = await run(h, opts([user("first")]));
    expect(errorsOf(first)).toEqual([]);

    const switchedModel = new AgyAcpLanguageModel("claude-sonnet-4-6", h.deps);
    const second = await collect(
      (
        await switchedModel.doStream(
          opts([user("first"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("second")]),
        )
      ).stream,
    );
    expect(errorsOf(second)).toHaveLength(1);
    expect(errorsOf(second)[0].error.message).toContain("unsupported model");
    expect(onContextLimit).not.toHaveBeenCalled();
    expect(h.deps.pool.get("ses-1")?.currentModelId).toBe("m1");
    expect(h.deps.pool.get("ses-1")?.config.session.modelId).toBe("m1");

    // Verify temporary listener was unsubscribed and currentModelId remained "m1".
    const third = await run(
      h,
      opts([user("first"), { role: "assistant", content: [{ type: "text", text: "ok" }] }, user("third")]),
    );
    expect(errorsOf(third)).toEqual([]);
    expect(onContextLimit).toHaveBeenCalledTimes(1);
    expect(onContextLimit).toHaveBeenCalledWith("m1", 1_048_576);
  });
});

describe("AgyAcpLanguageModel turn lifecycle", () => {
  const HANGING_TOOL = {
    expect: "session/prompt",
    callMcp: { tool: "read", args: { path: "a" }, toolCallId: "t1" },
  };
  const textOf = (parts: LanguageModelV3StreamPart[]) =>
    parts.filter((p) => p.type === "text-delta").map((p: any) => p.delta);

  it("cancel_ignored_by_agy_respawns_after_grace", async () => {
    const claims = trackClaims();
    const h = harness([INIT, AUTH, NEW, HANGING_TOOL], { deps: { cancelSettleTimeoutMs: 100 } });
    const history = [user("read a")];
    await run(h, opts(history, { tools: [READ_TOOL] }));
    const first = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(first.pending) >= 1);
    writeFileSync(
      path.join(h.dir, "scenario.json"),
      JSON.stringify([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("fresh")], reply: END }]),
    );

    const parts = await run(h, opts([...history, assistantCall("t1", { path: "a" }), user("never mind")], { tools: [READ_TOOL] }));
    expect(errorsOf(parts)).toEqual([]);
    expect(textOf(parts)).toEqual(["fresh"]);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    expect(h.recv("session/cancel")).toHaveLength(1);
    expect(first.dead).toBe(true);
    expect(h.starts()).toHaveLength(2);
    const replay = promptTexts(h)[1]!;
    expect(replay[0]).toContain("<conversation-checkpoint>");
    expect(replay[1]).toBe("never mind");
    expect(h.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("did not settle"));
  });

  it("abort_while_waiting_on_cancelled_turn", async () => {
    const claims = trackClaims();
    const h = harness([INIT, AUTH, NEW, HANGING_TOOL], { deps: { cancelSettleTimeoutMs: 60_000 } });
    const history = [user("read a")];
    await run(h, opts(history, { tools: [READ_TOOL] }));
    const live = h.deps.pool.get("ses-1")!;
    await waitFor(() => claims(live.pending) >= 1);

    const ac = new AbortController();
    const pending = run(
      h,
      opts([...history, assistantCall("t1", { path: "a" }), user("stop")], { tools: [READ_TOOL], abortSignal: ac.signal }),
    );
    await waitFor(() => h.recv("session/cancel").length === 1);
    ac.abort(new Error("user pressed esc"));
    const parts = await pending;
    expect(errorsOf(parts).map((e) => e.error.message)).toEqual(["user pressed esc"]);
    expect(parts.some((p) => p.type === "finish")).toBe(false);
    expect(h.deps.pool.get("ses-1")).toBe(live);
    expect(live.dead).toBe(false);
    expect(h.starts()).toHaveLength(1);
    expect(h.recv("session/prompt")).toHaveLength(1);
  });

  it("overlapping_streams_same_session_serialize", async () => {
    const h = harness([
      INIT,
      AUTH,
      NEW,
      { expect: "session/prompt", delayMs: 100, notify: [chunk("one")], reply: END },
      { expect: "session/prompt", notify: [chunk("two")], reply: END },
    ]);
    const firstHistory = [user("a")];
    const secondHistory = [...firstHistory, { role: "assistant", content: [{ type: "text", text: "one" }] } as const, user("b")];
    const aborted = new AbortController();
    const [a, b, c] = await Promise.all([
      run(h, opts(firstHistory)),
      run(h, opts(secondHistory)),
      (async () => {
        const p = run(h, opts(secondHistory, { abortSignal: aborted.signal }));
        aborted.abort(new Error("waiter aborted"));
        return p;
      })(),
    ]);
    expect(textOf(a)).toEqual(["one"]);
    expect(finishOf(a).finishReason.unified).toBe("stop");
    expect(textOf(b)).toEqual(["two"]);
    expect(finishOf(b).finishReason.unified).toBe("stop");
    expect(errorsOf(c).map((e) => e.error.message)).toEqual(["waiter aborted"]);
    expect(promptTexts(h)).toEqual([["a"], ["b"]]);
    expect(h.starts()).toHaveLength(1);
  });

  it("a cancelled stream releases the session for the next call", async () => {
    const h = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("partial")] }], {
      deps: { cancelSettleTimeoutMs: 100 },
    });
    const { stream } = await h.model.doStream(opts([user("a")]));
    const reader = stream.getReader();
    for (;;) {
      const { value } = await reader.read();
      if (value?.type === "text-delta") break;
    }
    writeFileSync(
      path.join(h.dir, "scenario.json"),
      JSON.stringify([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("again")], reply: END }]),
    );
    await reader.cancel();
    const parts = await run(h, opts([user("a")]));
    expect(textOf(parts)).toEqual(["again"]);
    expect(h.starts()).toHaveLength(2);
  });

  it("cancel_without_abort_keeps_lock_until_settled", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const ensurePlugin = vi.fn(() => gate);
    const h = harness([INIT, AUTH, NEW, PROMPT_OK], { deps: { ensurePlugin } });
    const { stream } = await h.model.doStream(opts([user("a")]));
    await waitFor(() => ensurePlugin.mock.calls.length > 0);
    await stream.cancel();
    // The cancelled step is still inside runLocked: the session must stay locked.
    const probe = lockSession(h.deps.pool, "ses-1", undefined);
    const state = await Promise.race([
      probe.then(() => "acquired"),
      new Promise((resolve) => setTimeout(() => resolve("waiting"), 80)),
    ]);
    expect(state).toBe("waiting");
    open();
    const release = await probe;
    expect(release).toBeTypeOf("function");
    release!();
  });

  it("different_sessions_stay_concurrent", async () => {
    const pool = new AgyProcessPool<LiveSession>();
    const store = new SessionStore(path.join(mkdtempSync(path.join(os.tmpdir(), "agy-lm-store-")), "s.json"));
    const a = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("A streaming")] }], { pool, store });
    const b = harness([INIT, AUTH, NEW, { expect: "session/prompt", notify: [chunk("B done")], reply: END }], { pool, store });
    const ac = new AbortController();
    const { stream } = await a.model.doStream(opts([user("A")], { abortSignal: ac.signal }, "ses-A"));
    const reader = stream.getReader();
    for (;;) {
      const { value } = await reader.read();
      if (value?.type === "text-delta") break;
    }
    // A's step is still open (agy never replies); B on another session must not wait for it.
    const parts = await run(b, opts([user("B")], {}, "ses-B"));
    expect(textOf(parts)).toEqual(["B done"]);
    expect(finishOf(parts).finishReason.unified).toBe("stop");
    ac.abort(new Error("done"));
    const rest: LanguageModelV3StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      rest.push(value);
    }
    expect(errorsOf(rest).map((e) => e.error.message)).toEqual(["done"]);
  });
});

describe("AgyAcpLanguageModel session/fork for OpenCode forked sessions", () => {
  const INIT_FORK = {
    expect: "initialize",
    reply: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {} } } },
  };
  const asst = (text: string): LanguageModelV3Message => ({ role: "assistant", content: [{ type: "text", text }] });
  const textOf = (parts: LanguageModelV3StreamPart[]) =>
    parts
      .filter((p) => p.type === "text-delta")
      .map((p: any) => p.delta)
      .join("");

  it("forks the parent agy session on a tip fork and sends only the delta message", async () => {
    const h = harness({
      runs: [
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-parent", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-parent")], reply: END },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/fork", reply: { sessionId: "s-child", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a2", "agent_message_chunk", "s-child")], reply: END },
          { expect: "session/prompt", notify: [chunk("a3", "agent_message_chunk", "s-child")], reply: END },
        ],
      ],
    });

    const p1 = await run(h, opts([system("SYS"), user("u1")], {}, "ses-parent"));
    expect(textOf(p1)).toBe("a1");

    const c1 = await run(
      h,
      opts([system("SYS"), user("u1"), asst("a1"), user("u2")], {
        headers: { "X-OpenCode-Session-Id": "ses-child", [FORK_HEADER]: "ses-parent" },
      }),
    );
    expect(errorsOf(c1)).toHaveLength(0);
    expect(textOf(c1)).toBe("a2");
    expect(h.recv("session/fork")).toHaveLength(1);
    expect(h.recv("session/fork")[0].message.params.sessionId).toBe("s-parent");
    expect(h.recv("session/new")).toHaveLength(1); // parent only; child used session/fork
    const childPrompt1 = h.recv("session/prompt")[1].message.params;
    expect(childPrompt1).toEqual({ sessionId: "s-child", prompt: [{ type: "text", text: "u2" }] });
    expect((await h.deps.store.get("ses-child"))?.agySessionId).toBe("s-child");

    // Child turn 2 continues directly on s-child without re-forking.
    const c2 = await run(
      h,
      opts([system("SYS"), user("u1"), asst("a1"), user("u2"), asst("a2"), user("u3")], {
        headers: { "X-OpenCode-Session-Id": "ses-child", [FORK_HEADER]: "ses-parent" },
      }),
    );
    expect(textOf(c2)).toBe("a3");
    expect(h.recv("session/fork")).toHaveLength(1);
    expect(h.recv("session/prompt")[2].message.params).toEqual({
      sessionId: "s-child",
      prompt: [{ type: "text", text: "u3" }],
    });
  });

  it("skips session/fork on a mid-conversation fork and replays only the kept branch", async () => {
    const h = harness({
      runs: [
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-parent", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-parent")], reply: END },
          { expect: "session/prompt", notify: [chunk("a2", "agent_message_chunk", "s-parent")], reply: END },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-branch", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("b2", "agent_message_chunk", "s-branch")], reply: END },
        ],
      ],
    });

    await run(h, opts([system("SYS"), user("u1")], {}, "ses-parent"));
    await run(h, opts([system("SYS"), user("u1"), asst("a1"), user("u2")], {}, "ses-parent"));

    // Forked after u1/a1 (before u2): parent agy session already contains u2/a2 so must NOT fork.
    const branch = await run(
      h,
      opts([system("SYS"), user("u1"), asst("a1"), user("branch-q")], {
        headers: { "X-OpenCode-Session-Id": "ses-branch", [FORK_HEADER]: "ses-parent" },
      }),
    );
    expect(errorsOf(branch)).toHaveLength(0);
    expect(textOf(branch)).toBe("b2");
    expect(h.recv("session/fork")).toHaveLength(0);
    expect(h.recv("session/new")).toHaveLength(2);
    const branchPrompt = h.recv("session/prompt")[2].message.params.prompt;
    expect(branchPrompt[0].text).toContain("<conversation-checkpoint>");
    expect(branchPrompt[0].text).toContain("u1");
    expect(branchPrompt[0].text).not.toContain("u2");
    expect(branchPrompt[1]).toEqual({ type: "text", text: "branch-q" });
  });

  it("falls back to session/new with full checkpoint replay when session/fork fails or is unsupported", async () => {
    // 1. session/fork returns -32002 (expired/unknown parent session) -> fallback to session/new + replay
    const h1 = harness({
      runs: [
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-parent", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-parent")], reply: END },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/fork", error: { code: -32002, message: "session not found" } },
          { expect: "session/new", reply: { sessionId: "s-fallback", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a2", "agent_message_chunk", "s-fallback")], reply: END },
        ],
      ],
    });
    await run(h1, opts([system("SYS"), user("u1")], {}, "ses-parent"));
    const c1 = await run(
      h1,
      opts([system("SYS"), user("u1"), asst("a1"), user("u2")], {
        headers: { "X-OpenCode-Session-Id": "ses-child", [FORK_HEADER]: "ses-parent" },
      }),
    );
    expect(errorsOf(c1)).toHaveLength(0);
    expect(textOf(c1)).toBe("a2");
    expect(h1.recv("session/fork")).toHaveLength(1);
    expect(h1.recv("session/new")).toHaveLength(2);
    expect(h1.recv("session/prompt")[1].message.params.prompt[0].text).toContain("<conversation-checkpoint>");
    expect(h1.deps.log).toHaveBeenCalledWith("warn", expect.stringContaining("session/fork failed"));

    // 2. Older agy without sessionCapabilities.fork -> skips session/fork and replays cleanly
    const h2 = harness({
      runs: [
        [
          INIT,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-parent", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-parent")], reply: END },
        ],
        [
          INIT,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-old", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a2", "agent_message_chunk", "s-old")], reply: END },
        ],
      ],
    });
    await run(h2, opts([system("SYS"), user("u1")], {}, "ses-parent"));
    const c2 = await run(
      h2,
      opts([system("SYS"), user("u1"), asst("a1"), user("u2")], {
        headers: { "X-OpenCode-Session-Id": "ses-child", [FORK_HEADER]: "ses-parent" },
      }),
    );
    expect(errorsOf(c2)).toHaveLength(0);
    expect(textOf(c2)).toBe("a2");
    expect(h2.recv("session/fork")).toHaveLength(0);
    expect(h2.recv("session/prompt")[1].message.params.prompt[0].text).toContain("<conversation-checkpoint>");
  });

  it("skips session/fork when parent fingerprint differs or parent has an in-flight turn", async () => {
    // 1. Fingerprint mismatch (different system prompt) -> session/new + replay
    const h1 = harness({
      runs: [
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-parent", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-parent")], reply: END },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-child", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a2", "agent_message_chunk", "s-child")], reply: END },
        ],
      ],
    });
    await run(h1, opts([system("SYS-A"), user("u1")], {}, "ses-parent"));
    const c1 = await run(
      h1,
      opts([system("SYS-B"), user("u1"), asst("a1"), user("u2")], {
        headers: { "X-OpenCode-Session-Id": "ses-child", [FORK_HEADER]: "ses-parent" },
      }),
    );
    expect(textOf(c1)).toBe("a2");
    expect(h1.recv("session/fork")).toHaveLength(0);

    // 2. Parent has an active in-flight turn -> child skips session/fork instead of racing
    const pool = new AgyProcessPool<LiveSession>();
    const store = new SessionStore(path.join(mkdtempSync(path.join(os.tmpdir(), "agy-fork-busy-")), "s.json"));
    const parent = harness(
      [
        INIT_FORK,
        AUTH,
        { expect: "session/new", reply: { sessionId: "s-parent", models: NEW.reply.models } },
        { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-parent")], reply: END },
        { expect: "session/prompt", notify: [chunk("streaming", "agent_message_chunk", "s-parent")] },
      ],
      { pool, store },
    );
    const child = harness(
      [
        INIT_FORK,
        AUTH,
        { expect: "session/new", reply: { sessionId: "s-child", models: NEW.reply.models } },
        { expect: "session/prompt", notify: [chunk("child-ok", "agent_message_chunk", "s-child")], reply: END },
      ],
      { pool, store, deps: { cwd: parent.dir } },
    );
    await run(parent, opts([system("SYS"), user("u1")], {}, "ses-parent"));
    const ac = new AbortController();
    const { stream } = await parent.model.doStream(
      opts([system("SYS"), user("u1"), asst("a1"), user("busy")], { abortSignal: ac.signal }, "ses-parent"),
    );
    const reader = stream.getReader();
    for (;;) {
      const { value } = await reader.read();
      if (value?.type === "text-delta") break;
    }
    const c2 = await run(
      child,
      opts([system("SYS"), user("u1"), asst("a1"), user("u2")], {
        headers: { "X-OpenCode-Session-Id": "ses-child", [FORK_HEADER]: "ses-parent" },
      }),
    );
    expect(textOf(c2)).toBe("child-ok");
    expect(child.recv("session/fork")).toHaveLength(0);
    ac.abort(new Error("stop"));
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
  });
});

describe("AgyAcpLanguageModel session/fork for compaction and generate side calls", () => {
  const INIT_FORK = {
    expect: "initialize",
    reply: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { fork: {} } } },
  };
  const asst = (text: string): LanguageModelV3Message => ({ role: "assistant", content: [{ type: "text", text }] });
  const textOf = (parts: LanguageModelV3StreamPart[]) =>
    parts
      .filter((p) => p.type === "text-delta")
      .map((p: any) => p.delta)
      .join("");
  const sideHeaders = (kind: string, session = "ses-1") => ({
    headers: { "X-OpenCode-Session-Id": session, "X-OpenCode-Request-Kind": kind },
  });

  it("forks primary session on opencode-side for compaction and reuses the warm process for generate", async () => {
    const worktree = mkdtempSync(path.join(os.tmpdir(), "agy-side-wt-"));
    const h = harness(
      {
        runs: [
          [
            INIT_FORK,
            AUTH,
            { expect: "session/new", reply: { sessionId: "s-primary", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-primary")], reply: END },
          ],
          [
            INIT_FORK,
            AUTH,
            { expect: "session/fork", reply: { sessionId: "s-compact", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("## Objective\nDone", "agent_message_chunk", "s-compact")], reply: END },
            CLOSE,
            { expect: "session/fork", reply: { sessionId: "s-gen", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("Status OK", "agent_message_chunk", "s-gen")], reply: END },
            CLOSE,
          ],
        ],
      },
      { deps: { resolveCwd: () => worktree } },
    );

    await run(h, opts([system("Primary sys"), user("u1")], {}, "ses-1"));
    const beforeStore = await h.deps.store.get("ses-1");

    // 1. Compaction spawns opencode-side, forks s-primary, sends only the compaction template, and closes the fork.
    const compact = await run(
      h,
      opts([system("Primary sys"), user("u1"), asst("a1"), user("Compact using template")], sideHeaders("compaction")),
    );
    expect(errorsOf(compact)).toHaveLength(0);
    expect(textOf(compact)).toBe("## Objective\nDone");
    expect(h.starts()).toHaveLength(2);
    expect(h.starts()[1].argv).toEqual([...AGY_SIDE_SPAWN_ARGS]);
    expect(h.deps.pool.get(SIDE_POOL_KEY)?.bridge).toBeUndefined();
    expect(h.recv("session/fork")[0].message.params).toEqual({
      sessionId: "s-primary",
      cwd: worktree,
      mcpServers: [],
      _meta: {
        antigravity: {
          systemPrompt: { append: `${COMPACTION_SYSTEM_TEXT}\n\n${SIDE_CALL_SYSTEM_TEXT}` },
        },
      },
    });
    expect(h.recv("session/prompt")[1].message.params).toEqual({
      sessionId: "s-compact",
      prompt: [{ type: "text", text: "Compact using template" }],
    });
    expect(h.recv("session/close")[0].message.params).toEqual({ sessionId: "s-compact" });
    expect(await h.deps.store.get("ses-1")).toEqual(beforeStore);

    // 2. ctx.session.generate reuses the same warm opencode-side process and forks s-primary with caller system prompt.
    const gen = await run(
      h,
      opts([system("Gen sys"), user("u1"), asst("a1"), user("Summarize status")], sideHeaders("generate")),
    );
    expect(errorsOf(gen)).toHaveLength(0);
    expect(textOf(gen)).toBe("Status OK");
    expect(h.starts()).toHaveLength(2);
    expect(h.recv("session/fork")).toHaveLength(2);
    expect(h.recv("session/fork")[1].message.params._meta.antigravity.systemPrompt.append).toBe(
      `Gen sys\n\n${SIDE_CALL_SYSTEM_TEXT}`,
    );
    expect(h.recv("session/prompt")[2].message.params).toEqual({
      sessionId: "s-gen",
      prompt: [{ type: "text", text: "Summarize status" }],
    });
    expect(h.recv("session/close").map((e) => e.message.params.sessionId)).toEqual(["s-compact", "s-gen"]);
    expect(await h.deps.store.get("ses-1")).toEqual(beforeStore);
  });

  it("falls back to session/new with full checkpoint when compaction session/fork fails, and skips re-forking on retry", async () => {
    const h = harness({
      runs: [
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-primary", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-primary")], reply: END },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/fork", error: { code: -32002, message: "session not found" } },
          { expect: "session/new", reply: { sessionId: "s-fb-1", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("thinking...", "agent_thought_chunk", "s-fb-1")], reply: END },
          CLOSE,
          // Retry after empty reply must NOT call session/fork again.
          { expect: "session/new", reply: { sessionId: "s-fb-2", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("Summary", "agent_message_chunk", "s-fb-2")], reply: END },
          CLOSE,
        ],
      ],
    });

    await run(h, opts([system("SYS"), user("u1")], {}, "ses-1"));
    const compact = await run(
      h,
      opts([system("SYS"), user("u1"), asst("a1"), user("Compact now")], sideHeaders("compaction")),
    );
    expect(errorsOf(compact)).toHaveLength(0);
    expect(textOf(compact)).toBe("Summary");
    expect(h.recv("session/fork")).toHaveLength(1);
    expect(h.recv("session/new")).toHaveLength(3); // primary + s-fb-1 + s-fb-2
    expect(h.recv("session/prompt")[1].message.params.prompt[0].text).toContain("<conversation-checkpoint>");
    expect(h.recv("session/prompt")[2].message.params.prompt[0].text).toContain("<conversation-checkpoint>");
    expect(h.recv("session/close").map((e) => e.message.params.sessionId)).toEqual(["s-fb-1", "s-fb-2"]);
  });

  it("retries a thinking-only forked compaction by re-forking on the warm side process", async () => {
    const h = harness({
      runs: [
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-primary", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-primary")], reply: END },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/fork", reply: { sessionId: "s-f1", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("hmm", "agent_thought_chunk", "s-f1")], reply: END },
          CLOSE,
          { expect: "session/fork", reply: { sessionId: "s-f2", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("Compacted", "agent_message_chunk", "s-f2")], reply: END },
          CLOSE,
        ],
      ],
    });

    await run(h, opts([system("SYS"), user("u1")], {}, "ses-1"));
    const compact = await run(
      h,
      opts([system("SYS"), user("u1"), asst("a1"), user("Compact now")], sideHeaders("compaction")),
    );
    expect(errorsOf(compact)).toHaveLength(0);
    expect(textOf(compact)).toBe("Compacted");
    expect(h.recv("session/fork")).toHaveLength(2);
    expect(h.recv("session/prompt")[1].message.params).toEqual({
      sessionId: "s-f1",
      prompt: [{ type: "text", text: "Compact now" }],
    });
    expect(h.recv("session/prompt")[2].message.params).toEqual({
      sessionId: "s-f2",
      prompt: [{ type: "text", text: "Compact now" }],
    });
    expect(h.recv("session/close").map((e) => e.message.params.sessionId)).toEqual(["s-f1", "s-f2"]);
  });

  it("skips session/fork for title calls, unrelated generate prompts, mutated history, or auth mismatch", async () => {
    let authIdentity = "acct-1";
    const h = harness(
      {
        runs: [
          [
            INIT_FORK,
            AUTH,
            { expect: "session/new", reply: { sessionId: "s-primary", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-primary")], reply: END },
          ],
          [
            INIT_FORK,
            AUTH,
            // 1. title call (even with matching prefix) -> session/new
            { expect: "session/new", reply: { sessionId: "s-title", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("Title", "agent_message_chunk", "s-title")], reply: END },
            CLOSE,
            // 2. standalone generate (prefix mismatch) -> session/new
            { expect: "session/new", reply: { sessionId: "s-standalone", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("Standalone", "agent_message_chunk", "s-standalone")], reply: END },
            CLOSE,
            // 3. compaction with pruned/mutated earlier message -> session/new
            { expect: "session/new", reply: { sessionId: "s-pruned", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("Pruned", "agent_message_chunk", "s-pruned")], reply: END },
            CLOSE,
          ],
          [
            INIT_FORK,
            AUTH,
            // 4. compaction after auth changed -> new side process + session/new (not session/fork!)
            { expect: "session/new", reply: { sessionId: "s-auth2", models: NEW.reply.models } },
            { expect: "session/prompt", notify: [chunk("Auth2", "agent_message_chunk", "s-auth2")], reply: END },
            CLOSE,
          ],
        ],
      },
      { deps: { auth: async () => ({ method: "oauth-personal", identity: authIdentity }) } },
    );

    await run(h, opts([system("SYS"), user("u1")], {}, "ses-1"));
    expect(
      textOf(await run(h, opts([system("Title"), user("u1"), asst("a1"), user("Name it")], sideHeaders("title")))),
    ).toBe("Title");
    expect(textOf(await run(h, opts([system("Gen"), user("unrelated")], sideHeaders("generate"))))).toBe("Standalone");
    expect(
      textOf(
        await run(h, opts([system("SYS"), user("u1-pruned"), asst("a1"), user("Compact")], sideHeaders("compaction"))),
      ),
    ).toBe("Pruned");

    authIdentity = "acct-2";
    expect(
      textOf(await run(h, opts([system("SYS"), user("u1"), asst("a1"), user("Compact")], sideHeaders("compaction")))),
    ).toBe("Auth2");
    expect(h.recv("session/fork")).toHaveLength(0);
  });

  it("respawns a dead warm side process when session/fork hits a closed pipe", async () => {
    const h = harness({
      runs: [
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-primary", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("a1", "agent_message_chunk", "s-primary")], reply: END },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/new", reply: { sessionId: "s-title", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("T", "agent_message_chunk", "s-title")], reply: END },
          CLOSE,
          // Warm side process exits right when session/fork arrives.
          { expect: "session/fork", exit: 1 },
        ],
        [
          INIT_FORK,
          AUTH,
          { expect: "session/fork", reply: { sessionId: "s-compact", models: NEW.reply.models } },
          { expect: "session/prompt", notify: [chunk("Recovered", "agent_message_chunk", "s-compact")], reply: END },
          CLOSE,
        ],
      ],
    });

    await run(h, opts([system("SYS"), user("u1")], {}, "ses-1"));
    await run(h, opts([system("Title"), user("u1")], sideHeaders("title")));
    const compact = await run(
      h,
      opts([system("SYS"), user("u1"), asst("a1"), user("Compact now")], sideHeaders("compaction")),
    );
    expect(errorsOf(compact)).toHaveLength(0);
    expect(textOf(compact)).toBe("Recovered");
    expect(h.starts()).toHaveLength(3);
    expect(h.recv("session/fork")).toHaveLength(2);
    expect(h.recv("session/prompt")[2].message.params).toEqual({
      sessionId: "s-compact",
      prompt: [{ type: "text", text: "Compact now" }],
    });
  });
});

async function waitForRecord(h: Harness, pred: (r: any) => boolean) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const r = await h.deps.store.get("ses-1");
    if (pred(r)) return r!;
    if (Date.now() > deadline) throw new Error("record wait timed out");
    await new Promise((res) => setTimeout(res, 10));
  }
}
