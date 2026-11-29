import { afterEach, describe, expect, it, vi } from "vitest";

const register = vi.hoisted(() => ({ registerAgyAcpProvider: vi.fn() }));
vi.mock("../../src/acp/register", () => register);

import plugin, { agyPluginDefinition, setupAgyPlugin } from "../../index";
import { AGY_PLUGIN_ID } from "../../src/acp/plugin";
import {
  AGY_ACP_TOS_WARNING,
  AGY_TOS_WARNING_TITLE,
  emitAgyAcpTosWarning,
  resetAgyTosWarningForTesting,
} from "../../src/acp/tos-warning";

const ctx = {} as never;

afterEach(() => {
  vi.restoreAllMocks();
  register.registerAgyAcpProvider.mockReset();
  resetAgyTosWarningForTesting();
});

describe("plugin entry point", () => {
  it("exports one v2 plugin that only registers google-agy-acp", async () => {
    expect(plugin).toBe(agyPluginDefinition);
    expect(plugin.id).toBe(AGY_PLUGIN_ID);
    expect(plugin.setup).toBe(setupAgyPlugin);
    await plugin.setup(ctx);
    expect(register.registerAgyAcpProvider).toHaveBeenCalledWith(ctx);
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

describe("emitAgyAcpTosWarning", () => {
  it("warns once per process and shows an error toast", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const showToast = vi.fn().mockResolvedValue(undefined);
    emitAgyAcpTosWarning({ tui: { showToast } });
    emitAgyAcpTosWarning({ tui: { showToast } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0][0].body).toMatchObject({
      title: AGY_TOS_WARNING_TITLE,
      message: AGY_ACP_TOS_WARNING,
      variant: "error",
    });
  });

  it("only logs without a toast channel", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    emitAgyAcpTosWarning();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("survives a toast that throws or rejects", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(() =>
      emitAgyAcpTosWarning({
        tui: {
          showToast: () => {
            throw new Error("no tui");
          },
        },
      }),
    ).not.toThrow();
    resetAgyTosWarningForTesting();
    emitAgyAcpTosWarning({ tui: { showToast: () => Promise.reject(new Error("later")) } });
    await new Promise((r) => setTimeout(r, 0));
  });
});
