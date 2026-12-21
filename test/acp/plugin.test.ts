import { afterEach, describe, expect, it, vi } from "vitest";

const register = vi.hoisted(() => ({ registerAgyAcpProvider: vi.fn() }));
vi.mock("../../src/acp/register", () => register);

import plugin, { agyPluginDefinition, setupAgyPlugin } from "../../index";
import { AGY_PLUGIN_ID, defaultPoolRegistry } from "../../src/acp/plugin";
import { AgyProcessPoolRegistry } from "../../src/acp/process";

const ctx = {} as never;

afterEach(() => {
  vi.restoreAllMocks();
  register.registerAgyAcpProvider.mockReset();
});

describe("plugin entry point", () => {
  it("exports one v2 plugin that only registers google-agy-acp with defaultPoolRegistry", async () => {
    expect(plugin).toBe(agyPluginDefinition);
    expect(plugin.id).toBe(AGY_PLUGIN_ID);
    expect(plugin.setup).toBe(setupAgyPlugin);
    expect(defaultPoolRegistry).toBeInstanceOf(AgyProcessPoolRegistry);
    await plugin.setup(ctx);
    expect(register.registerAgyAcpProvider).toHaveBeenCalledWith(ctx, { poolRegistry: defaultPoolRegistry });
  });

  it("hands over warm processes through defaultPoolRegistry across reload (setup -> cleanup -> setup)", async () => {
    const warm = { disposed: 0, dispose: async () => void warm.disposed++ };
    const attachments: Array<ReturnType<typeof defaultPoolRegistry.attach>> = [];
    register.registerAgyAcpProvider.mockImplementation(async (_ctx, overrides) => {
      const attachment = overrides.poolRegistry.attach();
      attachments.push(attachment);
      return { dispose: () => attachment.detach(false) };
    });

    const cleanup1 = (await setupAgyPlugin(ctx)) as () => Promise<void>;
    await attachments[0].pool.acquire("ses-reload", "fp", async () => warm as any);
    await cleanup1();
    expect(warm.disposed).toBe(0);

    const cleanup2 = (await setupAgyPlugin(ctx)) as () => Promise<void>;
    expect(attachments[1].pool).toBe(attachments[0].pool);
    expect(attachments[1].pool.get("ses-reload")).toBe(warm);
    expect(warm.disposed).toBe(0);

    await cleanup2();
    await attachments[1].detach(true);
    expect(warm.disposed).toBe(1);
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
