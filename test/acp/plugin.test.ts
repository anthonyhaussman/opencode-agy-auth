import { afterEach, describe, expect, it, vi } from "vitest";

const register = vi.hoisted(() => ({ registerAgyAcpProvider: vi.fn() }));
vi.mock("../../src/acp/register", () => register);

import plugin, { agyPluginDefinition, setupAgyPlugin } from "../../index";
import { AGY_PLUGIN_ID } from "../../src/acp/plugin";

const ctx = {} as never;

afterEach(() => {
  vi.restoreAllMocks();
  register.registerAgyAcpProvider.mockReset();
});

describe("plugin entry point", () => {
  it("exports one v2 plugin that only registers google-agy-acp", async () => {
    expect(plugin).toBe(agyPluginDefinition);
    expect(plugin.id).toBe(AGY_PLUGIN_ID);
    expect(plugin.setup).toBe(setupAgyPlugin);
    await plugin.setup(ctx);
    expect(register.registerAgyAcpProvider).toHaveBeenCalledWith(ctx);
  });

  it("returns a cleanup disposer that invokes dispose() on teardown", async () => {
    const dispose = vi.fn(async () => {});
    register.registerAgyAcpProvider.mockResolvedValueOnce({ dispose });
    const cleanup = await setupAgyPlugin(ctx);
    expect(typeof cleanup).toBe("function");
    expect(dispose).not.toHaveBeenCalled();
    await (cleanup as () => Promise<void>)();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it("logs and swallows a registration failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    register.registerAgyAcpProvider.mockRejectedValueOnce(new Error("boom"));
    await expect(setupAgyPlugin(ctx)).resolves.toBeUndefined();
    register.registerAgyAcpProvider.mockRejectedValueOnce("plain");
    await setupAgyPlugin(ctx);
    expect(warn.mock.calls.map((c) => c[0])).toEqual([
      "[Agy Auth] google-agy-acp registration failed: boom",
      "[Agy Auth] google-agy-acp registration failed: plain",
    ]);
  });
});
