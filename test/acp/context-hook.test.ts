import { describe, expect, it } from "vitest";
import { AGY_ACP_PROVIDER_ID } from "../../src/acp/constants";
import { flagContextToolErrors } from "../../src/acp/context-hook";

describe("flagContextToolErrors", () => {
  it("flags tool-result errors with toolError and toolAborted on tool and assistant messages", () => {
    const messages = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "shell",
            result: { type: "error", value: "command failed" },
          },
          {
            type: "tool-result",
            toolCallId: "c2",
            toolName: "shell",
            result: { type: "error", value: { error: { type: "aborted", message: "user aborted" } } },
          },
        ],
      },
      {
        role: "assistant",
        content: [
          { type: "text", text: "calling tool" },
          {
            type: "tool-result",
            toolCallId: "c3",
            toolName: "read",
            result: { type: "error", value: { error: { type: "aborted" } } },
          },
        ],
      },
    ];

    const out = flagContextToolErrors(messages);
    expect(out[0].content[0].providerMetadata).toEqual({
      [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: false },
    });
    expect(out[0].content[1].providerMetadata).toEqual({
      [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: true },
    });
    expect(out[1].content[0]).toBe(messages[1]!.content[0]);
    expect(out[1].content[1].providerMetadata).toEqual({
      [AGY_ACP_PROVIDER_ID]: { toolError: true, toolAborted: true },
    });

    const custom = flagContextToolErrors(messages, "custom-provider");
    expect(custom[0].content[0].providerMetadata).toEqual({
      "custom-provider": { toolError: true, toolAborted: false },
    });
  });

  it("preserves sibling providerMetadata keys and does not mutate input messages", () => {
    const siblingMeta = Object.freeze({ keep: true, nested: "ok" });
    const ownMeta = Object.freeze({ existing: 42 });
    const providerMetadata = Object.freeze({
      "other-plugin": siblingMeta,
      [AGY_ACP_PROVIDER_ID]: ownMeta,
    });
    const errorPart = Object.freeze({
      type: "tool-result",
      toolCallId: "c1",
      toolName: "edit",
      result: Object.freeze({ type: "error", value: "not found" }),
      providerMetadata,
    });
    const okPart = Object.freeze({
      type: "tool-result",
      toolCallId: "c2",
      toolName: "read",
      result: Object.freeze({ type: "text", value: "contents" }),
    });
    const msg = Object.freeze({
      role: "tool",
      content: Object.freeze([errorPart, okPart]),
    });
    const input = Object.freeze([msg]);

    const out = flagContextToolErrors(input);
    expect(out).not.toBe(input);
    expect(out[0]).not.toBe(msg);
    expect(out[0].content[0]).not.toBe(errorPart);
    expect(out[0].content[1]).toBe(okPart);
    expect(out[0].content[0].providerMetadata).toEqual({
      "other-plugin": { keep: true, nested: "ok" },
      [AGY_ACP_PROVIDER_ID]: { existing: 42, toolError: true, toolAborted: false },
    });
    expect(errorPart.providerMetadata).toBe(providerMetadata);
    expect((errorPart.providerMetadata as any)[AGY_ACP_PROVIDER_ID]).toEqual({ existing: 42 });
  });

  it("leaves non-error tool results and user messages untouched", () => {
    const userMsg = {
      role: "user",
      content: [
        { type: "text", text: "hi" },
        { type: "tool-result", toolCallId: "u1", result: { type: "error", value: "ignored" } },
      ],
    };
    const systemMsg = { role: "system", content: "sys" };
    const assistantNoErr = {
      role: "assistant",
      content: [
        { type: "text", text: "ok" },
        { type: "tool-call", toolCallId: "c1", toolName: "read", input: {} },
        { type: "tool-result", toolCallId: "c1", result: { type: "text", value: "done" } },
      ],
    };
    const toolOk = {
      role: "tool",
      content: [
        { type: "tool-result", toolCallId: "c2", result: { type: "text", value: "ok" } },
        { type: "tool-result", toolCallId: "c3" },
      ],
    };
    const input = [userMsg, systemMsg, assistantNoErr, toolOk];

    const out = flagContextToolErrors(input);
    expect(out[0]).toBe(userMsg);
    expect(out[1]).toBe(systemMsg);
    expect(out[2]).toBe(assistantNoErr);
    expect(out[3]).toBe(toolOk);
  });
});
