import { realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AcpPermissionOption, AcpPermissionRequest, AcpPermissionResponse, AcpToolCall } from "./process";
import { classifyToolCall } from "./stream-map";

const ALLOW_KINDS: readonly AcpPermissionOption["kind"][] = ["allow_once", "allow_always"];
const REJECT_KINDS: readonly AcpPermissionOption["kind"][] = ["reject_once", "reject_always"];
const PATH_KEYS = ["Path", "AbsolutePath", "path", "absolutePath", "file_path"] as const;

/** Directory where OpenCode stores full outputs of truncated tool results. */
export function openCodeToolOutputDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_DATA_HOME || path.join(env.HOME || os.homedir(), ".local/share");
  return path.join(base, "opencode", "tool-output");
}

/**
 * True when agy asks to `read_file` a regular file inside OpenCode's
 * tool-output directory (OpenCode tells the model to read truncated outputs
 * there). Symlinks are resolved, so links pointing out are rejected.
 */
function isToolOutputRead(toolCall: AcpToolCall, env: NodeJS.ProcessEnv): boolean {
  if (toolCall.name !== "read_file") return false;
  const input = toolCall.rawInput as Record<string, unknown> | undefined;
  const target = PATH_KEYS.map((k) => input?.[k]).find((v): v is string => typeof v === "string");
  if (!target || !path.isAbsolute(target)) return false;
  try {
    const dir = realpathSync(openCodeToolOutputDir(env));
    const file = realpathSync(target);
    return file.startsWith(dir + path.sep) && statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Allows `call_mcp_tool` aimed at the OpenCode bridge and `read_file` of
 * OpenCode tool-output files; rejects everything else. Replies `cancelled`
 * only when no option of the needed kind exists.
 */
export function decidePermission(
  req: AcpPermissionRequest,
  env: NodeJS.ProcessEnv = process.env,
): {
  response: AcpPermissionResponse;
  allowed: boolean;
} {
  const toolCall = req.toolCall ?? { toolCallId: "" };
  const allowed = classifyToolCall(toolCall).kind === "bridge" || isToolOutputRead(toolCall, env);
  const options = req.options ?? [];
  for (const kind of allowed ? ALLOW_KINDS : REJECT_KINDS) {
    const option = options.find((o) => o.kind === kind);
    if (option) return { response: { outcome: { outcome: "selected", optionId: option.optionId } }, allowed };
  }
  return { response: { outcome: { outcome: "cancelled" } }, allowed };
}
