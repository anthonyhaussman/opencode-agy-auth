import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bridgeLaunchEnv, ensureAgyPlugin } from "../../src/acp/agy-plugin";
import type { ExecFn } from "../../src/acp/binary";

let dataDir: string;
let calls: string[][];

const exec: ExecFn = async (_file, args) => {
  calls.push([...args]);
  return { stdout: "- opencode-bridge (enabled, 1.2.1)\n", stderr: "" };
};

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "agy-electron-"));
  calls = [];
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("Electron bridge runtime", () => {
  it("runs an Electron host as Node without changing Bun or Node behavior", () => {
    expect(bridgeLaunchEnv({ node: "24.24.0", electron: "45.8.1" })).toEqual({
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(bridgeLaunchEnv({ node: "24.24.0", bun: "1.3.0" })).toEqual({ BUN_BE_BUN: "1" });
    expect(bridgeLaunchEnv({ node: "24.24.0" })).toBeUndefined();
  });

  it("repairs an existing Electron installation and stays current on retry", async () => {
    const options = {
      agyPath: "agy",
      dataDir,
      nodePath: "/Applications/Example.app/Contents/MacOS/Example Helper",
      exec,
    };
    // The old installer persisted the Electron executable without its runtime flag.
    await ensureAgyPlugin({ ...options, launchEnv: {} });
    calls = [];

    const launchEnv = bridgeLaunchEnv({ electron: "45.8.1" });
    const result = await ensureAgyPlugin({ ...options, launchEnv });
    expect(result.status).toBe("updated");
    expect(calls).toContainEqual(["plugin", "uninstall", "opencode-bridge"]);
    const config = JSON.parse(await readFile(path.join(result.dir, "mcp_config.json"), "utf8"));
    expect(config.mcpServers.bridge).toEqual({
      command: options.nodePath,
      args: [path.join(result.dir, "bridge-proxy.mjs")],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    });
    const stamp = JSON.parse(await readFile(path.join(dataDir, "agy-plugin", "installed.json"), "utf8"));
    expect(stamp.launchEnv).toEqual({ ELECTRON_RUN_AS_NODE: "1" });

    calls = [];
    expect((await ensureAgyPlugin({ ...options, launchEnv })).status).toBe("current");
    expect(calls).toEqual([["plugin", "list"]]);
  });

  it("reconfigures the shared bridge when switching between Electron and Bun", async () => {
    const electron = {
      agyPath: "agy",
      dataDir,
      nodePath: "/Applications/Example.app/Contents/MacOS/Example Helper",
      launchEnv: bridgeLaunchEnv({ electron: "45.8.1" }),
      exec,
    };
    const bun = {
      ...electron,
      nodePath: "/opt/opencode",
      launchEnv: bridgeLaunchEnv({ bun: "1.3.0" }),
    };
    await ensureAgyPlugin(electron);
    for (const options of [bun, electron]) {
      const result = await ensureAgyPlugin(options);
      expect(result.status).toBe("updated");
      const config = JSON.parse(await readFile(path.join(result.dir, "mcp_config.json"), "utf8"));
      expect(config.mcpServers.bridge.command).toBe(options.nodePath);
      expect(config.mcpServers.bridge.env).toEqual(options.launchEnv);
      expect((await ensureAgyPlugin(options)).status).toBe("current");
    }
  });
});
