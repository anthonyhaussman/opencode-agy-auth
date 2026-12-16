import { describe, expect, it } from "vitest";
import { ALLOWED_BUILTINS } from "../../src/acp/constants";
import {
  StreamMapper,
  cancelledCallText,
  classifyToolCall,
  mapStopReason,
  mapUsage,
  stripToolSummary,
} from "../../src/acp/stream-map";
import type { AcpSessionUpdate } from "../../src/acp/process";

const msg = (text: string): AcpSessionUpdate => ({
  sessionUpdate: "agent_message_chunk",
  content: { type: "text", text },
});
const thought = (text: string): AcpSessionUpdate => ({
  sessionUpdate: "agent_thought_chunk",
  content: { type: "text", text },
});
const bridgeCall = (id = "t1"): AcpSessionUpdate => ({
  sessionUpdate: "tool_call",
  toolCallId: id,
  name: "call_mcp_tool",
  rawInput: {
    ServerName: "opencode-bridge_bridge",
    ToolName: "read",
    Arguments: { path: "a", toolSummary: "x" },
    toolSummary: "x",
  },
});

describe("agy 429 chat text", () => {
  const RETRY = "\n⚠ API error (attempt 1): RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n";
  const FINAL = "\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n";

  it("drops retry lines and keeps text that follows", () => {
    const m = new StreamMapper();
    expect(m.map(msg(RETRY)).parts).toEqual([]);
    const parts = m.map(msg("Hello")).parts;
    expect(parts.map((p) => p.type)).toEqual(["text-start", "text-delta"]);
    expect(m.rateLimit).toBeUndefined();
  });

  it("records the final give-up line instead of emitting it", () => {
    const m = new StreamMapper();
    expect(m.map(msg(FINAL)).parts).toEqual([]);
    expect(m.rateLimit).toBe("RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).");
  });

  it.each([
    ["\n⚠ 5-hour usage limit reached\n", "5-hour usage limit reached"],
    ["\n⚠ 5-hour third-party usage limit reached\n", "5-hour third-party usage limit reached"],
    ["\n⚠ Usage limit reached. Try again later.\n", "Usage limit reached. Try again later."],
    ["\n⚠ NON_RETRYABLE_QUOTA_EXCEEDED: quota exhausted\n", "NON_RETRYABLE_QUOTA_EXCEEDED: quota exhausted"],
    ["\n⚠ third-party quota reached\n", "third-party quota reached"],
    ["\n⚠ Third-party quota reached. Try again later.\n", "Third-party quota reached. Try again later."],
    ["\n⚠ individual quota reached\n", "individual quota reached"],
  ])("records rolling usage limit warning %j instead of emitting it", (chunkText, expected) => {
    const m = new StreamMapper();
    expect(m.map(msg(chunkText)).parts).toEqual([]);
    expect(m.rateLimit).toBe(expected);
  });

  it("leaves ordinary text mentioning usage limit reached alone", () => {
    const m = new StreamMapper();
    expect(m.map(msg("The 5-hour usage limit reached error stops retries.")).parts).toHaveLength(2);
    expect(m.map(msg("\n⚠ Note: check usage limit reached docs\n")).parts).toHaveLength(1);
    expect(m.map(msg("\n⚠ Note: check third-party quota reached docs\n")).parts).toHaveLength(1);
    expect(m.rateLimit).toBeUndefined();
  });

  it("leaves ordinary text mentioning 429 alone", () => {
    const m = new StreamMapper();
    expect(m.map(msg("HTTP 429 means too many requests")).parts).toHaveLength(2);
    expect(m.rateLimit).toBeUndefined();
  });

  it.each([
    "\n⚠ API error (attempt 1): UNAVAILABLE (code 503): Service unavailable.\n",
    "\n⚠ API error (attempt 2): INTERNAL (code 500): Internal error encountered.\n",
    "\n⚠ API error (attempt 3): DEADLINE_EXCEEDED: Request timed out.\n",
    "\n⚠ API error (attempt 1): OVERLOADED: Model overloaded.\n",
    "\n⚠ API error (attempt 2): Bad gateway (code 502): upstream failed.\n",
    "\n⚠ API error (attempt 1): Gateway timeout (code 504)\n",
  ])("drops transient retry notice %j while keeping normal text", (notice) => {
    const m = new StreamMapper();
    expect(m.map(msg(notice)).parts).toEqual([]);
    expect(m.rateLimit).toBeUndefined();
    const parts = m.map(msg("Normal reply")).parts;
    expect(parts.map((p) => p.type)).toEqual(["text-start", "text-delta"]);
  });

  it("does not suppress non-transient API errors or ordinary 503 text", () => {
    const m = new StreamMapper();
    expect(m.map(msg("⚠ API error (attempt 1): INVALID_ARGUMENT (code 400): bad input")).parts).toHaveLength(2);
    expect(m.map(msg("Server returned UNAVAILABLE (code 503)")).parts).toHaveLength(1);
    expect(m.rateLimit).toBeUndefined();
  });
});

describe("text and reasoning blocks", () => {
  it("accepts agy 1.5.28 step-keyed messageId on message and thought chunks", () => {
    const m = new StreamMapper();
    const withId = (u: AcpSessionUpdate): AcpSessionUpdate => ({ ...u, messageId: "step-3" }) as AcpSessionUpdate;
    const t = m.map(withId(thought("hmm"))).parts;
    const a = m.map(withId(msg("he"))).parts;
    const b = m.map(withId(msg("llo"))).parts;
    expect(t.map((p) => p.type)).toEqual(["reasoning-start", "reasoning-delta"]);
    expect(a.map((p) => p.type)).toEqual(["reasoning-end", "text-start", "text-delta"]);
    expect(b.map((p) => p.type)).toEqual(["text-delta"]);
  });

  it("groups consecutive chunks and closes on flush", () => {
    const m = new StreamMapper();
    const a = m.map(msg("he")).parts;
    const b = m.map(msg("llo")).parts;
    const end = m.flush();
    expect(a.map((p) => p.type)).toEqual(["text-start", "text-delta"]);
    expect(b.map((p) => p.type)).toEqual(["text-delta"]);
    expect(end.map((p) => p.type)).toEqual(["text-end"]);
    const id = (a[0] as any).id;
    expect((a[1] as any).id).toBe(id);
    expect((b[0] as any).id).toBe(id);
    expect((end[0] as any).id).toBe(id);
    expect(m.flush()).toEqual([]);
  });

  it("switches between text and reasoning with unique ids", () => {
    const m = new StreamMapper();
    const p1 = m.map(msg("a")).parts;
    const p2 = m.map(thought("b")).parts;
    const p3 = m.map(msg("c")).parts;
    expect(p2.map((p) => p.type)).toEqual(["text-end", "reasoning-start", "reasoning-delta"]);
    expect(p3.map((p) => p.type)).toEqual(["reasoning-end", "text-start", "text-delta"]);
    const ids = [(p1[0] as any).id, (p2[1] as any).id, (p3[1] as any).id];
    expect(new Set(ids).size).toBe(3);
    expect(m.flush().map((p) => p.type)).toEqual(["text-end"]);
  });

  it("ignores empty or non-text chunks", () => {
    const m = new StreamMapper();
    expect(m.map({ sessionUpdate: "agent_message_chunk", content: { type: "image" } }).parts).toEqual([]);
    expect(m.map(msg("")).parts).toEqual([]);
    expect(m.flush()).toEqual([]);
  });

  it("prefixes text and reasoning block ids when idPrefix is given", () => {
    const m = new StreamMapper("r1-");
    const r = m.map(thought("hmm")).parts;
    const t = m.map(msg("hi")).parts;
    const end = m.flush();
    expect(r).toEqual([
      { type: "reasoning-start", id: "r1-reasoning-0" },
      { type: "reasoning-delta", id: "r1-reasoning-0", delta: "hmm" },
    ]);
    expect(t).toEqual([
      { type: "reasoning-end", id: "r1-reasoning-0" },
      { type: "text-start", id: "r1-text-1" },
      { type: "text-delta", id: "r1-text-1", delta: "hi" },
    ]);
    expect(end).toEqual([{ type: "text-end", id: "r1-text-1" }]);
  });
});

describe("bridge calls", () => {
  it("detects a bridge call and closes open text", () => {
    const m = new StreamMapper();
    m.map(msg("x"));
    const ev = m.map(bridgeCall());
    expect(ev.parts.map((p) => p.type)).toEqual(["text-end", "tool-call"]);
    const tc = ev.parts[1] as any;
    expect(tc.toolCallId).toBe("t1");
    expect(tc.toolName).toBe("read");
    expect(tc.input).toBe(JSON.stringify({ path: "a" }));
    expect(tc.providerExecuted).toBeUndefined();
    expect(ev.bridgeCall).toEqual({ callId: "t1", toolName: "read", input: { path: "a" } });
    expect(ev.violation).toBeUndefined();
  });

  it("ignores updates for bridge calls", () => {
    const m = new StreamMapper();
    m.map(bridgeCall());
    const ev = m.map({
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      rawOutput: "ok",
    });
    expect(ev.parts).toEqual([]);
  });

  it("does not duplicate a re-sent tool_call", () => {
    const m = new StreamMapper();
    m.map(bridgeCall());
    const ev = m.map(bridgeCall());
    expect(ev.parts).toEqual([]);
    expect(ev.bridgeCall).toBeUndefined();
  });

  it("defaults input to {} when Arguments absent", () => {
    const c = classifyToolCall({
      toolCallId: "t",
      name: "call_mcp_tool",
      rawInput: { ServerName: "opencode-bridge_bridge", ToolName: "x" },
    });
    expect(c).toEqual({ kind: "bridge", call: { callId: "t", toolName: "x", input: {} } });
  });
});

describe("builtins", () => {
  it("classifies built-in read_file as a violation", () => {
    expect(classifyToolCall({ toolCallId: "t", name: "read_file", rawInput: { Path: "/x/.env" } })).toEqual({
      kind: "violation",
      toolName: "read_file",
    });
  });

  it.each([...ALLOWED_BUILTINS])("maps %s as provider-executed with a result", (name) => {
    const m = new StreamMapper();
    const ev = m.map({ sessionUpdate: "tool_call", toolCallId: "b1", name, rawInput: { p: 1 } });
    expect(ev.parts).toEqual([
      { type: "tool-call", toolCallId: "b1", toolName: name, input: '{"p":1}', providerExecuted: true },
    ]);
    const res = m.map({
      sessionUpdate: "tool_call_update",
      toolCallId: "b1",
      status: "completed",
      rawOutput: "raw",
      content: [{ type: "content", content: { type: "text", text: "body" } }],
    });
    expect(res.parts).toEqual([
      { type: "tool-result", toolCallId: "b1", toolName: name, result: "body" },
    ]);
    // result emitted once
    expect(m.map({ sessionUpdate: "tool_call_update", toolCallId: "b1", status: "completed" }).parts).toEqual([]);
  });

  it("falls back to rawOutput string, then JSON, then empty", () => {
    const run = (extra: Record<string, unknown>) => {
      const m = new StreamMapper();
      m.map({ sessionUpdate: "tool_call", toolCallId: "b", name: "manage_task" });
      return (m.map({ sessionUpdate: "tool_call_update", toolCallId: "b", status: "completed", ...extra } as any)
        .parts[0] as any).result;
    };
    expect(run({ rawOutput: "s" })).toBe("s");
    expect(run({ rawOutput: { jsonrpc: "2.0" } })).toBe('{"jsonrpc":"2.0"}');
    expect(run({})).toBe("");
  });

  it("marks failed results as errors", () => {
    const m = new StreamMapper();
    m.map({ sessionUpdate: "tool_call", toolCallId: "b", name: "manage_task" });
    const ev = m.map({ sessionUpdate: "tool_call_update", toolCallId: "b", status: "failed", rawOutput: "boom" });
    expect((ev.parts[0] as any).isError).toBe(true);
    expect((ev.parts[0] as any).result).toBe("boom");
  });

  it("emits nothing for in-progress or unknown-id updates", () => {
    const m = new StreamMapper();
    m.map({ sessionUpdate: "tool_call", toolCallId: "b", name: "manage_task" });
    expect(m.map({ sessionUpdate: "tool_call_update", toolCallId: "b", status: "in_progress" }).parts).toEqual([]);
    expect(m.map({ sessionUpdate: "tool_call_update", toolCallId: "zz", status: "completed" }).parts).toEqual([]);
  });

  it("closes provider calls agy never finished when the turn ends", () => {
    const m = new StreamMapper();
    m.map({ sessionUpdate: "tool_call", toolCallId: "a", name: "manage_task" });
    m.map({ sessionUpdate: "tool_call", toolCallId: "b", name: "list_resources" });
    m.map({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed", rawOutput: "ok" });
    m.map(msg("done"));
    expect(m.finish()).toEqual([
      { type: "text-end", id: "text-0" },
      {
        type: "tool-result",
        toolCallId: "b",
        toolName: "list_resources",
        result: "agy did not report a result for list_resources",
        isError: true,
      },
    ]);
    expect(m.finish()).toEqual([]);
  });

  it("keeps provider calls open on a plain flush", () => {
    const m = new StreamMapper();
    m.map({ sessionUpdate: "tool_call", toolCallId: "b", name: "manage_task" });
    expect(m.flush()).toEqual([]);
    expect((m.finish()[0] as any).toolCallId).toBe("b");
  });

  it("does not duplicate a re-sent builtin tool_call", () => {
    const m = new StreamMapper();
    const tc: AcpSessionUpdate = { sessionUpdate: "tool_call", toolCallId: "b", name: "manage_task" };
    m.map(tc);
    expect(m.map(tc).parts).toEqual([]);
  });

  it("closes a builtin call that arrives already failed with the sibling-cancel text", () => {
    const m = new StreamMapper();
    const ev = m.map({ sessionUpdate: "tool_call", toolCallId: "c", name: "manage_task", status: "failed" });
    expect(ev.parts).toHaveLength(2);
    expect(ev.parts[1]).toEqual({
      type: "tool-result",
      toolCallId: "c",
      toolName: "manage_task",
      result: cancelledCallText("manage_task"),
      isError: true,
    });
    expect(cancelledCallText("manage_task")).toContain("OpenCode read tool");
    expect(cancelledCallText("manage_task")).not.toContain("outside the workspace");
    expect(m.finish()).toEqual([]);
  });

  it("closes a builtin call that arrives already completed with its output", () => {
    const m = new StreamMapper();
    const ev = m.map({ sessionUpdate: "tool_call", toolCallId: "c", name: "manage_task", status: "completed", rawOutput: "body" });
    expect(ev.parts[1]).toEqual({ type: "tool-result", toolCallId: "c", toolName: "manage_task", result: "body" });
    expect(m.failedCalls).toEqual([]);
  });

  it("tracks failed provider calls not followed by text", () => {
    const m = new StreamMapper();
    m.map({ sessionUpdate: "tool_call", toolCallId: "a", name: "manage_task" });
    m.map({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "failed", rawOutput: "denied" });
    m.map({ sessionUpdate: "tool_call", toolCallId: "b", name: "manage_task", status: "failed" });
    m.map({ sessionUpdate: "tool_call", toolCallId: "c", name: "list_resources" });
    m.finish();
    expect(m.failedCalls).toEqual(["manage_task", "manage_task", "list_resources"]);
    m.map(msg("recovered"));
    expect(m.failedCalls).toEqual([]);
  });
});

describe("foreign MCP servers", () => {
  const foreign: AcpSessionUpdate = {
    sessionUpdate: "tool_call",
    toolCallId: "f1",
    name: "call_mcp_tool",
    rawInput: { ServerName: "lean-ctx_server", ToolName: "ctx_read", Arguments: { a: 1 } },
  };
  it("is provider-executed with a prefixed name", () => {
    const m = new StreamMapper();
    const ev = m.map(foreign);
    expect(ev.bridgeCall).toBeUndefined();
    expect(ev.violation).toBeUndefined();
    expect(ev.parts).toEqual([
      {
        type: "tool-call",
        toolCallId: "f1",
        toolName: "lean-ctx_server/ctx_read",
        input: '{"a":1}',
        providerExecuted: true,
      },
    ]);
    const res = m.map({ sessionUpdate: "tool_call_update", toolCallId: "f1", status: "failed", rawOutput: "no" });
    expect(res.parts).toEqual([
      {
        type: "tool-result",
        toolCallId: "f1",
        toolName: "lean-ctx_server/ctx_read",
        result: "no",
        isError: true,
      },
    ]);
  });
});

describe("violations", () => {
  it.each(["run_command", "write_file", undefined])("rejects %s", (name) => {
    const m = new StreamMapper();
    m.map(msg("x"));
    const ev = m.map({ sessionUpdate: "tool_call", toolCallId: "v", name });
    expect(ev.violation).toEqual({ toolName: name ?? "" });
    expect(ev.parts.some((p) => p.type === "tool-call")).toBe(false);
  });

  it("treats call_mcp_tool without a server as violation", () => {
    expect(classifyToolCall({ toolCallId: "x", name: "call_mcp_tool", rawInput: "bad" })).toEqual({
      kind: "violation",
      toolName: "call_mcp_tool",
    });
  });
});

describe("ignored updates", () => {
  it("returns no parts", () => {
    const m = new StreamMapper();
    const updates = [
      { sessionUpdate: "usage_update", used: 1, size: 2 },
      { sessionUpdate: "session_info_update", title: "t" },
      { sessionUpdate: "available_commands_update" },
      { sessionUpdate: "current_mode_update", currentModeId: "x" },
      { sessionUpdate: "plan" },
      { sessionUpdate: "something_new" },
    ] as unknown as AcpSessionUpdate[];
    for (const u of updates) expect(m.map(u)).toEqual({ parts: [] });
  });
});

describe("stripToolSummary", () => {
  it("removes toolSummary from objects only", () => {
    expect(stripToolSummary({ a: 1, toolSummary: "x" })).toEqual({ a: 1 });
    expect(stripToolSummary({ a: 1 })).toEqual({ a: 1 });
    expect(stripToolSummary("s")).toBe("s");
    expect(stripToolSummary([1])).toEqual([1]);
  });
});

describe("mapStopReason", () => {
  it.each([
    ["end_turn", "stop"],
    ["max_tokens", "length"],
    ["max_turn_requests", "length"],
    ["refusal", "content-filter"],
    ["cancelled", "other"],
  ] as const)("%s -> %s", (r, u) => {
    expect(mapStopReason(r)).toEqual({ unified: u, raw: r });
  });
  it("maps unknown reasons to other", () => {
    expect(mapStopReason("weird" as any).unified).toBe("other");
  });
});

describe("mapUsage", () => {
  it("returns undefined fields for no usage", () => {
    const u = mapUsage(undefined);
    expect(u.inputTokens).toEqual({ total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined });
    expect(u.outputTokens).toEqual({ total: undefined, text: undefined, reasoning: undefined });
  });
  it("maps agy usage where inputTokens is non-cached and total sums input buckets", () => {
    const u = mapUsage({
      inputTokens: 9493,
      outputTokens: 1162,
      thoughtTokens: 837,
      cachedReadTokens: 100,
      totalTokens: 10755,
    });
    expect(u.inputTokens).toEqual({
      total: 9593,
      noCache: 9493,
      cacheRead: 100,
      cacheWrite: undefined,
    });
    expect(u.outputTokens).toEqual({ total: 1162, reasoning: 837, text: 325 });
  });
  it("preserves non-cached inputTokens even when cachedReadTokens exceeds inputTokens", () => {
    const u = mapUsage({
      inputTokens: 100,
      cachedReadTokens: 800,
      cachedWriteTokens: 50,
      outputTokens: 20,
      thoughtTokens: 35,
    });
    expect(u.inputTokens).toEqual({ total: 950, noCache: 100, cacheRead: 800, cacheWrite: 50 });
    expect(u.outputTokens).toEqual({ total: 20, text: 0, reasoning: 35 });
  });
  it("computes inputTokens.total when only cache buckets are set", () => {
    expect(mapUsage({ cachedReadTokens: 250 }).inputTokens).toEqual({
      total: 250,
      noCache: undefined,
      cacheRead: 250,
      cacheWrite: undefined,
    });
  });
  it("leaves text undefined without thought tokens", () => {
    expect(mapUsage({ outputTokens: 5 }).outputTokens).toEqual({ total: 5, text: undefined, reasoning: undefined });
  });
});
