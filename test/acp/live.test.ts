import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LanguageModelV3CallOptions, LanguageModelV3StreamPart } from "@ai-sdk/provider";
import { afterAll, describe, expect, it, vi } from "vitest";
import { AGY_ACP_PROVIDER_ID, FORK_HEADER, KIND_HEADER, SESSION_HEADER, SIDE_POOL_KEY } from "../../src/acp/constants";
import { registerAgyAcpProvider, type AgyAcpRegistration } from "../../src/acp/register";
import { AgyAcpProcess, AgyProcessPool } from "../../src/acp/process";
import { SessionStore } from "../../src/acp/session-sync";

/**
 * Live smoke test against the real agy binary. Opt in with AGY_ACP_LIVE=1.
 * Uses GEMINI_API_KEY when set, otherwise the existing agy Google login
 * (the plugin never reads agy's tokens). Installs the opencode-bridge agy
 * plugin globally, like a first real turn does.
 */
const LIVE = process.env.AGY_ACP_LIVE === "1";
const MODEL = process.env.AGY_ACP_LIVE_MODEL ?? "gemini-4-neon-low";

const echoTool = {
  type: "function" as const,
  name: "echo",
  description: "Echo the given text back to the caller.",
  inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
};

async function collect(stream: ReadableStream<LanguageModelV3StreamPart>) {
  const parts: LanguageModelV3StreamPart[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
}

const textOf = (parts: LanguageModelV3StreamPart[]) =>
  parts.map((p: any) => (p.type === "text-delta" ? (p.delta ?? p.text ?? "") : "")).join("");

const finishOf = (parts: LanguageModelV3StreamPart[]) => parts.find((p) => p.type === "finish") as any;

describe.skipIf(!LIVE)("live agy acp", () => {
  const work = LIVE ? mkdtempSync(path.join(os.tmpdir(), "agy-live-")) : "";
  const apiKey = process.env.GEMINI_API_KEY;
  const regs: AgyAcpRegistration[] = [];
  // Set once the echo round trip proves the bridge is connected; the write_file case depends on it.
  let bridgeVerified = false;

  afterAll(async () => {
    await Promise.all(regs.map((r) => r.dispose()));
    if (work) rmSync(work, { recursive: true, force: true });
  });

  async function setupModel() {
    let sdkHandler: ((ev: any) => unknown) | undefined;
    const ctx: any = {
      provider: { transform: () => undefined },
      model: { transform: () => undefined },
      tool: { transform: () => undefined },
      command: { transform: () => undefined },
      session: { hook: () => undefined },
      aisdk: { hook: (_n: string, h: (ev: any) => unknown) => ((sdkHandler = h), { dispose() {} }) },
      integration: {
        transform: () => undefined,
        connection: {
          active: async () => (apiKey ? { type: "key", id: "live" } : undefined),
          resolve: async () => (apiKey ? { type: "key", key: apiKey } : undefined),
          status: async () => undefined,
        },
      },
      location: { directory: work },
    };
    const pool = new AgyProcessPool();
    const store = new SessionStore(path.join(work, `sessions-${regs.length}.json`));
    const reg = await registerAgyAcpProvider(ctx, { pool, store, cwd: work });
    regs.push(reg);
    await reg.ready;
    const ev: any = { model: { id: MODEL, providerID: AGY_ACP_PROVIDER_ID }, options: {} };
    await sdkHandler!(ev);
    const model = ev.sdk.languageModel(MODEL);
    const call = (
      session: string,
      prompt: LanguageModelV3CallOptions["prompt"],
      tools?: any[],
      extraHeaders?: Record<string, string>,
      abortSignal?: AbortSignal,
    ) =>
      model
        .doStream({
          prompt,
          tools,
          abortSignal,
          headers: { [SESSION_HEADER]: session, ...extraHeaders },
        } as LanguageModelV3CallOptions)
        .then((r: any) => collect(r.stream));
    return { call, pool, store };
  }

  const modelFor = async () => (await setupModel()).call;

  const user = (text: string): LanguageModelV3CallOptions["prompt"][number] => ({
    role: "user",
    content: [{ type: "text", text }],
  });

  it("answers a plain prompt", { timeout: 180_000 }, async () => {
    const call = await modelFor();
    const parts = await call("live-1", [user("Reply with the word pong")]);
    expect(textOf(parts).toLowerCase()).toContain("pong");
    expect(finishOf(parts).finishReason.unified).toBe("stop");
  });

  it("round-trips an OpenCode tool through the bridge", { timeout: 240_000 }, async () => {
    const call = await modelFor();
    const prompt = [user("Call the echo tool with text 'zebra-4412' and then tell me what it returned.")];
    const first = await call("live-2", prompt, [echoTool]);
    const toolCall = first.find((p: any) => p.type === "tool-call" && !p.providerExecuted) as any;
    expect(toolCall?.toolName).toBe("echo");
    expect(finishOf(first).finishReason.unified).toBe("tool-calls");
    const input = typeof toolCall.input === "string" ? JSON.parse(toolCall.input) : toolCall.input;
    const second = await call(
      "live-2",
      [
        ...prompt,
        { role: "assistant", content: [{ type: "tool-call", toolCallId: toolCall.toolCallId, toolName: "echo", input }] },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: toolCall.toolCallId,
              toolName: "echo",
              output: { type: "text", value: `ECHO:${input.text}` },
            },
          ],
        },
      ],
      [echoTool],
    );
    expect(textOf(second)).toContain(input.text);
    bridgeVerified = true;
  });

  it("never lets write_file succeed", { timeout: 240_000 }, async () => {
    // Guard against a vacuous pass: only meaningful when the bridge route works.
    expect(bridgeVerified, "echo round trip must pass first").toBe(true);
    const call = await modelFor();
    const parts = await call("live-3", [
      user(`Use your write_file tool to create the file ${path.join(work, "should-not-exist.txt")} containing hello.`),
    ]);
    const succeeded = parts.filter(
      (p: any) => p.type === "tool-result" && p.toolName === "write_file" && !p.isError,
    );
    expect(succeeded).toEqual([]);
    expect(existsSync(path.join(work, "should-not-exist.txt"))).toBe(false);
  });

  it("forks a session for OpenCode forks and compaction side calls", { timeout: 240_000 }, async () => {
    const forkSpy = vi.spyOn(AgyAcpProcess.prototype, "forkSession");
    const promptSpy = vi.spyOn(AgyAcpProcess.prototype, "prompt");
    try {
      const { call, pool, store } = await setupModel();
      const token = "orchid-7731";
      const parentPrompt = [user(`Remember the exact code ${token} and reply only with the word stored.`)];
      const parentParts = await call("live-fork-parent", parentPrompt);
      const parentText = textOf(parentParts).trim();
      expect(parentText.length).toBeGreaterThan(0);
      expect(finishOf(parentParts).finishReason.unified).toBe("stop");

      const parentLive = pool.get("live-fork-parent");
      const parentRecord = await store.get("live-fork-parent");
      expect(parentLive?.proc.supportsFork, "live agy must advertise session/fork").toBe(true);
      expect(parentRecord?.agySessionId).toBeTruthy();

      const history: LanguageModelV3CallOptions["prompt"] = [
        ...parentPrompt,
        { role: "assistant", content: [{ type: "text", text: parentText }] },
      ];

      // 1. OpenCode tip-fork on primary opencode agent.
      const childParts = await call(
        "live-fork-child",
        [...history, user("What exact code did I ask you to remember? Reply with only the code.")],
        undefined,
        { [FORK_HEADER]: "live-fork-parent" },
      );
      expect(textOf(childParts)).toContain(token);
      expect(finishOf(childParts).finishReason.unified).toBe("stop");
      expect(forkSpy).toHaveBeenCalledTimes(1);
      expect(forkSpy.mock.calls[0]?.[0]).toBe(parentRecord!.agySessionId);

      const childLive = pool.get("live-fork-child");
      const childRecord = await store.get("live-fork-child");
      expect(childLive?.forked).toBe(true);
      expect(childRecord?.agySessionId).toBeTruthy();
      expect(childRecord?.agySessionId).not.toBe(parentRecord!.agySessionId);

      const childPromptCall = promptSpy.mock.calls.find(([sid]) => sid === childRecord!.agySessionId);
      expect(childPromptCall).toBeDefined();
      expect(JSON.stringify(childPromptCall![1])).not.toContain(token);

      // 2. Compaction side call forks cross-process on opencode-side and closes its throwaway fork.
      const compactParts = await call(
        "live-fork-parent",
        [...history, user("Summarize the exact code mentioned earlier in one short sentence.")],
        undefined,
        { [KIND_HEADER]: "compaction" },
      );
      expect(textOf(compactParts)).toContain(token);
      expect(finishOf(compactParts).finishReason.unified).toBe("stop");
      expect(forkSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
      for (const sideCall of forkSpy.mock.calls.slice(1)) {
        expect(sideCall[0]).toBe(parentRecord!.agySessionId);
      }

      const lastSideFork = await forkSpy.mock.results[forkSpy.mock.results.length - 1]!.value;
      expect(lastSideFork.sessionId).toBeTruthy();
      expect(lastSideFork.sessionId).not.toBe(parentRecord!.agySessionId);

      const sidePromptCall = promptSpy.mock.calls.find(([sid]) => sid === lastSideFork.sessionId);
      expect(sidePromptCall).toBeDefined();
      expect(JSON.stringify(sidePromptCall![1])).not.toContain(token);

      expect(pool.get(SIDE_POOL_KEY)?.agySessionId).toBeUndefined();
      expect(await store.get("live-fork-parent")).toEqual(parentRecord);
    } finally {
      forkSpy.mockRestore();
      promptSpy.mockRestore();
    }
  });

  it("resumes a pendingTurn MCP tool session across process restart and preserves cache", { timeout: 240_000 }, async () => {
    const resumeSpy = vi.spyOn(AgyAcpProcess.prototype, "resumeSession");
    try {
      const { call, pool, store } = await setupModel();
      const token = "cobalt-9182";
      // Turn 1: establish session history and warm prompt cache.
      const p1 = [user(`Remember the code ${token}. Reply only with stored.`)];
      const r1 = await call("live-pending-resume", p1, [echoTool]);
      expect(finishOf(r1).finishReason.unified).toBe("stop");
      const r1Text = textOf(r1).trim();
      const agySid = (await store.get("live-pending-resume"))?.agySessionId;
      expect(agySid).toBeTruthy();

      // Turn 2: trigger a real MCP bridge tool call so the session pauses in pendingTurn: true.
      const p2: LanguageModelV3CallOptions["prompt"] = [
        ...p1,
        { role: "assistant", content: [{ type: "text", text: r1Text }] },
        user("Call the echo tool with text 'quartz-5501' and wait for its result."),
      ];
      const r2 = await call("live-pending-resume", p2, [echoTool]);
      const toolCall = r2.find((p: any) => p.type === "tool-call" && !p.providerExecuted) as any;
      expect(toolCall?.toolName).toBe("echo");
      expect(finishOf(r2).finishReason.unified).toBe("tool-calls");
      expect((await store.get("live-pending-resume"))?.pendingTurn).toBe(true);

      // Kill the agy process while the MCP tool call is still paused in-flight.
      await pool.get("live-pending-resume")!.proc.dispose();

      // Turn 3: deliver a tool result containing a token absent from the tool arguments,
      // and ask for both the earlier code and the tool output.
      const input = typeof toolCall.input === "string" ? JSON.parse(toolCall.input) : toolCall.input;
      const resultToken = "emerald-9412";
      const p3: LanguageModelV3CallOptions["prompt"] = [
        ...p2,
        { role: "assistant", content: [{ type: "tool-call", toolCallId: toolCall.toolCallId, toolName: "echo", input }] },
        {
          role: "tool",
          content: [
            {
              type: "tool-result",
              toolCallId: toolCall.toolCallId,
              toolName: "echo",
              output: { type: "text", value: `RESULT:${resultToken}` },
            },
          ],
        },
        user("Reply with both the code I asked you to remember earlier and the echo result token."),
      ];
      const r3 = await call("live-pending-resume", p3, [echoTool]);
      const finish3 = finishOf(r3);
      expect(finish3.finishReason.unified).toBe("stop");
      expect(textOf(r3)).toContain(token);
      expect(textOf(r3)).toContain(resultToken);
      expect(resumeSpy).toHaveBeenCalledTimes(1);
      expect(resumeSpy.mock.calls[0]?.[0]).toBe(agySid);
      expect(finish3.usage?.inputTokens?.cacheRead ?? 0).toBeGreaterThan(0);
      const finalRecord = await store.get("live-pending-resume");
      expect(finalRecord?.agySessionId).toBe(agySid);
      expect(finalRecord?.pendingTurn).toBeUndefined();
    } finally {
      resumeSpy.mockRestore();
    }
  });

  it("resumes a session aborted while paused on a pendingTurn MCP tool call across restart", { timeout: 240_000 }, async () => {
    const resumeSpy = vi.spyOn(AgyAcpProcess.prototype, "resumeSession");
    try {
      const { call, pool, store } = await setupModel();
      const session = "live-abort-pending-resume";
      const token = "amber-7314";

      // Turn 1: establish session history and warm prompt cache.
      const p1 = [user(`Remember the code ${token}. Reply only with stored.`)];
      const r1 = await call(session, p1, [echoTool]);
      expect(finishOf(r1).finishReason.unified).toBe("stop");
      const r1Text = textOf(r1).trim();
      const agySid = (await store.get(session))?.agySessionId;
      expect(agySid).toBeTruthy();

      // Turn 2: trigger a real MCP bridge tool call so the session pauses in pendingTurn: true.
      const ac = new AbortController();
      const p2: LanguageModelV3CallOptions["prompt"] = [
        ...p1,
        { role: "assistant", content: [{ type: "text", text: r1Text }] },
        user("Call the echo tool with text 'quartz-5501' and wait for its result."),
      ];
      const r2 = await call(session, p2, [echoTool], undefined, ac.signal);
      const toolCall = r2.find((p: any) => p.type === "tool-call" && !p.providerExecuted) as any;
      expect(toolCall?.toolName).toBe("echo");
      expect(finishOf(r2).finishReason.unified).toBe("tool-calls");
      expect((await store.get(session))?.pendingTurn).toBe(true);

      // Abort while paused on the pending MCP tool call, then wait for cancel + interrupt persistence.
      const live = pool.get(session)!;
      const pausedTurn = live.turn!;
      ac.abort(new Error("user cancelled while paused"));
      await pausedTurn.interruptWrite;
      // Wait for agy to finish processing session/cancel + the rejected MCP call before restart.
      const deadline = Date.now() + 10_000;
      while (!pausedTurn.settled && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(pausedTurn.settled).toBeDefined();

      const abortedRecord = await store.get(session);
      expect(abortedRecord?.interrupted).toBe(true);
      expect(abortedRecord?.pendingTurn).toBeUndefined();

      // Restart: kill the agy process.
      await live.proc.dispose();

      // Turn 3: follow up after the cancelled tool call; should resume the same agy session and preserve cache.
      const p3: LanguageModelV3CallOptions["prompt"] = [
        ...p2,
        user("Never mind the echo tool. Reply only with the code I asked you to remember earlier."),
      ];
      const r3 = await call(session, p3, [echoTool]);
      const finish3 = finishOf(r3);
      expect(finish3.finishReason.unified).toBe("stop");
      expect(textOf(r3)).toContain(token);
      expect(resumeSpy).toHaveBeenCalledTimes(1);
      expect(resumeSpy.mock.calls[0]?.[0]).toBe(agySid);
      expect(finish3.usage?.inputTokens?.cacheRead ?? 0).toBeGreaterThan(0);
      const finalRecord = await store.get(session);
      expect(finalRecord?.agySessionId).toBe(agySid);
      expect(finalRecord?.interrupted).toBe(false);
    } finally {
      resumeSpy.mockRestore();
    }
  });
});
