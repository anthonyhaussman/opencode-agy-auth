import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LanguageModelV3Message, LanguageModelV3Prompt } from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";
import { AGY_ACP_PROVIDER_ID, MAX_PROMPT_BYTES } from "../../src/acp/constants";
import {
  SessionStore,
  canResumeSession,
  decideForkDelta,
  decideSync,
  fingerprintOf,
  hashMessage,
  isToolMedia,
  renderCheckpoint,
  renderToolIndex,
  trailingUserStartIndex,
  type SessionRecord,
} from "../../src/acp/session-sync";

const sys: LanguageModelV3Message = { role: "system", content: "SYSTEM" };
const user = (t: string): LanguageModelV3Message => ({
  role: "user",
  content: [{ type: "text", text: t }],
});
const asst = (t: string): LanguageModelV3Message => ({
  role: "assistant",
  content: [{ type: "text", text: t }],
});
const toolMsg = (id: string, name: string, output: any): LanguageModelV3Message => ({
  role: "tool",
  content: [{ type: "tool-result", toolCallId: id, toolName: name, output }],
});

function rec(msgs: LanguageModelV3Message[], over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    agySessionId: "s1",
    fingerprint: "fp",
    messageHashes: msgs.map(hashMessage),
    interrupted: false,
    updatedAt: Date.now(),
    ...over,
  };
}

describe("hashMessage / fingerprintOf", () => {
  it("ignores providerOptions and key order", () => {
    const a = hashMessage({ role: "user", content: [{ type: "text", text: "x" }] });
    const b = hashMessage({
      role: "user",
      content: [{ text: "x", type: "text", providerOptions: { a: { b: 1 } } }],
      providerOptions: { z: {} },
    } as any);
    expect(a).toBe(b);
    expect(hashMessage(user("y"))).not.toBe(a);
  });

  it("hashes binary data as base64", () => {
    const m1 = hashMessage({
      role: "user",
      content: [{ type: "file", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) }],
    });
    const m2 = hashMessage({
      role: "user",
      content: [{ type: "file", mediaType: "image/png", data: "AQID" }],
    });
    expect(m1).toBe(m2);
  });

  it("hashMessage ignores reasoning parts on assistant messages", () => {
    const plain = hashMessage({
      role: "assistant",
      content: [{ type: "text", text: "answer" }],
    });
    const withReasoning = hashMessage({
      role: "assistant",
      content: [
        { type: "reasoning", text: "first thought" },
        { type: "text", text: "answer" },
      ],
    });
    const withDifferentReasoning = hashMessage({
      role: "assistant",
      content: [
        { type: "reasoning", text: "completely different thought" },
        { type: "text", text: "answer" },
        { type: "reasoning", text: "trailing thought" },
      ],
    });
    expect(withReasoning).toBe(plain);
    expect(withDifferentReasoning).toBe(plain);
    expect(
      hashMessage({
        role: "assistant",
        content: [{ type: "reasoning", text: "only reasoning" }],
      }),
    ).toBe(hashMessage({ role: "assistant", content: [] }));
  });

  it("hashMessage coalesces adjacent text parts", () => {
    const merged = hashMessage({
      role: "assistant",
      content: [{ type: "text", text: "hi there" }],
    });
    const split = hashMessage({
      role: "assistant",
      content: [
        { type: "text", text: "hi " },
        { type: "text", text: "there" },
      ],
    });
    const splitAcrossReasoning = hashMessage({
      role: "assistant",
      content: [
        { type: "text", text: "hi " },
        { type: "reasoning", text: "interleaved" },
        { type: "text", text: "there" },
      ],
    });
    expect(split).toBe(merged);
    expect(splitAcrossReasoning).toBe(merged);
    expect(
      hashMessage({
        role: "assistant",
        content: [{ type: "text", text: "" }, { type: "text", text: "" }],
      }),
    ).toBe(hashMessage({ role: "assistant", content: [] }));

    const separatedByTool = hashMessage({
      role: "assistant",
      content: [
        { type: "text", text: "hi " },
        { type: "tool-call", toolCallId: "c1", toolName: "read", input: { path: "a" } },
        { type: "text", text: "there" },
      ],
    });
    expect(separatedByTool).not.toBe(merged);
    expect(hashMessage(sys)).toBe(hashMessage({ role: "system", content: "SYSTEM" }));
  });

  it("fingerprint depends on each input and sorts tools", () => {
    const t1 = { name: "a", inputSchema: {} };
    const t2 = { name: "b", inputSchema: {} };
    const A = { method: "api", identity: "x" };
    expect(fingerprintOf).toHaveLength(4);
    const base = fingerprintOf("s", [t1, t2], A);
    expect(fingerprintOf("s", [t2, t1], A)).toBe(base);
    expect(fingerprintOf("s2", [t1, t2], A)).not.toBe(base);
    expect(fingerprintOf("s", [t1], A)).not.toBe(base);
    expect(fingerprintOf("s", [t1, t2], { method: "oauth", identity: "x" })).not.toBe(base);
    expect(fingerprintOf("s", [t1, t2], { method: "api", identity: "y" })).not.toBe(base);
    expect(fingerprintOf("s", [t1, t2], A, "/tmp/dir-a")).not.toBe(base);
  });

  it("fingerprint includes cwd when provided and matches omitted vs undefined", () => {
    const t1 = { name: "a", inputSchema: {} };
    const A = { method: "api", identity: "x" };
    const omitted = fingerprintOf("s", [t1], A);
    const explicitUndefined = fingerprintOf("s", [t1], A, undefined);
    const dirA = fingerprintOf("s", [t1], A, "/tmp/dir-a");
    const dirB = fingerprintOf("s", [t1], A, "/tmp/dir-b");

    expect(explicitUndefined).toBe(omitted);
    expect(dirA).not.toBe(omitted);
    expect(dirB).not.toBe(dirA);
    expect(fingerprintOf("s", [t1], A, "/tmp/dir-a")).toBe(dirA);
  });
});

describe("renderCheckpoint / renderToolIndex", () => {
  it("wraps and labels messages", () => {
    const out = renderCheckpoint([
      user("hello"),
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "thinking" },
          { type: "text", text: "hi" },
          { type: "tool-call", toolCallId: "c1", toolName: "grep", input: { q: 1 } },
        ],
      },
      toolMsg("c1", "grep", { type: "text", value: "found" }),
    ]);
    expect(out.startsWith("<conversation-checkpoint>")).toBe(true);
    expect(out.endsWith("</conversation-checkpoint>")).toBe(true);
    expect(out).toContain("[user]");
    expect(out).toContain("[assistant]");
    expect(out).toContain("hi");
    expect(out).not.toContain("thinking");
    expect(out).toContain('[tool-call:grep id=c1] {"q":1}');
    expect(out).toContain("[tool:grep id=c1]");
    expect(out).toContain("found");
  });

  it("omits assistant reasoning parts and skips reasoning-only assistant messages", () => {
    const out = renderCheckpoint([
      user("hello"),
      {
        role: "assistant",
        content: [{ type: "reasoning", text: "secret-only-thought" }],
      },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "mixed-thought" },
          { type: "text", text: "visible reply" },
        ],
      },
    ]);
    expect(out).not.toContain("secret-only-thought");
    expect(out).not.toContain("mixed-thought");
    expect(out).toContain("visible reply");
    expect(out.match(/\[assistant\]/g)).toHaveLength(1);

    const reasoningOnly = renderCheckpoint([
      {
        role: "assistant",
        content: [{ type: "reasoning", text: "only-thinking" }],
      },
    ]);
    expect(reasoningOnly).toBe("<conversation-checkpoint>\n\n</conversation-checkpoint>");
  });

  it("renders user files and system messages", () => {
    const out = renderCheckpoint([
      {
        role: "user",
        content: [{ type: "file", mediaType: "application/pdf", data: "AA", filename: "a.pdf" }],
      },
    ]);
    expect(out).toContain("[file omitted: a.pdf]");
  });

  it("tool index lists tools and bridge name", () => {
    const out = renderToolIndex([
      { name: "alpha", description: "First line\nsecond", inputSchema: {} },
      { name: "beta", inputSchema: {} },
    ]);
    expect(out).toContain("call_mcp_tool");
    expect(out).toContain("opencode-bridge_bridge");
    expect(out).toContain("- alpha: First line");
    expect(out).not.toContain("second");
    expect(out.match(/beta/g)).toHaveLength(1);
    expect(renderToolIndex([])).toBe("");
  });

  it("tool index steers all reads to the OpenCode read tool", () => {
    const out = renderToolIndex([{ name: "read", inputSchema: {} }]);
    expect(out).toContain("Read files with the OpenCode read tool through call_mcp_tool; agy built-in read_file is disabled.");
    expect(out).not.toContain("inside the workspace");
    expect(out).toContain("OpenCode read tool");
  });

  it("tool index shows argument shapes", () => {
    const out = renderToolIndex([
      {
        name: "compress",
        description: "Collapse a range.\nmore",
        inputSchema: {
          type: "object",
          properties: {
            topic: { type: "string" },
            content: {
              type: "array",
              items: {
                type: "object",
                properties: { startId: { type: "string" }, endId: { type: "string" } },
                required: ["startId", "endId"],
              },
            },
          },
          required: ["topic", "content"],
        },
      },
    ]);
    expect(out).toContain("- compress(topic: string, content: [{startId: string, endId: string}]): Collapse a range.");
    expect(out).toContain("Arguments");
  });

  it("tool index sorts tools by name for a deterministic prompt prefix", () => {
    const a = { name: "alpha", description: "A", inputSchema: {} };
    const b = { name: "beta", description: "B", inputSchema: {} };
    const c = { name: "gamma", description: "G", inputSchema: {} };
    const out1 = renderToolIndex([c, a, b]);
    const out2 = renderToolIndex([b, c, a]);
    expect(out1).toBe(out2);
    expect(out1.indexOf("- alpha:")).toBeLessThan(out1.indexOf("- beta:"));
    expect(out1.indexOf("- beta:")).toBeLessThan(out1.indexOf("- gamma:"));
  });
});

describe("decideSync", () => {
  it("fresh with single user message", () => {
    const d = decideSync(undefined, [sys, user("hi")], "fp");
    expect(d).toEqual({ kind: "fresh", blocks: [{ type: "text", text: "hi" }] });
  });

  it("fresh with history: checkpoint then last user", () => {
    const d = decideSync(undefined, [sys, user("a"), asst("b"), user("c")], "fp");
    expect(d.kind).toBe("fresh");
    expect(d.blocks).toHaveLength(2);
    const first = d.blocks[0] as any;
    expect(first.text).toContain("<conversation-checkpoint>");
    expect(first.text).toContain("b");
    expect(first.text).not.toContain("SYSTEM");
    expect(d.blocks[1]).toEqual({ type: "text", text: "c" });
  });

  it("fresh when history does not end with user", () => {
    const d = decideSync(undefined, [sys, user("a"), asst("b")], "fp");
    expect(d.kind).toBe("fresh");
    expect(d.blocks).toHaveLength(1);
  });

  it("continue with new user message after assistant output", () => {
    const hist = [user("a")];
    const d = decideSync(rec(hist), [sys, ...hist, asst("out"), user("next")], "fp");
    expect(d).toEqual({ kind: "continue", blocks: [{ type: "text", text: "next" }], toolResults: [] });
  });

  it("continue with tool results in prompt order", () => {
    const hist = [user("a")];
    const prompt: LanguageModelV3Prompt = [
      sys,
      ...hist,
      {
        role: "assistant",
        content: [
          { type: "tool-call", toolCallId: "c1", toolName: "x", input: {} },
          { type: "tool-call", toolCallId: "c2", toolName: "y", input: {} },
        ],
      },
      toolMsg("c1", "x", { type: "text", value: "r1" }),
      toolMsg("c2", "y", { type: "error-text", value: "bad" }),
    ];
    const d = decideSync(rec(hist), prompt, "fp");
    expect(d).toEqual({
      kind: "continue",
      blocks: [],
      toolResults: [
        { toolCallId: "c1", outcome: { text: "r1", isError: false } },
        { toolCallId: "c2", outcome: { text: "bad", isError: true } },
      ],
    });
  });

  it("continue with empty tail", () => {
    const hist = [user("a")];
    const d = decideSync(rec(hist), [sys, ...hist, asst("x")], "fp");
    expect(d).toEqual({ kind: "continue", blocks: [], toolResults: [] });
  });

  it("converts every tool output shape", () => {
    const hist = [user("a")];
    const outs: any[] = [
      { type: "json", value: { a: 1 } },
      { type: "error-json", value: [1] },
      { type: "execution-denied" },
      { type: "execution-denied", reason: "no" },
      {
        type: "content",
        value: [
          { type: "text", text: "t" },
          { type: "file-url", url: "u" },
        ],
      },
    ];
    const d = decideSync(rec(hist), [...hist, toolMsg("c", "n", outs[0]), ...outs.slice(1).map((o) => toolMsg("c", "n", o))], "fp") as any;
    expect(d.toolResults.map((r: any) => r.outcome)).toEqual([
      { text: '{"a":1}', isError: false },
      { text: "[1]", isError: true },
      { text: "Execution denied", isError: true },
      { text: "no", isError: true },
      { text: "t\n[file-url]", isError: false },
    ]);
  });

  it("keeps tool-result images and notes other attachments", () => {
    const hist = [user("a")];
    const out = {
      type: "content",
      value: [
        { type: "text", text: "shot" },
        { type: "image-data", data: "AAA", mediaType: "image/png" },
        { type: "media", data: "BBB", mediaType: "image/jpeg" },
        { type: "file-data", data: "CCC", mediaType: "image/webp" },
        { type: "file-data", data: "DDD", mediaType: "application/pdf", filename: "spec.pdf" },
        { type: "media", data: "EEE", mediaType: "audio/wav" },
        { type: "image-url", url: "https://x/y.png" },
      ],
    };
    const d = decideSync(rec(hist), [...hist, toolMsg("c", "n", out)], "fp") as any;
    expect(d.toolResults[0].outcome).toEqual({
      text: "shot\n[file omitted: spec.pdf]\n[file omitted: audio/wav]\n[image url: https://x/y.png]",
      isError: false,
      images: [
        { data: "AAA", mimeType: "image/png" },
        { data: "BBB", mimeType: "image/jpeg" },
        { data: "CCC", mimeType: "image/webp" },
      ],
    });
  });

  it("interrupted yields catch-up with checkpoint after prefix", () => {
    const hist = [user("a")];
    const d = decideSync(rec(hist, { interrupted: true }), [sys, ...hist, asst("partial"), user("n")], "fp");
    expect(d.kind).toBe("catch-up");
    expect(d.blocks).toHaveLength(1);
    expect((d.blocks[0] as any).text).toContain("partial");
    expect((d.blocks[0] as any).text).toContain("[user]");
  });

  it("several user messages yield catch-up with last user as block", () => {
    const hist = [user("a")];
    const d = decideSync(rec(hist), [...hist, user("b"), user("c")], "fp");
    expect(d.kind).toBe("catch-up");
    expect(d.blocks).toHaveLength(2);
    expect((d.blocks[0] as any).text).toContain("b");
    expect((d.blocks[0] as any).text).not.toContain("\nc");
    expect(d.blocks[1]).toEqual({ type: "text", text: "c" });
  });

  it("continue with tool results followed by user steering messages", () => {
    const hist = [user("a")];
    const single = decideSync(
      rec(hist),
      [...hist, toolMsg("c1", "n", { type: "text", value: "r1" }), user("steer")],
      "fp",
    );
    expect(single).toEqual({
      kind: "continue",
      toolResults: [{ toolCallId: "c1", outcome: { text: "r1", isError: false } }],
      blocks: [{ type: "text", text: "steer" }],
    });

    const multi = decideSync(
      rec(hist),
      [
        ...hist,
        toolMsg("c1", "n1", { type: "text", value: "r1" }),
        toolMsg("c2", "n2", { type: "error-text", value: "bad" }),
        user("steer 1"),
        user("steer 2"),
      ],
      "fp",
    );
    expect(multi).toEqual({
      kind: "continue",
      toolResults: [
        { toolCallId: "c1", outcome: { text: "r1", isError: false } },
        { toolCallId: "c2", outcome: { text: "bad", isError: true } },
      ],
      blocks: [
        { type: "text", text: "steer 1" },
        { type: "text", text: "steer 2" },
      ],
    });
  });

  it("non-steering user and tool mixes still yield catch-up", () => {
    const hist = [user("a")];
    const userThenTool = decideSync(
      rec(hist),
      [...hist, user("q"), toolMsg("c", "n", { type: "text", value: "r" })],
      "fp",
    );
    expect(userThenTool.kind).toBe("catch-up");

    const toolAsstUser = decideSync(
      rec(hist),
      [...hist, toolMsg("c", "n", { type: "text", value: "r" }), asst("mid"), user("q")],
      "fp",
    );
    expect(toolAsstUser.kind).toBe("catch-up");

    const toolUserTool = decideSync(
      rec(hist),
      [
        ...hist,
        toolMsg("c1", "n", { type: "text", value: "r1" }),
        user("q"),
        toolMsg("c2", "n", { type: "text", value: "r2" }),
      ],
      "fp",
    );
    expect(toolUserTool.kind).toBe("catch-up");
  });

  it("catch-up ending in non-user keeps single checkpoint block", () => {
    const hist = [user("a")];
    const d = decideSync(rec(hist, { interrupted: true }), [...hist, asst("x")], "fp");
    expect(d.kind).toBe("catch-up");
    expect(d.blocks).toHaveLength(1);
  });

  it("edit_earlier_message_is_changed", () => {
    const hist = [user("a"), asst("b"), user("c")];
    const edited = [user("a"), asst("EDIT"), user("c"), user("d")];
    expect(decideSync(rec(hist), edited, "fp").kind).toBe("changed");
  });

  it("compaction_is_changed", () => {
    const hist = [user("a"), asst("b"), user("c")];
    expect(decideSync(rec(hist), [user("a")], "fp").kind).toBe("changed");
  });

  it("fingerprint mismatch is changed", () => {
    const hist = [user("a")];
    expect(decideSync(rec(hist), [...hist, user("b")], "other").kind).toBe("changed");
  });

  it("changed rebuilds from full history", () => {
    const d = decideSync(rec([user("z")]), [user("a"), asst("b"), user("c")], "fp");
    expect(d.kind).toBe("changed");
    expect(d.blocks).toHaveLength(2);
  });

  it("converts images and urls in user content", () => {
    const d = decideSync(undefined, [
      {
        role: "user",
        content: [
          { type: "file", mediaType: "image/png", data: new Uint8Array([1, 2, 3]) },
          { type: "file", mediaType: "image/jpeg", data: "QUJD" },
          { type: "file", mediaType: "image/gif", data: new URL("https://x.test/a.gif") },
          { type: "file", mediaType: "application/pdf", data: "AA" },
        ],
      },
    ], "fp");
    expect(d.blocks).toEqual([
      { type: "image", data: "AQID", mimeType: "image/png" },
      { type: "image", data: "QUJD", mimeType: "image/jpeg" },
      { type: "text", text: "[image url: https://x.test/a.gif]" },
      { type: "resource", resource: { uri: "file:///attachments/attachment", mimeType: "application/pdf", blob: "AA" } },
    ]);
  });

  it("converts audio, video and pdf attachments and notes the rest", () => {
    const d = decideSync(undefined, [
      {
        role: "user",
        content: [
          { type: "file", mediaType: "audio/wav", data: new Uint8Array([1, 2, 3]) },
          { type: "file", mediaType: "video/mp4", filename: "my clip.mp4", data: "VklE" },
          { type: "file", mediaType: "application/pdf", filename: " ", data: new Uint8Array([65]) },
          { type: "file", mediaType: "video/mp4", data: new URL("https://x.test/v.mp4") },
          { type: "file", mediaType: "audio/mpeg", data: new URL("https://x.test/a.mp3") },
          { type: "file", mediaType: "text/csv", filename: "data.csv", data: "YQ==" },
          { type: "file", data: "YQ==" },
        ],
      },
    ] as any, "fp");
    expect(d.blocks).toEqual([
      { type: "audio", data: "AQID", mimeType: "audio/wav" },
      { type: "resource", resource: { uri: "file:///attachments/my%20clip.mp4", mimeType: "video/mp4", blob: "VklE" } },
      { type: "resource", resource: { uri: "file:///attachments/attachment", mimeType: "application/pdf", blob: "QQ==" } },
      { type: "text", text: "[file url: https://x.test/v.mp4]" },
      { type: "text", text: "[audio url: https://x.test/a.mp3]" },
      { type: "text", text: "[file omitted: data.csv]" },
      { type: "text", text: "[file omitted: attachment]" },
    ]);
  });

  it("sets isError true on text tool output when providerOptions flags toolError", () => {
    const hist = [user("a")];
    const flagged = (id: string, output: any, flags: Record<string, unknown>): LanguageModelV3Message => ({
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: id,
          toolName: "shell",
          output,
          providerOptions: { [AGY_ACP_PROVIDER_ID]: flags },
        } as any,
      ],
    });
    const d = decideSync(
      rec(hist),
      [
        ...hist,
        flagged("c1", { type: "text", value: "permission denied" }, { toolError: true, toolAborted: false }),
        flagged("c2", { type: "json", value: { err: 1 } }, { toolError: true, toolAborted: false }),
        flagged("c3", { type: "content", value: [{ type: "text", text: "oops" }] }, { toolError: true }),
        flagged("c4", { type: "text", value: "fine" }, { toolError: false, toolAborted: false }),
      ],
      "fp",
    );
    expect(d).toEqual({
      kind: "continue",
      blocks: [],
      toolResults: [
        { toolCallId: "c1", outcome: { text: "permission denied", isError: true } },
        { toolCallId: "c2", outcome: { text: '{"err":1}', isError: true } },
        { toolCallId: "c3", outcome: { text: "oops", isError: true } },
        { toolCallId: "c4", outcome: { text: "fine", isError: false } },
      ],
    });
  });

  it("marks continue decision aborted with abortedBlocks when providerOptions flags toolAborted", () => {
    const hist = [user("a")];
    const abortedTool: LanguageModelV3Message = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c1",
          toolName: "shell",
          output: { type: "text", value: "Tool execution aborted" },
          providerOptions: { [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: true } },
        } as any,
      ],
    };

    const abortedOnly = decideSync(rec(hist), [...hist, abortedTool], "fp");
    expect(abortedOnly.kind).toBe("continue");
    if (abortedOnly.kind !== "continue") throw new Error("expected continue");
    expect(abortedOnly.aborted).toBe(true);
    expect(abortedOnly.blocks).toEqual([]);
    expect(abortedOnly.toolResults).toEqual([
      { toolCallId: "c1", outcome: { text: "Tool execution aborted", isError: true } },
    ]);
    expect(abortedOnly.abortedBlocks).toHaveLength(1);
    const onlyBlock = abortedOnly.abortedBlocks![0] as { type: string; text: string };
    expect(onlyBlock.type).toBe("text");
    expect(onlyBlock.text).toContain("<conversation-checkpoint>");
    expect(onlyBlock.text).toContain("Tool execution aborted");

    const abortedWithUser = decideSync(rec(hist), [...hist, abortedTool, user("try another way")], "fp");
    expect(abortedWithUser.kind).toBe("continue");
    if (abortedWithUser.kind !== "continue") throw new Error("expected continue");
    expect(abortedWithUser.aborted).toBe(true);
    expect(abortedWithUser.blocks).toEqual([{ type: "text", text: "try another way" }]);
    expect(abortedWithUser.abortedBlocks).toHaveLength(2);
    expect((abortedWithUser.abortedBlocks![0] as any).text).toContain("<conversation-checkpoint>");
    expect((abortedWithUser.abortedBlocks![0] as any).text).toContain("Tool execution aborted");
    expect(abortedWithUser.abortedBlocks![1]).toEqual({ type: "text", text: "try another way" });
  });

  it("identifies OpenCode lowered tool media user messages with isToolMedia", () => {
    const mediaMsg: LanguageModelV3Message = {
      role: "user",
      content: [
        { type: "text", text: "Attached media from tool result:" },
        { type: "file", mediaType: "image/png", data: "AA" },
      ],
    };
    const multiMediaMsg: LanguageModelV3Message = {
      role: "user",
      content: [
        { type: "text", text: "Attached media from tool result:" },
        { type: "file", mediaType: "image/png", data: "AA" },
        { type: "file", mediaType: "application/pdf", data: "BB", filename: "doc.pdf" },
      ],
    };
    expect(isToolMedia(mediaMsg)).toBe(true);
    expect(isToolMedia(multiMediaMsg)).toBe(true);

    expect(isToolMedia(sys)).toBe(false);
    expect(isToolMedia(asst("Attached media from tool result:"))).toBe(false);
    expect(isToolMedia(toolMsg("c1", "read", { type: "text", value: "ok" }))).toBe(false);
    expect(isToolMedia(user("Attached media from tool result:"))).toBe(false);
    expect(isToolMedia({ role: "user", content: [] })).toBe(false);
    expect(
      isToolMedia({
        role: "user",
        content: [
          { type: "text", text: "Something else:" },
          { type: "file", mediaType: "image/png", data: "AA" },
        ],
      }),
    ).toBe(false);
    expect(
      isToolMedia({
        role: "user",
        content: [
          { type: "file", mediaType: "image/png", data: "AA" },
          { type: "file", mediaType: "image/jpeg", data: "BB" },
        ],
      }),
    ).toBe(false);
    expect(
      isToolMedia({
        role: "user",
        content: [
          { type: "text", text: "Attached media from tool result:" },
          { type: "file", mediaType: "image/png", data: "AA" },
          { type: "text", text: "extra user text" },
        ],
      }),
    ).toBe(false);
  });

  it("folds trailing isToolMedia files into last tool result without overwriting inline images or producing steering blocks", () => {
    const hist = [user("a")];
    const mediaMsg: LanguageModelV3Message = {
      role: "user",
      content: [
        { type: "text", text: "Attached media from tool result:" },
        { type: "file", mediaType: "image/jpeg", data: new Uint8Array([1, 2, 3]), filename: "extra.jpg" },
        { type: "file", mediaType: "application/pdf", data: "UEs=", filename: "report.pdf" },
        { type: "file", mediaType: "image/png", data: new URL("https://x.test/shot.png") },
        { type: "file", mediaType: "audio/mpeg", data: new URL("https://x.test/clip.mp3") },
        { type: "file", mediaType: "application/pdf", data: new URL("https://x.test/doc.pdf") },
      ],
    };
    const inlineTool = toolMsg("c2", "screenshot", {
      type: "content",
      value: [
        { type: "text", text: "shot" },
        { type: "image-data", data: "INLINE", mediaType: "image/png" },
      ],
    });
    const d = decideSync(
      rec(hist),
      [...hist, toolMsg("c1", "read", { type: "text", value: "first" }), inlineTool, mediaMsg],
      "fp",
    );
    expect(d).toEqual({
      kind: "continue",
      blocks: [],
      toolResults: [
        { toolCallId: "c1", outcome: { text: "first", isError: false } },
        {
          toolCallId: "c2",
          outcome: {
            text:
              "shot\n[file omitted: report.pdf]\n[image url: https://x.test/shot.png]\n" +
              "[audio url: https://x.test/clip.mp3]\n[file url: https://x.test/doc.pdf]",
            isError: false,
            images: [
              { data: "INLINE", mimeType: "image/png" },
              { data: "AQID", mimeType: "image/jpeg" },
            ],
          },
        },
      ],
    });

    // Empty outcome text gets no leading newline and creates images array when absent.
    const emptyTextTool = toolMsg("c3", "capture", { type: "text", value: "" });
    const dEmpty = decideSync(
      rec(hist),
      [
        ...hist,
        emptyTextTool,
        {
          role: "user",
          content: [
            { type: "text", text: "Attached media from tool result:" },
            { type: "file", mediaType: "text/csv", data: "YQ==", filename: "data.csv" },
            { type: "file", mediaType: "image/png", data: "QUJD" },
          ],
        },
      ],
      "fp",
    );
    expect(dEmpty).toEqual({
      kind: "continue",
      blocks: [],
      toolResults: [
        {
          toolCallId: "c3",
          outcome: {
            text: "[file omitted: data.csv]",
            isError: false,
            images: [{ data: "QUJD", mimeType: "image/png" }],
          },
        },
      ],
    });

    // Non-image-only isToolMedia appends fileNote without adding an images property.
    const dPdfOnly = decideSync(
      rec(hist),
      [
        ...hist,
        toolMsg("c3b", "read", { type: "text", value: "loaded" }),
        {
          role: "user",
          content: [
            { type: "text", text: "Attached media from tool result:" },
            { type: "file", mediaType: "application/pdf", data: "UEs=", filename: "spec.pdf" },
          ],
        },
      ],
      "fp",
    );
    expect(dPdfOnly).toEqual({
      kind: "continue",
      blocks: [],
      toolResults: [{ toolCallId: "c3b", outcome: { text: "loaded\n[file omitted: spec.pdf]", isError: false } }],
    });

    // Empty tool message (no tool-result parts) does not fold isToolMedia.
    const dNoResults = decideSync(
      rec(hist),
      [...hist, { role: "tool", content: [] }, mediaMsg],
      "fp",
    );
    expect(dNoResults.kind).toBe("continue");
    if (dNoResults.kind !== "continue") throw new Error("expected continue");
    expect(dNoResults.toolResults).toEqual([]);
    expect(dNoResults.blocks.length).toBeGreaterThan(0);

    // Aborted tool + trailing isToolMedia still covers the full tail in abortedBlocks.
    const abortedTool: LanguageModelV3Message = {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: "c4",
          toolName: "capture",
          output: { type: "text", value: "aborted" },
          providerOptions: { [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: true } },
        } as any,
      ],
    };
    const imgMedia: LanguageModelV3Message = {
      role: "user",
      content: [
        { type: "text", text: "Attached media from tool result:" },
        { type: "file", mediaType: "image/png", data: "QUJD", filename: "cap.png" },
      ],
    };
    const dAborted = decideSync(rec(hist), [...hist, abortedTool, imgMedia], "fp");
    expect(dAborted.kind).toBe("continue");
    if (dAborted.kind !== "continue") throw new Error("expected continue");
    expect(dAborted.aborted).toBe(true);
    expect(dAborted.blocks).toEqual([]);
    expect(dAborted.toolResults).toEqual([
      {
        toolCallId: "c4",
        outcome: { text: "aborted", isError: true, images: [{ data: "QUJD", mimeType: "image/png" }] },
      },
    ]);
    expect(dAborted.abortedBlocks).toContainEqual({ type: "image", data: "QUJD", mimeType: "image/png" });
  });

  it("keeps real user steering after tool + isToolMedia as continue blocks", () => {
    const hist = [user("a")];
    const mediaMsg: LanguageModelV3Message = {
      role: "user",
      content: [
        { type: "text", text: "Attached media from tool result:" },
        { type: "file", mediaType: "image/png", data: "QUJD" },
      ],
    };
    const d = decideSync(
      rec(hist),
      [...hist, toolMsg("c1", "read", { type: "text", value: "ok" }), mediaMsg, user("steer 1"), user("steer 2")],
      "fp",
    );
    expect(d).toEqual({
      kind: "continue",
      toolResults: [
        {
          toolCallId: "c1",
          outcome: { text: "ok", isError: false, images: [{ data: "QUJD", mimeType: "image/png" }] },
        },
      ],
      blocks: [
        { type: "text", text: "steer 1" },
        { type: "text", text: "steer 2" },
      ],
    });

    // Non-user message after tool + isToolMedia still falls back to catch-up.
    const mixed = decideSync(
      rec(hist),
      [...hist, toolMsg("c1", "read", { type: "text", value: "ok" }), mediaMsg, asst("mid"), user("later")],
      "fp",
    );
    expect(mixed.kind).toBe("catch-up");
  });

  it("renders isToolMedia as [tool] entry in checkpoints instead of [user]", () => {
    const mediaMsg: LanguageModelV3Message = {
      role: "user",
      content: [
        { type: "text", text: "Attached media from tool result:" },
        { type: "file", mediaType: "image/png", data: "QUJD", filename: "shot.png" },
      ],
    };
    const out = renderCheckpoint([
      user("goal"),
      toolMsg("c1", "capture", { type: "text", value: "captured" }),
      mediaMsg,
      user("follow-up"),
    ]);
    expect(out).toContain("[tool]\nAttached media from tool result:\n[file omitted: shot.png]");
    expect(out).not.toContain("[user]\nAttached media from tool result:");
    expect(out).toContain("[user]\ngoal");
    expect(out).toContain("[user]\nfollow-up");
  });

  it("prepends Attached image / Attached audio filename note in userBlocks when filename is present", () => {
    const d = decideSync(
      undefined,
      [
        {
          role: "user",
          content: [
            { type: "file", mediaType: "image/png", filename: "diagram.png", data: new Uint8Array([1, 2, 3]) },
            { type: "file", mediaType: "audio/wav", filename: "memo.wav", data: "QUJD" },
            { type: "file", mediaType: "image/jpeg", filename: "   ", data: "REVG" },
            { type: "file", mediaType: "audio/mpeg", data: "R0hJ" },
            { type: "file", mediaType: "application/pdf", filename: "spec.pdf", data: "AA" },
            { type: "file", mediaType: "image/gif", filename: "a.gif", data: new URL("https://x.test/a.gif") },
          ],
        },
      ],
      "fp",
    );
    expect(d.blocks).toEqual([
      { type: "text", text: "Attached image: diagram.png" },
      { type: "image", data: "AQID", mimeType: "image/png" },
      { type: "text", text: "Attached audio: memo.wav" },
      { type: "audio", data: "QUJD", mimeType: "audio/wav" },
      { type: "image", data: "REVG", mimeType: "image/jpeg" },
      { type: "audio", data: "R0hJ", mimeType: "audio/mpeg" },
      { type: "resource", resource: { uri: "file:///attachments/spec.pdf", mimeType: "application/pdf", blob: "AA" } },
      { type: "text", text: "[image url: https://x.test/a.gif]" },
    ]);
  });
});

describe("checkpoint byte budgeting", () => {
  const bytesOf = (s: string) => Buffer.byteLength(s, "utf8");
  const blocksBytes = (blocks: Array<{ type: string; text?: string }>) =>
    blocks
      .filter((b): b is { type: "text"; text: string } => b.type === "text")
      .reduce((sum, b, i) => sum + bytesOf(b.text) + (i > 0 ? 2 : 0), 0);

  it("leaves small checkpoints verbatim with no omission markers", () => {
    const out = renderCheckpoint([
      user("hello"),
      asst("reply"),
      toolMsg("c1", "read", { type: "text", value: "small output" }),
    ]);
    expect(out).not.toContain("omitted");
    expect(out).toContain("small output");
  });

  it("shrinks oversized tool outputs oldest-first within the default 160 KB cap while keeping trailing template intact", () => {
    const template = "<template>\n## Objective\n## Work State\n## Next Move\n</template>";
    const prompt: LanguageModelV3Prompt = [
      sys,
      user("initial task"),
      asst("reading files"),
      toolMsg("c1", "read", { type: "text", value: `OLD1-START\n${"a".repeat(80_000)}\nOLD1-END` }),
      toolMsg("c2", "read", { type: "text", value: `OLD2-START\n${"b".repeat(80_000)}\nOLD2-END` }),
      toolMsg("c3", "read", { type: "text", value: `OLD3-START\n${"c".repeat(80_000)}\nOLD3-END` }),
      asst("final check"),
      toolMsg("c4", "shell", { type: "text", value: "RECENT-TOOL-OUTPUT" }),
      user(template),
    ];
    const d = decideSync(undefined, prompt, "fp");
    expect(d.kind).toBe("fresh");
    expect(d.blocks).toHaveLength(2);
    expect(d.blocks[1]).toEqual({ type: "text", text: template });
    expect(blocksBytes(d.blocks)).toBeLessThanOrEqual(MAX_PROMPT_BYTES);
    const checkpoint = (d.blocks[0] as { type: "text"; text: string }).text;
    expect(checkpoint).toContain("OLD1-START");
    expect(checkpoint).toContain("OLD1-END");
    expect(checkpoint).toContain("bytes omitted");
    expect(checkpoint).toContain("RECENT-TOOL-OUTPUT");
    expect(checkpoint).toContain("initial task");
  });

  it("steps tool output shrinkage down through 4 KB, 1 KB, and stub tiers", () => {
    const msgs: LanguageModelV3Message[] = [
      user("goal"),
      toolMsg("c1", "read", { type: "text", value: "x".repeat(10_000) }),
      toolMsg("c2", "read", { type: "text", value: "y".repeat(10_000) }),
    ];

    const tier2 = renderCheckpoint(msgs, 3_500);
    expect(bytesOf(tier2)).toBeLessThanOrEqual(3_500);
    expect(tier2).toContain("bytes omitted");
    expect(tier2).not.toContain("tool output omitted:");

    const tier3 = renderCheckpoint(msgs, 400);
    expect(bytesOf(tier3)).toBeLessThanOrEqual(400);
    expect(tier3).toContain("[tool output omitted: 10000 bytes]");
  });

  it("preserves both template and retry prompt in compaction attempt 2 shape", () => {
    const template = "<template>\n## Objective\n## Requirements\n## Work State\n## Next Move\n</template>";
    const retry = "The previous response did not fill in the required summary template. Try again.";
    const prompt: LanguageModelV3Prompt = [
      sys,
      user("start"),
      toolMsg("c1", "read", { type: "text", value: "z".repeat(250_000) }),
      asst("working"),
      user(template),
      user(retry),
    ];
    const d = decideSync(undefined, prompt, "fp");
    expect(d.blocks).toHaveLength(2);
    expect(d.blocks[1]).toEqual({ type: "text", text: retry });
    expect(blocksBytes(d.blocks)).toBeLessThanOrEqual(MAX_PROMPT_BYTES);
    const checkpoint = (d.blocks[0] as { type: "text"; text: string }).text;
    expect(checkpoint).toContain(template);
  });

  it("caps oversized tool-call input JSON oldest-first", () => {
    const msgs: LanguageModelV3Message[] = [
      user("write files"),
      {
        role: "assistant",
        content: [
          { type: "text", text: "writing old" },
          { type: "tool-call", toolCallId: "tc1", toolName: "write", input: { content: "W".repeat(10_000) } },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "writing new" },
          { type: "tool-call", toolCallId: "tc2", toolName: "write", input: { content: "small" } },
        ],
      },
    ];
    const out = renderCheckpoint(msgs, 3_000);
    expect(bytesOf(out)).toBeLessThanOrEqual(3_000);
    expect(out).toContain("[tool-call:write id=tc1]");
    expect(out).toContain("bytes omitted");
    expect(out).toContain('[tool-call:write id=tc2] {"content":"small"}');
  });

  it("omits reasoning from all assistant messages while preserving text and tool calls under budgeting", () => {
    const msgs: LanguageModelV3Message[] = [
      user("q"),
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: `OLD-THINK-${"r".repeat(2_500)}` },
          { type: "text", text: "OLD-ANSWER" },
          { type: "tool-call", toolCallId: "tc1", toolName: "read", input: { path: "a.ts" } },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "reasoning", text: "NEW-THINK" },
          { type: "text", text: "NEW-ANSWER" },
        ],
      },
    ];
    const out = renderCheckpoint(msgs, 1_000);
    expect(bytesOf(out)).toBeLessThanOrEqual(1_000);
    expect(out).not.toContain("OLD-THINK");
    expect(out).not.toContain("NEW-THINK");
    expect(out).toContain("OLD-ANSWER");
    expect(out).toContain('[tool-call:read id=tc1] {"path":"a.ts"}');
    expect(out).toContain("NEW-ANSWER");
  });

  it("evicts oldest entries while pinning a small initial user message and keeping newest entries", () => {
    const msgs: LanguageModelV3Message[] = [
      user("INITIAL-GOAL"),
      ...Array.from({ length: 15 }, (_, i) => asst(`turn-${i}-${"m".repeat(120)}`)),
      user("LATEST-USER"),
    ];
    const out = renderCheckpoint(msgs, 600);
    expect(bytesOf(out)).toBeLessThanOrEqual(600);
    expect(out).toContain("INITIAL-GOAL");
    expect(out).toMatch(/\[\d+ earlier messages? omitted\]/);
    expect(out).toContain("LATEST-USER");
    expect(out).not.toContain("turn-0-");
  });

  it("evicts an oversized initial user message when pinning it would starve newer turns", () => {
    const msgs: LanguageModelV3Message[] = [
      user(`HUGE-INITIAL-${"h".repeat(800)}`),
      asst("middle"),
      user("LATEST-KEEP"),
    ];
    const out = renderCheckpoint(msgs, 400);
    expect(bytesOf(out)).toBeLessThanOrEqual(400);
    expect(out).not.toContain("HUGE-INITIAL");
    expect(out).toMatch(/\[1 earlier message omitted\]/);
    expect(out).toContain("LATEST-KEEP");
  });

  it("hard-clamps oversized single entries cleanly without splitting multi-byte UTF-8 characters", () => {
    const emojiText = "😀日本語".repeat(300);
    const out = renderCheckpoint([user(emojiText)], 400);
    expect(bytesOf(out)).toBeLessThanOrEqual(400);
    expect(out).not.toContain("\uFFFD");
    expect(out.startsWith("<conversation-checkpoint>\n")).toBe(true);
    expect(out.endsWith("\n</conversation-checkpoint>")).toBe(true);

    const toolOut = renderCheckpoint(
      [user("u"), toolMsg("c1", "read", { type: "text", value: "😀日本語".repeat(600) })],
      1_500,
    );
    expect(bytesOf(toolOut)).toBeLessThanOrEqual(1_500);
    expect(toolOut).not.toContain("\uFFFD");
  });

  it("budgets interrupted catch-up checkpoints", () => {
    const hist = [user("a")];
    const prompt: LanguageModelV3Prompt = [
      sys,
      ...hist,
      toolMsg("c1", "read", { type: "text", value: "k".repeat(20_000) }),
      user("after-interrupt"),
    ];
    const d = decideSync(rec(hist, { interrupted: true }), prompt, "fp", 2_000);
    expect(d.kind).toBe("catch-up");
    expect(d.blocks).toHaveLength(1);
    expect(blocksBytes(d.blocks)).toBeLessThanOrEqual(2_000);
    expect((d.blocks[0] as { type: "text"; text: string }).text).toContain("after-interrupt");
  });

  it("omits checkpoint when trailing user block leaves no room for wrapper", () => {
    const bigTrailing = "T".repeat(500);
    const d = decideSync(undefined, [user("old"), asst("mid"), user(bigTrailing)], "fp", 520);
    expect(d.kind).toBe("fresh");
    expect(d.blocks).toEqual([{ type: "text", text: bigTrailing }]);
  });

  it("respects tiny maxBytes smaller than checkpoint wrapper", () => {
    const out = renderCheckpoint([user("hello")], 20);
    expect(bytesOf(out)).toBeLessThanOrEqual(20);
    // bodyBudget positive but smaller than omission marker still stays within maxBytes
    const tight = renderCheckpoint([user("hello world ".repeat(10))], 65);
    expect(bytesOf(tight)).toBeLessThanOrEqual(65);
  });

  it("hard-clamps oversized last entry in multi-turn history and handles mixed trailing user blocks", () => {
    const clamped = renderCheckpoint([user("early"), asst("L".repeat(600))], 300);
    expect(bytesOf(clamped)).toBeLessThanOrEqual(300);
    expect(clamped).toContain("[1 earlier message omitted]");

    const multi = decideSync(
      undefined,
      [
        user("early"),
        {
          role: "user",
          content: [
            { type: "file", mediaType: "image/png", data: "AA" },
            { type: "text", text: "part-1" },
            { type: "text", text: "part-2" },
          ],
        },
      ],
      "fp",
      2_000,
    );
    expect(multi.blocks).toHaveLength(4);
    expect(blocksBytes(multi.blocks)).toBeLessThanOrEqual(2_000);

    const imageOnly = decideSync(
      undefined,
      [
        user("early"),
        {
          role: "user",
          content: [{ type: "file", mediaType: "image/png", data: "AA" }],
        },
      ],
      "fp",
      2_000,
    );
    expect(imageOnly.blocks).toHaveLength(2);
    expect(imageOnly.blocks[1]).toEqual({ type: "image", data: "AA", mimeType: "image/png" });
  });
});

describe("SessionStore", () => {
  async function tmp() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sess-"));
    return path.join(dir, "nested", "sessions.json");
  }

  it("round-trips with mode 0600 and deletes", async () => {
    const p = await tmp();
    const s = new SessionStore(p);
    expect(await s.get("a")).toBeUndefined();
    const r = rec([user("a")]);
    await Promise.all([s.set("a", r), s.set("b", r)]);
    expect(await s.get("a")).toEqual(r);
    expect(await s.get("b")).toEqual(r);
    expect((await fs.stat(p)).mode & 0o777).toBe(0o600);
    await s.delete("a");
    expect(await s.get("a")).toBeUndefined();
    expect(await new SessionStore(p).get("b")).toEqual(r);
  });

  it("treats corrupt file as empty and prunes old entries", async () => {
    const p = await tmp();
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, "{not json");
    const s = new SessionStore(p);
    expect(await s.get("x")).toBeUndefined();
    const old = rec([], { updatedAt: Date.now() - 31 * 24 * 3600 * 1000 });
    await fs.writeFile(p, JSON.stringify({ old }));
    await s.set("fresh", rec([]));
    expect(await s.get("old")).toBeUndefined();
    expect(await s.get("fresh")).toBeDefined();
    await fs.writeFile(p, "[1]");
    expect(await s.get("fresh")).toBeUndefined();
  });

  it("uses default path", () => {
    expect(new SessionStore().filePath.endsWith("sessions.json")).toBe(true);
  });
});

describe("canResumeSession", () => {
  const hist = [user("q1"), asst("a1")];

  it("allows resuming clean, interrupted (matching submittedHashes), and pendingTurn (with deliveredCount) records", () => {
    const next: LanguageModelV3Prompt = [sys, ...hist, user("q2")];
    const submittedHashes = [...hist, user("q2")].map(hashMessage);
    expect(canResumeSession(rec(hist), next, "fp")).toBe(true);
    expect(canResumeSession(rec(hist, { interrupted: true, submittedHashes }), next, "fp")).toBe(true);
    expect(canResumeSession(rec(hist, { pendingTurn: true, deliveredCount: hist.length }), next, "fp")).toBe(true);
  });

  it("allows resuming pendingTurn with deliveredCount < messageHashes.length even when no newer messages were appended", () => {
    const prompt: LanguageModelV3Prompt = [sys, ...hist, user("steer")];
    const r = rec([...hist, user("steer")], { pendingTurn: true, deliveredCount: 2 });
    expect(canResumeSession(r, prompt, "fp")).toBe(true);
  });

  it("rejects missing, empty, mismatched fingerprint, diverged prefix, legacy records, edited interrupted turns, or empty delta", () => {
    const next: LanguageModelV3Prompt = [sys, ...hist, user("q2")];
    const submittedHashes = [...hist, user("q2")].map(hashMessage);
    expect(canResumeSession(undefined, next, "fp")).toBe(false);
    expect(canResumeSession(rec([]), next, "fp")).toBe(false);
    expect(canResumeSession(rec(hist), next, "other-fp")).toBe(false);
    // Undo / rewind shorter than stored prefix cannot resume the old session.
    expect(canResumeSession(rec(hist), [sys, user("q1")], "fp")).toBe(false);
    // Interrupted record without submittedHashes (legacy or killed-on-timeout) cannot safely resume.
    expect(canResumeSession(rec(hist, { interrupted: true }), next, "fp")).toBe(false);
    // Interrupted turn edited from q2 -> q2-edited: submittedHashes no longer matches prefix.
    expect(
      canResumeSession(rec(hist, { interrupted: true, submittedHashes }), [sys, ...hist, user("q2-edited")], "fp"),
    ).toBe(false);
    // Legacy pendingTurn record without deliveredCount may have unsent deferred steering.
    expect(canResumeSession(rec(hist, { pendingTurn: true }), next, "fp")).toBe(false);
    // Interrupted or pendingTurn with nothing after start index would produce an empty catch-up block.
    expect(
      canResumeSession(rec(hist, { interrupted: true, submittedHashes: hist.map(hashMessage) }), [sys, ...hist], "fp"),
    ).toBe(false);
    expect(
      canResumeSession(rec(hist, { pendingTurn: true, deliveredCount: hist.length }), [sys, ...hist], "fp"),
    ).toBe(false);
  });

  it("canResumeSession and decideSync still match prefix after model switch strips reasoning", () => {
    const asstWithReasoning: LanguageModelV3Message = {
      role: "assistant",
      content: [
        { type: "reasoning", text: "deep thinking" },
        { type: "text", text: "hello " },
        { type: "text", text: "world" },
      ],
    };
    const asstStripped: LanguageModelV3Message = {
      role: "assistant",
      content: [{ type: "text", text: "hello world" }],
    };
    const storedRecord = rec([user("q1"), asstWithReasoning]);
    const nextPrompt: LanguageModelV3Prompt = [sys, user("q1"), asstStripped, user("q2")];

    expect(canResumeSession(storedRecord, nextPrompt, "fp")).toBe(true);
    const sync = decideSync(storedRecord, nextPrompt, "fp");
    expect(sync).toEqual({
      kind: "continue",
      blocks: [{ type: "text", text: "q2" }],
      toolResults: [],
    });
  });
});

describe("decideSync recoverPendingTurn", () => {
  const hist = [user("q1")];

  it("preserves trailing user image attachments while checkpointing historical tool results", () => {
    const imgBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const prompt: LanguageModelV3Prompt = [
      sys,
      ...hist,
      { role: "assistant", content: [{ type: "tool-call", toolCallId: "t1", toolName: "read", input: { path: "a" } }] },
      toolMsg("t1", "read", { type: "text", value: "file A" }),
      {
        role: "user",
        content: [
          { type: "text", text: "inspect this screenshot" },
          { type: "file", mediaType: "image/png", data: imgBytes },
        ],
      },
    ];
    const r = rec(hist, { pendingTurn: true, deliveredCount: hist.length });
    const d = decideSync(r, prompt, "fp", undefined, { recoverPendingTurn: true });
    expect(d.kind).toBe("catch-up");
    expect(d.blocks[0]).toEqual({
      type: "text",
      text: expect.stringContaining("file A"),
    });
    expect(d.blocks).toContainEqual({ type: "text", text: "inspect this screenshot" });
    expect(d.blocks).toContainEqual({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(imgBytes).toString("base64"),
    });
  });
});

describe("trailingUserStartIndex", () => {
  it("returns the index of trailing non-system user messages or undefined", () => {
    expect(trailingUserStartIndex([sys, user("a"), asst("b"), user("steer 1")])).toBe(2);
    expect(trailingUserStartIndex([sys, user("a"), asst("b"), user("steer 1"), user("steer 2")])).toBe(2);
    expect(trailingUserStartIndex([sys, user("a"), asst("b")])).toBeUndefined();
  });

  it("stops after lowered tool-media user messages (isToolMedia)", () => {
    const tool = toolMsg("c1", "read", { type: "text", value: "ok" });
    const toolMedia: LanguageModelV3Message = {
      role: "user",
      content: [
        { type: "text", text: "Attached media from tool result:" },
        { type: "file", data: new Uint8Array([1, 2, 3]), mediaType: "image/png" },
      ],
    };
    expect(isToolMedia(toolMedia)).toBe(true);
    expect(trailingUserStartIndex([sys, user("a"), asst("b"), tool, toolMedia, user("steer 1")])).toBe(4);
    expect(trailingUserStartIndex([sys, user("a"), asst("b"), tool, toolMedia, user("steer 1"), user("steer 2")])).toBe(4);
    expect(trailingUserStartIndex([sys, user("a"), asst("b"), tool, toolMedia])).toBeUndefined();
  });
});

describe("decideForkDelta", () => {
  const hist = [user("q1"), asst("a1"), user("q2")];

  it("rejects missing, empty, interrupted, or pendingTurn records", () => {
    const prompt: LanguageModelV3Prompt = [sys, ...hist, asst("a2"), user("summarize")];
    expect(decideForkDelta(undefined, prompt)).toBeUndefined();
    expect(decideForkDelta(rec([]), prompt)).toBeUndefined();
    expect(decideForkDelta(rec(hist, { interrupted: true }), prompt)).toBeUndefined();
    expect(decideForkDelta(rec(hist, { pendingTurn: true }), prompt)).toBeUndefined();
  });

  it("rejects mid-conversation forks and mutated prefixes", () => {
    // Mid-conversation fork (prompt shorter than stored history)
    expect(decideForkDelta(rec(hist), [sys, user("q1"), asst("a1"), user("branch")])).toBeUndefined();
    expect(decideForkDelta(rec(hist), [sys, user("q1"), user("branch")])).toBeUndefined();
    // Mutated earlier message (e.g. compressed/pruned history)
    expect(
      decideForkDelta(rec(hist), [sys, user("q1-edited"), asst("a1"), user("q2"), asst("a2"), user("summarize")]),
    ).toBeUndefined();
  });

  it("rejects when there is no non-empty delta after the prefix", () => {
    expect(decideForkDelta(rec(hist), [sys, ...hist])).toBeUndefined();
    expect(decideForkDelta(rec(hist), [sys, ...hist, asst("a2")])).toBeUndefined();
    expect(decideForkDelta(rec(hist), [sys, ...hist, asst("a2"), user("   ")])).toBeUndefined();
  });

  it("returns only trailing user blocks when record is an exact prefix", () => {
    expect(decideForkDelta(rec(hist), [sys, ...hist, asst("a2"), user("summarize")])).toEqual([
      { type: "text", text: "summarize" },
    ]);
    expect(decideForkDelta(rec(hist), [sys, ...hist, asst("a2"), user("part1"), user("part2")])).toEqual([
      { type: "text", text: "part1" },
      { type: "text", text: "part2" },
    ]);
  });

  it("packs non-user tail turns as a bounded checkpoint plus trailing user message", () => {
    const delta = decideForkDelta(
      rec([user("q1")]),
      [sys, user("q1"), asst("a1"), user("q2"), asst("a2"), user("summarize")],
      2_000,
    );
    expect(delta).toHaveLength(2);
    expect(delta![0]).toMatchObject({ type: "text" });
    expect((delta![0] as { text: string }).text).toContain("q2");
    expect((delta![0] as { text: string }).text).not.toContain("q1");
    expect(delta![1]).toEqual({ type: "text", text: "summarize" });
  });
});
