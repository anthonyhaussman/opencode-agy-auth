import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { agyAcpDataDir } from "../../src/acp/constants";
import {
  decidePermission,
  isPathInside,
  openCodeOutputDirs,
  openCodeShellOutputDir,
  openCodeToolOutputDir,
} from "../../src/acp/permission";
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

  describe("read_file of OpenCode output files on win32", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "agy-perm-win-"));
    const localAppData = path.join(root, "local-app-data");
    const userProfile = path.join(root, "user-profile");
    const homeDir = path.join(root, "home-dir");

    const localToolOut = path.join(localAppData, "opencode", "tool-output");
    const localShellOut = path.join(localAppData, "opencode", "shell", "abc123");
    const siblingEvil = path.join(localAppData, "opencode", "tool-output-evil");
    const profileToolOut = path.join(userProfile, ".local", "share", "opencode", "tool-output");
    const profileShellOut = path.join(userProfile, ".local", "share", "opencode", "shell");
    mkdirSync(localToolOut, { recursive: true });
    mkdirSync(localShellOut, { recursive: true });
    mkdirSync(siblingEvil, { recursive: true });
    mkdirSync(profileToolOut, { recursive: true });
    mkdirSync(profileShellOut, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    const localToolFile = path.join(localToolOut, "tool_1.txt");
    const localShellFile = path.join(localShellOut, "sh_1.out");
    const siblingFile = path.join(siblingEvil, "evil.txt");
    const profileToolFile = path.join(profileToolOut, "tool_2.txt");
    const profileShellFile = path.join(profileShellOut, "sh_2.out");
    const outsideSecret = path.join(root, "secret.txt");
    const escapeLink = path.join(localToolOut, "escape_link");

    writeFileSync(localToolFile, "tool output");
    writeFileSync(localShellFile, "shell output");
    writeFileSync(siblingFile, "evil");
    writeFileSync(profileToolFile, "profile tool output");
    writeFileSync(profileShellFile, "profile shell output");
    writeFileSync(outsideSecret, "secret");
    symlinkSync(outsideSecret, escapeLink);

    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
    });

    const read = (rawInput: unknown) => req({ toolCallId: "rw1", name: "read_file", rawInput });

    it("allows files under LOCALAPPDATA tool-output and shell dirs", () => {
      const env = { LOCALAPPDATA: localAppData, HOME: homeDir };
      expect(decidePermission(read({ Path: localToolFile }), env, "win32").allowed).toBe(true);
      expect(decidePermission(read({ Path: localShellFile }), env, "win32").allowed).toBe(true);
    });

    it("allows files under USERPROFILE/.local/share when HOME is unset", () => {
      const env = { USERPROFILE: userProfile };
      expect(decidePermission(read({ Path: profileToolFile }), env, "win32").allowed).toBe(true);
      expect(decidePermission(read({ Path: profileShellFile }), env, "win32").allowed).toBe(true);
    });

    it("does not add USERPROFILE fallback when HOME is set", () => {
      const env = { USERPROFILE: userProfile, HOME: homeDir };
      expect(decidePermission(read({ Path: profileToolFile }), env, "win32").allowed).toBe(false);
    });

    it("rejects sibling-prefix directories and symlinks pointing outside", () => {
      const env = { LOCALAPPDATA: localAppData, USERPROFILE: userProfile };
      expect(decidePermission(read({ Path: siblingFile }), env, "win32").allowed).toBe(false);
      expect(decidePermission(read({ Path: escapeLink }), env, "win32").allowed).toBe(false);
      expect(decidePermission(read({ Path: outsideSecret }), env, "win32").allowed).toBe(false);
      expect(decidePermission(read({ Path: localToolOut }), env, "win32").allowed).toBe(false);
    });

    it("rejects missing Windows absolute paths and relative paths cleanly", () => {
      const env = { LOCALAPPDATA: localAppData };
      expect(decidePermission(read({ Path: "C:\\nonexistent\\opencode\\tool-output\\a.txt" }), env, "win32").allowed).toBe(false);
      expect(decidePermission(read({ Path: "tool_1.txt" }), env, "win32").allowed).toBe(false);
    });
  });
});

describe("openCodeOutputDirs", () => {
  it("keeps openCodeToolOutputDir and openCodeShellOutputDir backward-compatible", () => {
    const env = { XDG_DATA_HOME: "/xdg" };
    expect(openCodeToolOutputDir(env)).toBe(path.join("/xdg", "opencode", "tool-output"));
    expect(openCodeShellOutputDir(env)).toBe(path.join("/xdg", "opencode", "shell"));
  });

  it("ignores LOCALAPPDATA and USERPROFILE on non-win32", () => {
    const env = { XDG_DATA_HOME: "/xdg", LOCALAPPDATA: "/local", USERPROFILE: "/profile" };
    expect(openCodeOutputDirs(env, "linux")).toEqual([
      path.join("/xdg", "opencode", "tool-output"),
      path.join("/xdg", "opencode", "shell"),
    ]);
  });

  it("includes LOCALAPPDATA and USERPROFILE (when HOME unset) on win32 and deduplicates", () => {
    const env = { XDG_DATA_HOME: "/shared", LOCALAPPDATA: "/shared", USERPROFILE: "/profile" };
    expect(openCodeOutputDirs(env, "win32")).toEqual([
      path.join("/shared", "opencode", "tool-output"),
      path.join("/shared", "opencode", "shell"),
      path.join("/profile", ".local", "share", "opencode", "tool-output"),
      path.join("/profile", ".local", "share", "opencode", "shell"),
    ]);
  });
});

describe("isPathInside", () => {
  it("matches Windows paths case-insensitively across drives and slashes", () => {
    expect(
      isPathInside(
        "C:\\Users\\Alice\\AppData\\Local\\opencode\\tool-output",
        "c:\\users\\alice\\appdata\\local\\opencode\\tool-output\\x.txt",
        "win32",
      ),
    ).toBe(true);
    expect(
      isPathInside(
        "C:\\Users\\Alice\\AppData\\Local\\opencode\\tool-output\\",
        "c:/users/alice/appdata/local/opencode/tool-output/sub/x.txt",
        "win32",
      ),
    ).toBe(true);
    expect(
      isPathInside(
        "C:\\Users\\Alice\\AppData\\Local\\opencode\\tool-output\\\\",
        "C:/Users/Alice/AppData/Local/opencode/tool-output/x.txt",
        "win32",
      ),
    ).toBe(true);
    expect(isPathInside("C:\\", "c:\\x.txt", "win32")).toBe(true);
  });

  it("rejects Windows sibling prefixes, same paths, cross-drive paths, and traversal", () => {
    const base = "C:\\Users\\Alice\\AppData\\Local\\opencode\\tool-output";
    expect(isPathInside(base, `${base}-evil\\x.txt`, "win32")).toBe(false);
    expect(isPathInside(base, base, "win32")).toBe(false);
    expect(isPathInside(base, `${base}\\`, "win32")).toBe(false);
    expect(isPathInside(base, `${base}\\\\`, "win32")).toBe(false);
    expect(isPathInside("C:\\", "C:\\", "win32")).toBe(false);
    expect(isPathInside("\\", "\\\\server\\share\\x", "win32")).toBe(false);
    expect(isPathInside("\\", "\\x", "win32")).toBe(true);
    expect(isPathInside(base, "D:\\Users\\Alice\\AppData\\Local\\opencode\\tool-output\\x.txt", "win32")).toBe(false);
    expect(isPathInside(base, `${base}\\..\\secret.txt`, "win32")).toBe(false);
  });

  it("handles POSIX containment, roots, trailing slashes, and case sensitivity", () => {
    expect(isPathInside("/a/tool-output", "/a/tool-output/x", "linux")).toBe(true);
    expect(isPathInside("/a/tool-output///", "/a/tool-output/x", "linux")).toBe(true);
    expect(isPathInside("/", "/x", "linux")).toBe(true);
    expect(isPathInside("/", "/", "linux")).toBe(false);
    expect(isPathInside("/a/tool-output", "/a/tool-output-evil/x", "linux")).toBe(false);
    expect(isPathInside("/a/tool-output", "/a/tool-output", "linux")).toBe(false);
    expect(isPathInside("/a/tool-output", "/a/tool-output/", "linux")).toBe(false);
    expect(isPathInside("/a/Tool-Output", "/a/tool-output/x", "linux")).toBe(false);
    expect(isPathInside("", "/a/x", "linux")).toBe(false);
    expect(isPathInside("/a", "", "linux")).toBe(false);
  });
});

describe("agyAcpDataDir on win32", () => {
  it("prefers XDG_DATA_HOME, then LOCALAPPDATA, then USERPROFILE, then HOME, then os.homedir", () => {
    expect(
      agyAcpDataDir(
        { XDG_DATA_HOME: "C:\\xdg", LOCALAPPDATA: "C:\\local", USERPROFILE: "C:\\user", HOME: "C:\\home" },
        "win32",
      ),
    ).toBe(path.join("C:\\xdg", "opencode", "agy-acp"));

    expect(
      agyAcpDataDir({ LOCALAPPDATA: "C:\\local", USERPROFILE: "C:\\user", HOME: "C:\\home" }, "win32"),
    ).toBe(path.join("C:\\local", "opencode", "agy-acp"));

    expect(agyAcpDataDir({ USERPROFILE: "C:\\user", HOME: "C:\\home" }, "win32")).toBe(
      path.join("C:\\user", ".local", "share", "opencode", "agy-acp"),
    );

    expect(agyAcpDataDir({ HOME: "C:\\home" }, "win32")).toBe(
      path.join("C:\\home", ".local", "share", "opencode", "agy-acp"),
    );

    expect(agyAcpDataDir({}, "win32")).toBe(path.join(os.homedir(), ".local", "share", "opencode", "agy-acp"));
  });

  it("ignores LOCALAPPDATA and USERPROFILE on non-win32", () => {
    expect(agyAcpDataDir({ LOCALAPPDATA: "/local", USERPROFILE: "/user", HOME: "/home" }, "linux")).toBe(
      path.join("/home", ".local/share", "opencode", "agy-acp"),
    );
  });
});
