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

/** Directory where OpenCode saves the full output of truncated shell commands. */
export function openCodeShellOutputDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(openCodeToolOutputDir(env)), "shell");
}

/** Platform-aware OpenCode output directories permitted for read_file. */
export function openCodeOutputDirs(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const dirs = new Set<string>([openCodeToolOutputDir(env), openCodeShellOutputDir(env)]);
  if (platform === "win32") {
    if (env.LOCALAPPDATA) {
      dirs.add(path.join(env.LOCALAPPDATA, "opencode", "tool-output"));
      dirs.add(path.join(env.LOCALAPPDATA, "opencode", "shell"));
    }
    if (env.USERPROFILE && !env.HOME) {
      dirs.add(path.join(env.USERPROFILE, ".local", "share", "opencode", "tool-output"));
      dirs.add(path.join(env.USERPROFILE, ".local", "share", "opencode", "shell"));
    }
  }
  return [...dirs];
}

/**
 * Pure containment check for already-resolved paths. On win32, separators are
 * normalized to `/` and comparison is case-insensitive.
 */
export function isPathInside(
  dir: string,
  file: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!dir || !file) return false;
  const isWin = platform === "win32";
  const normDir = isWin
    ? path.win32.normalize(dir).replaceAll("\\", "/").toLowerCase()
    : path.posix.normalize(dir);
  const normFile = isWin
    ? path.win32.normalize(file).replaceAll("\\", "/").toLowerCase()
    : path.posix.normalize(file);
  if (isWin && normDir === "/" && normFile.startsWith("//")) return false;
  const trimmedDir = normDir.replace(/\/+$/, "");
  const prefix = `${trimmedDir}/`;
  return normFile.startsWith(prefix) && normFile.length > prefix.length;
}

function isInside(dir: string, file: string, platform: NodeJS.Platform = process.platform): boolean {
  try {
    return isPathInside(realpathSync(dir), file, platform);
  } catch {
    return false;
  }
}

/**
 * True when agy asks to `read_file` a regular file inside OpenCode's
 * tool-output or shell output directory (OpenCode tells the model to read
 * truncated outputs there). Symlinks are resolved, so links pointing out are
 * rejected.
 */
function isToolOutputRead(
  toolCall: AcpToolCall,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): boolean {
  if (toolCall.name !== "read_file") return false;
  const input = toolCall.rawInput as Record<string, unknown> | undefined;
  const target = PATH_KEYS.map((k) => input?.[k]).find((v): v is string => typeof v === "string");
  if (!target) return false;
  const isAbs = path.isAbsolute(target) || (platform === "win32" && path.win32.isAbsolute(target));
  if (!isAbs) return false;
  try {
    const file = realpathSync(target);
    return openCodeOutputDirs(env, platform).some((dir) => isInside(dir, file, platform)) && statSync(file).isFile();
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
  platform: NodeJS.Platform = process.platform,
): {
  response: AcpPermissionResponse;
  allowed: boolean;
} {
  const toolCall = req.toolCall ?? { toolCallId: "" };
  const allowed = classifyToolCall(toolCall).kind === "bridge" || isToolOutputRead(toolCall, env, platform);
  const options = req.options ?? [];
  for (const kind of allowed ? ALLOW_KINDS : REJECT_KINDS) {
    const option = options.find((o) => o.kind === kind);
    if (option) return { response: { outcome: { outcome: "selected", optionId: option.optionId } }, allowed };
  }
  return { response: { outcome: { outcome: "cancelled" } }, allowed };
}
