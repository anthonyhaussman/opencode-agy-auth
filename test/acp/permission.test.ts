import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decidePermission } from "../../src/acp/permission";
import type { AcpPermissionOption, AcpPermissionRequest } from "../../src/acp/process";

const BOTH: AcpPermissionOption[] = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
];

function req(toolCall: AcpPermissionRequest["toolCall"], options = BOTH): AcpPermissionRequest {
  return { sessionId: "s1", toolCall, options };
}

const bridgeCall = {
  toolCallId: "t1",
  name: "call_mcp_tool",
  rawInput: { ServerName: "opencode-bridge_bridge", ToolName: "read", Arguments: { path: "a" } },
};

describe("decidePermission", () => {
  it("allows a bridge call with allow_once", () => {
    expect(decidePermission(req(bridgeCall))).toEqual({
      response: { outcome: { outcome: "selected", optionId: "allow" } },
      allowed: true,
    });
  });

  it("rejects read_file", () => {
    const r = decidePermission(req({ toolCallId: "t2", name: "read_file", rawInput: { path: "/x" } }));
    expect(r).toEqual({ response: { outcome: { outcome: "selected", optionId: "deny" } }, allowed: false });
  });

  it("rejects a foreign MCP server", () => {
    const r = decidePermission(
      req({ ...bridgeCall, rawInput: { ServerName: "lean-ctx_server", ToolName: "x", Arguments: {} } }),
    );
    expect(r.response).toEqual({ outcome: { outcome: "selected", optionId: "deny" } });
    expect(r.allowed).toBe(false);
  });

  it("cancels when no reject option exists", () => {
    const r = decidePermission(req({ toolCallId: "t3", name: "run_command" }, [BOTH[0]!]));
    expect(r.response).toEqual({ outcome: { outcome: "cancelled" } });
  });

  it("selects allow_always when it is the only allow option", () => {
    const r = decidePermission(req(bridgeCall, [{ optionId: "always", kind: "allow_always" }]));
    expect(r.response).toEqual({ outcome: { outcome: "selected", optionId: "always" } });
  });

  it("falls back to reject_always", () => {
    const r = decidePermission(req({ toolCallId: "t4", name: "write_file" }, [{ optionId: "never", kind: "reject_always" }]));
    expect(r.response).toEqual({ outcome: { outcome: "selected", optionId: "never" } });
  });

  describe("read_file of OpenCode tool-output files", () => {
    const data = mkdtempSync(path.join(os.tmpdir(), "agy-perm-"));
    const outDir = path.join(data, "opencode", "tool-output");
    mkdirSync(outDir, { recursive: true });
    const inside = path.join(outDir, "tool_abc");
    writeFileSync(inside, "x");
    const outside = path.join(data, "secret.txt");
    writeFileSync(outside, "s");
    const escape = path.join(outDir, "link");
    symlinkSync(outside, escape);
    const env = { XDG_DATA_HOME: data };
    const read = (rawInput: unknown) => req({ toolCallId: "r1", name: "read_file", rawInput });

    it("allows a file inside the tool-output directory", () => {
      expect(decidePermission(read({ Path: inside, StartLine: 1, EndLine: 9 }), env)).toEqual({
        response: { outcome: { outcome: "selected", optionId: "allow" } },
        allowed: true,
      });
      expect(decidePermission(read({ AbsolutePath: inside }), env).allowed).toBe(true);
      expect(decidePermission(read({ path: inside }), env).allowed).toBe(true);
    });

    it("allows saved shell output files", () => {
      const shellDir = path.join(data, "opencode", "shell", "189d24e8");
      mkdirSync(shellDir, { recursive: true });
      const out = path.join(shellDir, "sh_1.out");
      writeFileSync(out, "1\n2\n");
      expect(decidePermission(read({ Path: out }), env).allowed).toBe(true);
      expect(decidePermission(read({ Path: path.join(data, "opencode", "shell") }), env).allowed).toBe(false);
      expect(decidePermission(read({ Path: path.join(data, "opencode", "auth.json") }), env).allowed).toBe(false);
    });

    it("rejects files outside it, escapes and symlinks out", () => {
      expect(decidePermission(read({ Path: outside }), env).allowed).toBe(false);
      expect(decidePermission(read({ Path: path.join(outDir, "..", "..", "secret.txt") }), env).allowed).toBe(false);
      expect(decidePermission(read({ Path: escape }), env).allowed).toBe(false);
      expect(decidePermission(read({ Path: outDir }), env).allowed).toBe(false);
      expect(decidePermission(read({ Path: path.join(outDir, "missing") }), env).allowed).toBe(false);
      expect(decidePermission(read({ Path: "tool_abc" }), env).allowed).toBe(false);
      expect(decidePermission(read({}), env).allowed).toBe(false);
      expect(decidePermission(read(undefined), env).allowed).toBe(false);
    });

    it("rejects other tools aimed at the tool-output directory", () => {
      const r = decidePermission(req({ toolCallId: "w1", name: "write_file", rawInput: { Path: inside } }), env);
      expect(r.allowed).toBe(false);
    });
  });

  it("treats a missing tool call and options as a violation", () => {
    const r = decidePermission({ sessionId: "s1" } as unknown as AcpPermissionRequest);
    expect(r).toEqual({ response: { outcome: { outcome: "cancelled" } }, allowed: false });
  });
});
