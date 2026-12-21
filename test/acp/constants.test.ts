import { describe, expect, it } from "vitest";
import {
  AGY_AGENT_NAME,
  AGY_PLUGIN_NAME,
  AGY_SIDE_AGENT_NAME,
  AGY_SIDE_SPAWN_ARGS,
  AGY_SPAWN_ARGS,
  ALLOWED_BUILTINS,
  BRIDGE_SERVER_KEY,
  BRIDGE_SERVER_NAME,
  HANDOVER_TIMEOUT_MS,
  MCP_HARD_TIMEOUT_MS,
  MCP_SOFT_TIMEOUT_MS,
  AGY_TOOL_TIMEOUT_ENV,
  MAX_SOFT_TIMEOUT_MS,
  MIN_TOOL_TIMEOUT_MS,
  SIDE_POOL_KEY,
  STARTUP_TIMEOUT_MS,
  agyAcpDataDir,
  agyMcpSchemaDir,
} from "../../src/acp/constants";
import os from "node:os";
import path from "node:path";

describe("acp constants", () => {
  it("builds the bridge server name", () => {
    expect(BRIDGE_SERVER_NAME).toBe(`${AGY_PLUGIN_NAME}_${BRIDGE_SERVER_KEY}`);
  });

  it("uses the expected spawn args", () => {
    expect([...AGY_SPAWN_ARGS]).toEqual(["acp", "--agent", AGY_AGENT_NAME]);
    expect(AGY_SIDE_AGENT_NAME).toBe("opencode-side");
    expect([...AGY_SIDE_SPAWN_ARGS]).toEqual(["acp", "--agent", AGY_SIDE_AGENT_NAME]);
    expect(SIDE_POOL_KEY).toBe("\0side");
  });

  it("uses a 60s startup timeout and 10s reload handover timeout", () => {
    expect(STARTUP_TIMEOUT_MS).toBe(60_000);
    expect(HANDOVER_TIMEOUT_MS).toBe(10_000);
  });

  it("soft timeout is below hard timeout", () => {
    expect(MCP_SOFT_TIMEOUT_MS).toBeLessThan(MCP_HARD_TIMEOUT_MS);
  });

  it("caps the configurable soft timeout below agy's MCP limit", () => {
    expect(MCP_SOFT_TIMEOUT_MS).toBeLessThanOrEqual(MAX_SOFT_TIMEOUT_MS);
    expect(MAX_SOFT_TIMEOUT_MS).toBeLessThan(MCP_HARD_TIMEOUT_MS);
    expect(MIN_TOOL_TIMEOUT_MS).toBe(1_000);
    expect(AGY_TOOL_TIMEOUT_ENV).toBe("OPENCODE_AGY_TOOL_TIMEOUT_MS");
  });

  it("allows exactly three builtins, without read_file", () => {
    expect(ALLOWED_BUILTINS.size).toBe(3);
    expect(ALLOWED_BUILTINS.has("read_file")).toBe(false);
    expect(ALLOWED_BUILTINS.has("call_mcp_tool")).toBe(false);
  });

  it("resolves data dir from XDG_DATA_HOME", () => {
    expect(agyAcpDataDir({ XDG_DATA_HOME: "/x" })).toBe("/x/opencode/agy-acp");
  });

  it("falls back to HOME then os.homedir for data dir", () => {
    expect(agyAcpDataDir({ HOME: "/h" })).toBe("/h/.local/share/opencode/agy-acp");
    expect(agyAcpDataDir({})).toBe(`${os.homedir()}/.local/share/opencode/agy-acp`);
  });

  it("resolves the win32 data dir from XDG_DATA_HOME, LOCALAPPDATA, USERPROFILE, HOME, then os.homedir", () => {
    const join = (...p: string[]) => path.join(...p, "opencode", "agy-acp");
    expect(agyAcpDataDir({ XDG_DATA_HOME: "/x", LOCALAPPDATA: "/l" }, "win32")).toBe(join("/x"));
    expect(agyAcpDataDir({ LOCALAPPDATA: "/l", USERPROFILE: "/u" }, "win32")).toBe(join("/l"));
    expect(agyAcpDataDir({ USERPROFILE: "/u", HOME: "/h" }, "win32")).toBe(join("/u", ".local", "share"));
    expect(agyAcpDataDir({ HOME: "/h" }, "win32")).toBe(join("/h", ".local", "share"));
    expect(agyAcpDataDir({}, "win32")).toBe(join(os.homedir(), ".local", "share"));
  });

  it("resolves the mcp schema dir", () => {
    expect(agyMcpSchemaDir("/h")).toMatch(/\/\.gemini\/antigravity-cli\/mcp\/opencode-bridge_bridge$/);
    expect(agyMcpSchemaDir()).toContain(os.homedir());
  });
});
