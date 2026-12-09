import { describe, expect, it } from "vitest";
import { MAX_SOFT_TIMEOUT_MS } from "../../src/acp/constants";
import { resolveSoftTimeoutMs } from "../../src/acp/tool-timeout";

const ENV = "OPENCODE_AGY_TOOL_TIMEOUT_MS";

describe("resolveSoftTimeoutMs", () => {
  it("default_when_unset", () => {
    expect(resolveSoftTimeoutMs({}, {})).toEqual({ ms: 170_000, source: "default", clamped: false });
    expect(resolveSoftTimeoutMs(undefined, {})).toEqual({ ms: 170_000, source: "default", clamped: false });
  });

  it("option_wins_over_env", () => {
    expect(resolveSoftTimeoutMs({ toolTimeout: 60_000 }, { [ENV]: "90000" })).toEqual({
      ms: 60_000,
      source: "option",
      clamped: false,
    });
  });

  it("env_used_when_no_option", () => {
    expect(resolveSoftTimeoutMs({}, { [ENV]: "90000" })).toEqual({ ms: 90_000, source: "env", clamped: false });
  });

  it.each([
    [{ toolTimeout: "300000" }, {}],
    [{ toolTimeout: 0 }, {}],
    [{ toolTimeout: -5 }, {}],
    [{ toolTimeout: Number.NaN }, {}],
    [{ toolTimeout: 1.5 }, {}],
    [{ toolTimeout: Number.POSITIVE_INFINITY }, {}],
    [{}, { [ENV]: "abc" }],
    [{}, { [ENV]: "" }],
    [{}, { [ENV]: "-1" }],
  ])("invalid_values_fall_back %#", (options, env) => {
    expect(resolveSoftTimeoutMs(options, env)).toEqual({ ms: 170_000, source: "default", clamped: false });
  });

  it("invalid option falls through to a valid env value", () => {
    expect(resolveSoftTimeoutMs({ toolTimeout: "x" }, { [ENV]: "45000" })).toEqual({
      ms: 45_000,
      source: "env",
      clamped: false,
    });
  });

  it("below_min_clamped", () => {
    expect(resolveSoftTimeoutMs({ toolTimeout: 10 }, {})).toEqual({ ms: 1_000, source: "option", clamped: true });
  });

  it("above_max_clamped", () => {
    expect(resolveSoftTimeoutMs({ toolTimeout: 10_000_000 }, {})).toEqual({
      ms: MAX_SOFT_TIMEOUT_MS,
      source: "option",
      clamped: true,
    });
    expect(resolveSoftTimeoutMs({}, { [ENV]: "10000000" })).toEqual({
      ms: MAX_SOFT_TIMEOUT_MS,
      source: "env",
      clamped: true,
    });
  });
});
