import { APICallError } from "@ai-sdk/provider";
import { MIN_AGY_VERSION } from "./constants";
import { JsonRpcError } from "./rpc";

export type AgyErrorCode =
  | "tos_disabled"
  | "auth_required"
  | "missing"
  | "too_old"
  | "plugin_install"
  | "bridge_unreachable"
  | "crash"
  | "rate_limited"
  | "empty_reply"
  | "invalid_prompt"
  | "other";

export const BRIDGE_NOT_CONNECTED_TEXT =
  'agy did not connect to the OpenCode tool bridge. Check that "agy plugin list" shows opencode-bridge, then retry.';

export const TOS_DISABLED_TEXT =
  "Google disabled Antigravity access for this account for a Terms of Service violation. Submit an appeal to Google, or switch the google-agy-acp provider to the Gemini API key or Vertex (Agent Platform) method.";

const TOS_MARKER = "disabled in this account for violation of Terms of Service";
const ACP_AUTH_REQUIRED_CODE = -32000;
const JSONRPC_INVALID_PARAMS_CODE = -32602;

/** Error with a known classification, raised by the provider itself. */
export class AgyAcpError extends Error {
  constructor(
    readonly code: AgyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AgyAcpError";
  }
}

function errorText(e: unknown): string {
  if (e instanceof JsonRpcError && e.data !== undefined) {
    const data = typeof e.data === "string" ? e.data : JSON.stringify(e.data);
    return `${e.message} ${data}`;
  }
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  try {
    return JSON.stringify(e) ?? String(e);
  } catch {
    return String(e);
  }
}

function probeStatus(e: unknown): { status: string; version?: string } | undefined {
  if (e && typeof e === "object" && !(e instanceof Error) && typeof (e as any).status === "string") {
    return e as { status: string; version?: string };
  }
  return undefined;
}

const MISSING_TEXT = `agy CLI not found. Install the Antigravity CLI (agy ${MIN_AGY_VERSION} or newer) or set OPENCODE_AGY_PATH to its path.`;

export function classifyAgyError(e: unknown): { code: AgyErrorCode; message: string } {
  if (e instanceof AgyAcpError) return { code: e.code, message: e.message };

  const probe = probeStatus(e);
  if (probe?.status === "missing") return { code: "missing", message: MISSING_TEXT };
  if (probe?.status === "too_old") {
    return {
      code: "too_old",
      message: `agy ${probe.version ?? "(unknown version)"} is too old; google-agy-acp needs agy ${MIN_AGY_VERSION} or newer. Update the Antigravity CLI.`,
    };
  }

  const text = errorText(e);
  if (text.includes(TOS_MARKER)) return { code: "tos_disabled", message: TOS_DISABLED_TEXT };
  if (
    (e instanceof JsonRpcError && e.code === ACP_AUTH_REQUIRED_CODE) ||
    /authentication required|unauthenticated|not authenticated|not logged in|login required/i.test(text)
  ) {
    return {
      code: "auth_required",
      message: `agy authentication required (${text}). Sign in by running "agy login" (or "agy"), or switch the google-agy-acp provider to the Gemini API key or Vertex (Agent Platform) method.`,
    };
  }
  if (e instanceof JsonRpcError && e.code === JSONRPC_INVALID_PARAMS_CODE && /invalid prompt/i.test(text)) {
    return {
      code: "invalid_prompt",
      message: `agy rejected the prompt (${text}). Remove or shrink the attached file, then retry.`,
    };
  }
  if (/\bENOENT\b/.test(text)) return { code: "missing", message: MISSING_TEXT };
  if (/agy plugin install|install the agy plugin/i.test(text)) return { code: "plugin_install", message: text };
  if (/did not connect to the OpenCode tool bridge|bridge.*(timed? ?out|unreachable|not connect)/i.test(text)) {
    return { code: "bridge_unreachable", message: BRIDGE_NOT_CONNECTED_TEXT };
  }
  if (/agy acp exited/i.test(text)) return { code: "crash", message: `agy crashed: ${text}` };
  if (
    /RESOURCE_EXHAUSTED|\bcode"?\s*[:=]?\s*429\b|\b429\b.*(?:too many requests|rate.?limit|quota)|rate.?limit(?:ed)?|quota[ _]exceeded|usage limit reached|(?:(?:third-party|individual) )?quota reached/i.test(
      text,
    )
  ) {
    return { code: "rate_limited", message: text };
  }
  return { code: "other", message: text };
}

/** Converts any failure into the Error value carried by an AI SDK `error` stream part. */
export function toAgyError(e: unknown): AgyAcpError {
  const { code, message } = classifyAgyError(e);
  return e instanceof AgyAcpError ? e : new AgyAcpError(code, message);
}

const ACP_ERROR_URL = "acp://agy";
const HARD_QUOTA_RE = /usage limit reached|quota reached|quota[_ ]exceeded|NON_RETRYABLE_QUOTA_EXCEEDED/i;
const CONTEXT_OVERFLOW_RE = /context|too long|token limit/i;
const ISO_UTC_RE = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))\b/;
const DURATION_UNIT = "(?:[Hh]ours?|[Hh]rs?|h|[Mm]inutes?|[Mm]ins?|m|[Ss]econds?|[Ss]ecs?|s)";
const COMPOUND_DURATION_RE = new RegExp(
  `(?<![\\w.-])\\d+\\s*${DURATION_UNIT}(?![A-Za-z])(?:(?:\\s*,\\s*|\\s+and\\s+|\\s*)\\d+\\s*${DURATION_UNIT}(?![A-Za-z]))*`,
);
const DURATION_PART_RE = new RegExp(`(\\d+)\\s*(${DURATION_UNIT})(?![A-Za-z])`, "g");
const RETRY_AFTER_SECONDS_RE = /\bretry[- ]after\s*[:=]?\s*(\d+)\b/i;

function formatResetLocal(targetMs: number, nowMs: number): string {
  const target = new Date(targetMs);
  const now = new Date(nowMs);
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  return sameDay
    ? target.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", timeZoneName: "short" })
    : target.toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZoneName: "short",
      });
}

function unitMs(unit: string): number {
  const u = unit.toLowerCase();
  if (u.startsWith("h")) return 3_600_000;
  if (u.startsWith("m")) return 60_000;
  return 1_000;
}

/** Extracts retry delay and optional local reset time from quota or rate-limit text. */
export function parseRetryAfter(text: string, nowMs = Date.now()): { retryAfterMs?: number; resetLocal?: string } {
  const iso = ISO_UTC_RE.exec(text);
  if (iso) {
    const targetMs = Date.parse(iso[1]!);
    if (!Number.isNaN(targetMs)) {
      return {
        retryAfterMs: Math.max(0, targetMs - nowMs),
        resetLocal: formatResetLocal(targetMs, nowMs),
      };
    }
  }
  const duration = COMPOUND_DURATION_RE.exec(text);
  if (duration) {
    let totalMs = 0;
    for (const part of duration[0].matchAll(DURATION_PART_RE)) {
      totalMs += Number(part[1]) * unitMs(part[2]!);
    }
    return { retryAfterMs: totalMs };
  }
  const bare = RETRY_AFTER_SECONDS_RE.exec(text);
  if (bare) return { retryAfterMs: Number(bare[1]) * 1000 };
  return {};
}

function apiCallSpec(
  agyError: AgyAcpError,
  nowMs: number,
): { statusCode: number; bodyCode: string; message: string; responseHeaders?: Record<string, string> } | undefined {
  switch (agyError.code) {
    case "rate_limited": {
      const bodyCode = HARD_QUOTA_RE.test(agyError.message) ? "quota_exceeded" : "rate_limit_exceeded";
      const { retryAfterMs, resetLocal } = parseRetryAfter(agyError.message, nowMs);
      const message =
        resetLocal && !agyError.message.includes(resetLocal)
          ? `${agyError.message} (resets ${resetLocal})`
          : agyError.message;
      const responseHeaders =
        retryAfterMs !== undefined
          ? { "retry-after": String(Math.max(0, Math.ceil(retryAfterMs / 1000))) }
          : undefined;
      return { statusCode: 429, bodyCode, message, responseHeaders };
    }
    case "auth_required":
      return { statusCode: 401, bodyCode: "authentication_error", message: agyError.message };
    case "tos_disabled":
      return { statusCode: 403, bodyCode: "permission_denied", message: agyError.message };
    case "invalid_prompt": {
      const bodyCode = CONTEXT_OVERFLOW_RE.test(agyError.message) ? "context_length_exceeded" : "invalid_request_error";
      return { statusCode: 400, bodyCode, message: agyError.message };
    }
    default:
      return undefined;
  }
}

/**
 * Converts a failure into the Error emitted on an AI SDK `error` stream part.
 * Wraps remote API failures in `APICallError` so OpenCode's provider-error
 * classifier produces typed quota, rate-limit, auth, and prompt errors; keeps
 * local failures as `AgyAcpError`.
 */
export function toStreamError(error: unknown, nowMs = Date.now()): Error {
  if (APICallError.isInstance(error)) return error;
  const agyError = toAgyError(error);
  const spec = apiCallSpec(agyError, nowMs);
  if (!spec) return agyError;
  return new APICallError({
    message: spec.message,
    url: ACP_ERROR_URL,
    requestBodyValues: {},
    statusCode: spec.statusCode,
    ...(spec.responseHeaders ? { responseHeaders: spec.responseHeaders } : {}),
    responseBody: JSON.stringify({ error: { code: spec.bodyCode, message: spec.message } }),
    isRetryable: false,
    cause: agyError,
  });
}
