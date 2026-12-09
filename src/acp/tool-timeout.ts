import { AGY_TOOL_TIMEOUT_ENV, MAX_SOFT_TIMEOUT_MS, MCP_SOFT_TIMEOUT_MS, MIN_TOOL_TIMEOUT_MS } from "./constants";

export interface SoftTimeout {
  ms: number;
  source: "option" | "env" | "default";
  clamped: boolean;
}

function validMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function clamp(ms: number, source: SoftTimeout["source"]): SoftTimeout {
  const bounded = Math.min(MAX_SOFT_TIMEOUT_MS, Math.max(MIN_TOOL_TIMEOUT_MS, ms));
  return { ms: bounded, source, clamped: bounded !== ms };
}

/**
 * Bridge soft timeout: provider option `toolTimeout` (ms), then `OPENCODE_AGY_TOOL_TIMEOUT_MS`,
 * then the 170 s default. Invalid values are ignored; valid ones are clamped to [1 s, 170 s].
 */
export function resolveSoftTimeoutMs(
  options: Record<string, unknown> | undefined,
  env: NodeJS.ProcessEnv,
): SoftTimeout {
  const option = validMs(options?.toolTimeout);
  if (option !== undefined) return clamp(option, "option");
  const raw = env[AGY_TOOL_TIMEOUT_ENV];
  const fromEnv = raw === undefined || raw.trim() === "" ? undefined : validMs(Number(raw));
  if (fromEnv !== undefined) return clamp(fromEnv, "env");
  return { ms: MCP_SOFT_TIMEOUT_MS, source: "default", clamped: false };
}
