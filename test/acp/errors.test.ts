import { APICallError } from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";
import {
  AgyAcpError,
  BRIDGE_NOT_CONNECTED_TEXT,
  classifyAgyError,
  parseRetryAfter,
  TOS_DISABLED_TEXT,
  toAgyError,
  toStreamError,
} from "../../src/acp/errors";
import { JsonRpcError } from "../../src/acp/rpc";

describe("classifyAgyError", () => {
  it("maps the ToS text to the exact copy", () => {
    const e = new JsonRpcError(-32603, "Gemini access is disabled in this account for violation of Terms of Service.");
    expect(classifyAgyError(e)).toEqual({ code: "tos_disabled", message: TOS_DISABLED_TEXT });
    expect(TOS_DISABLED_TEXT).toBe(
      "Google disabled Antigravity access for this account for a Terms of Service violation. Submit an appeal to Google, or switch the google-agy-acp provider to the Gemini API key or Vertex (Agent Platform) method.",
    );
  });

  it("finds ToS text in JSON-RPC error data", () => {
    const e = new JsonRpcError(-32603, "internal", { detail: "disabled in this account for violation of Terms of Service" });
    expect(classifyAgyError(e).code).toBe("tos_disabled");
    const s = new JsonRpcError(-32603, "internal", "disabled in this account for violation of Terms of Service");
    expect(classifyAgyError(s).code).toBe("tos_disabled");
  });

  it("detects auth required by text and by -32000", () => {
    expect(classifyAgyError(new Error("Authentication required")).code).toBe("auth_required");
    const e = classifyAgyError(new JsonRpcError(-32000, "nope"));
    expect(e.code).toBe("auth_required");
    expect(e.message).toContain('"agy login"');
    expect(e.message).toContain('"agy"');
  });

  it("classifies -32602 invalid prompt rejections", () => {
    const e = classifyAgyError(
      new JsonRpcError(-32602, "Invalid prompt: prompt[1]: audio: data is not valid base64: illegal base64 data at input byte 0"),
    );
    expect(e.code).toBe("invalid_prompt");
    expect(e.message).toContain("agy rejected the prompt (Invalid prompt: prompt[1]");
    expect(e.message).toContain("Remove or shrink the attached file");
    expect(classifyAgyError(new JsonRpcError(-32602, "bad session id")).code).toBe("other");
  });

  it("classifies missing and too_old probes", () => {
    expect(classifyAgyError({ status: "missing" }).code).toBe("missing");
    const old = classifyAgyError({ status: "too_old", path: "/x", version: "1.0.0" });
    expect(old.code).toBe("too_old");
    expect(old.message).toContain("1.0.0");
    expect(old.message).toContain("1.5.10");
    expect(classifyAgyError({ status: "too_old" }).message).toContain("unknown version");
    expect(classifyAgyError(new Error("spawn /x/agy ENOENT")).code).toBe("missing");
  });

  it("classifies plugin install failures", () => {
    const e = new Error("Failed to install the agy plugin: boom. Install it manually with: agy plugin install /d");
    expect(classifyAgyError(e)).toEqual({ code: "plugin_install", message: e.message });
  });

  it("classifies bridge timeouts", () => {
    expect(classifyAgyError(new Error("bridge connect timed out"))).toEqual({
      code: "bridge_unreachable",
      message: BRIDGE_NOT_CONNECTED_TEXT,
    });
  });

  it("classifies process exits as crash", () => {
    const e = classifyAgyError(new Error("agy acp exited (code 1, signal none): segfault"));
    expect(e.code).toBe("crash");
    expect(e.message).toContain("segfault");
  });

  it("classifies RPC 429 and quota errors as rate_limited", () => {
    const rpc429 = new JsonRpcError(-32603, "RESOURCE_EXHAUSTED (code 429)");
    expect(classifyAgyError(rpc429)).toEqual({ code: "rate_limited", message: "RESOURCE_EXHAUSTED (code 429)" });
    const rpcData = new JsonRpcError(-32603, "internal", { status: "RESOURCE_EXHAUSTED" });
    expect(classifyAgyError(rpcData).code).toBe("rate_limited");
    expect(classifyAgyError(new Error("429 Too Many Requests"))).toEqual({
      code: "rate_limited",
      message: "429 Too Many Requests",
    });
    expect(classifyAgyError(new Error("quota exceeded for project"))).toEqual({
      code: "rate_limited",
      message: "quota exceeded for project",
    });
    expect(classifyAgyError(new Error("request was rate limited"))).toEqual({
      code: "rate_limited",
      message: "request was rate limited",
    });
    expect(classifyAgyError(new Error("HTTP 429: quota exhausted"))).toEqual({
      code: "rate_limited",
      message: "HTTP 429: quota exhausted",
    });
    expect(classifyAgyError(new Error('{"code": 429}'))).toEqual({
      code: "rate_limited",
      message: '{"code": 429}',
    });
    expect(classifyAgyError(new Error("code: 429"))).toEqual({
      code: "rate_limited",
      message: "code: 429",
    });
    expect(classifyAgyError(new Error("code=429")).code).toBe("rate_limited");
    expect(classifyAgyError(new JsonRpcError(-32603, "internal", { code: 429 })).code).toBe("rate_limited");
    expect(classifyAgyError(new Error("5-hour usage limit reached"))).toEqual({
      code: "rate_limited",
      message: "5-hour usage limit reached",
    });
    expect(classifyAgyError(new Error("5-hour third-party usage limit reached")).code).toBe("rate_limited");
    expect(classifyAgyError(new JsonRpcError(-32603, "Usage limit reached")).code).toBe("rate_limited");
    // agy 1.5.28 fails NON_RETRYABLE_QUOTA_EXCEEDED immediately instead of retrying it.
    expect(classifyAgyError(new JsonRpcError(-32603, "NON_RETRYABLE_QUOTA_EXCEEDED")).code).toBe("rate_limited");
    // agy 1.5.32 treats third-party/individual quota reached as hard quota exhaustion without metadata.
    expect(classifyAgyError(new Error("third-party quota reached"))).toEqual({
      code: "rate_limited",
      message: "third-party quota reached",
    });
    expect(classifyAgyError(new JsonRpcError(-32603, "Third-party quota reached")).code).toBe("rate_limited");
    expect(classifyAgyError(new Error("individual quota reached")).code).toBe("rate_limited");
  });

  it("keeps tos_disabled, auth_required, and crash ahead of rate_limited and ignores bare 429", () => {
    const tos = new JsonRpcError(
      -32603,
      "RESOURCE_EXHAUSTED (code 429): disabled in this account for violation of Terms of Service",
    );
    expect(classifyAgyError(tos)).toEqual({ code: "tos_disabled", message: TOS_DISABLED_TEXT });
    expect(classifyAgyError(new JsonRpcError(-32000, "RESOURCE_EXHAUSTED (code 429)")).code).toBe("auth_required");
    expect(classifyAgyError(new Error("agy acp exited (code 1): RESOURCE_EXHAUSTED")).code).toBe("crash");
    expect(classifyAgyError(new Error("failed on port 429"))).toEqual({
      code: "other",
      message: "failed on port 429",
    });
  });

  it("keeps the original message for anything else", () => {
    expect(classifyAgyError(new Error("weird"))).toEqual({ code: "other", message: "weird" });
    expect(classifyAgyError("plain")).toEqual({ code: "other", message: "plain" });
    expect(classifyAgyError({ a: 1 })).toEqual({ code: "other", message: '{"a":1}' });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(classifyAgyError(cyclic).code).toBe("other");
    expect(classifyAgyError(undefined)).toEqual({ code: "other", message: "undefined" });
  });

  it("passes AgyAcpError through", () => {
    const e = new AgyAcpError("bridge_unreachable", BRIDGE_NOT_CONNECTED_TEXT);
    expect(classifyAgyError(e)).toEqual({ code: "bridge_unreachable", message: BRIDGE_NOT_CONNECTED_TEXT });
    expect(toAgyError(e)).toBe(e);
    const wrapped = toAgyError(new Error("x"));
    expect(wrapped).toBeInstanceOf(AgyAcpError);
    expect(wrapped.code).toBe("other");
  });
});

describe("parseRetryAfter", () => {
  it("extracts ISO UTC timestamp into retryAfterMs and local-time string", () => {
    const nowMs = Date.parse("2026-12-21T22:00:00Z");
    const sameDay = parseRetryAfter("Usage limit reached. Resets at 2026-12-21T23:30:00Z.", nowMs);
    expect(sameDay.retryAfterMs).toBe(5_400_000);
    expect(sameDay.resetLocal).toBeTruthy();

    const nextDay = parseRetryAfter("Resets at 2026-12-23T08:15:00.500Z", nowMs);
    expect(nextDay.retryAfterMs).toBe(Date.parse("2026-12-23T08:15:00.500Z") - nowMs);
    expect(nextDay.resetLocal).toBeTruthy();

    const past = parseRetryAfter("Resets at 2026-12-21T21:00:00Z", nowMs);
    expect(past.retryAfterMs).toBe(0);
    expect(past.resetLocal).toBeTruthy();

    const invalid = parseRetryAfter("Resets at 2026-99-99T99:99:99Z", nowMs);
    expect(invalid).toEqual({});
  });

  it("extracts relative durations (e.g. 2h 15m, 45s) into retryAfterMs", () => {
    expect(parseRetryAfter("Quota resets in 2h 15m")).toEqual({ retryAfterMs: (2 * 3600 + 15 * 60) * 1000 });
    expect(parseRetryAfter("Retry after 45s")).toEqual({ retryAfterMs: 45_000 });
    expect(parseRetryAfter("Wait 1h 30m 10s before retrying")).toEqual({ retryAfterMs: (3600 + 1800 + 10) * 1000 });
    expect(parseRetryAfter("Try again in 2h15m")).toEqual({ retryAfterMs: (2 * 3600 + 15 * 60) * 1000 });
    expect(parseRetryAfter("Wait 15 minutes")).toEqual({ retryAfterMs: 15 * 60 * 1000 });
    expect(parseRetryAfter("Wait 2 hours and 5 seconds")).toEqual({ retryAfterMs: (2 * 3600 + 5) * 1000 });
    expect(parseRetryAfter("Retry-After: 120")).toEqual({ retryAfterMs: 120_000 });
  });

  it("ignores window labels and unrelated text", () => {
    expect(parseRetryAfter("5-hour usage limit reached")).toEqual({});
    expect(parseRetryAfter("100M tokens exceeded")).toEqual({});
    expect(parseRetryAfter("RESOURCE_EXHAUSTED (code 429)")).toEqual({});
  });
});

describe("toStreamError", () => {
  it("maps hard quota rate_limited to APICallError 429 with quota_exceeded body and retry-after header", () => {
    const nowMs = Date.parse("2026-12-21T22:00:00Z");
    const err = toStreamError(
      new AgyAcpError("rate_limited", "Usage limit reached. Resets at 2026-12-21T23:30:00Z."),
      nowMs,
    );
    expect(APICallError.isInstance(err)).toBe(true);
    const apiErr = err as APICallError;
    expect(apiErr.statusCode).toBe(429);
    expect(apiErr.isRetryable).toBe(false);
    expect(apiErr.url).toBe("acp://agy");
    expect(apiErr.requestBodyValues).toEqual({});
    expect(apiErr.responseHeaders).toEqual({ "retry-after": "5400" });
    expect(apiErr.cause).toBeInstanceOf(AgyAcpError);
    expect((apiErr.cause as AgyAcpError).code).toBe("rate_limited");
    const { resetLocal } = parseRetryAfter("2026-12-21T23:30:00Z", nowMs);
    expect(apiErr.message).toContain(`(resets ${resetLocal})`);
    expect(JSON.parse(apiErr.responseBody!)).toEqual({
      error: { code: "quota_exceeded", message: apiErr.message },
    });

    // Does not double-append local time when already present.
    const alreadyLocal = toStreamError(
      new AgyAcpError("rate_limited", `Usage limit reached until 2026-12-21T23:30:00Z (resets ${resetLocal})`),
      nowMs,
    ) as APICallError;
    expect(alreadyLocal.message.split(resetLocal!).length - 1).toBe(1);

    // Relative duration sets retry-after without appending local reset suffix.
    const rel = toStreamError(new Error("NON_RETRYABLE_QUOTA_EXCEEDED: retry in 2h 15m"), nowMs) as APICallError;
    expect(APICallError.isInstance(rel)).toBe(true);
    expect(rel.statusCode).toBe(429);
    expect(rel.responseHeaders).toEqual({ "retry-after": "8100" });
    expect(rel.message).toBe("NON_RETRYABLE_QUOTA_EXCEEDED: retry in 2h 15m");
    expect(JSON.parse(rel.responseBody!).error.code).toBe("quota_exceeded");

    // Other hard quota phrasings also map to quota_exceeded.
    for (const msg of ["third-party quota reached", "quota_exceeded", "quota exceeded for project"]) {
      const mapped = toStreamError(new Error(msg), nowMs) as APICallError;
      expect(APICallError.isInstance(mapped)).toBe(true);
      expect(mapped.statusCode).toBe(429);
      expect(mapped.responseHeaders).toBeUndefined();
      expect(JSON.parse(mapped.responseBody!).error.code).toBe("quota_exceeded");
    }
  });

  it("maps transient 429 to APICallError 429 with rate_limit_exceeded body", () => {
    const err = toStreamError(new JsonRpcError(-32603, "RESOURCE_EXHAUSTED (code 429): retry in 45s"));
    expect(APICallError.isInstance(err)).toBe(true);
    const apiErr = err as APICallError;
    expect(apiErr.statusCode).toBe(429);
    expect(apiErr.isRetryable).toBe(false);
    expect(apiErr.url).toBe("acp://agy");
    expect(apiErr.requestBodyValues).toEqual({});
    expect(apiErr.responseHeaders).toEqual({ "retry-after": "45" });
    expect(apiErr.cause).toBeInstanceOf(AgyAcpError);
    expect((apiErr.cause as AgyAcpError).code).toBe("rate_limited");
    expect(JSON.parse(apiErr.responseBody!)).toEqual({
      error: { code: "rate_limit_exceeded", message: apiErr.message },
    });

    const bare = toStreamError(new Error("429 Too Many Requests")) as APICallError;
    expect(bare.statusCode).toBe(429);
    expect(bare.responseHeaders).toBeUndefined();
    expect(JSON.parse(bare.responseBody!).error.code).toBe("rate_limit_exceeded");
  });

  it("maps auth_required to 401, tos_disabled to 403, invalid_prompt to 400 (and context_length_exceeded on overflow text)", () => {
    const auth = toStreamError(new JsonRpcError(-32000, "Authentication required")) as APICallError;
    expect(APICallError.isInstance(auth)).toBe(true);
    expect(auth.statusCode).toBe(401);
    expect(auth.isRetryable).toBe(false);
    expect(auth.url).toBe("acp://agy");
    expect(auth.requestBodyValues).toEqual({});
    expect(auth.cause).toBeInstanceOf(AgyAcpError);
    expect((auth.cause as AgyAcpError).code).toBe("auth_required");
    expect(JSON.parse(auth.responseBody!)).toEqual({
      error: { code: "authentication_error", message: auth.message },
    });

    const tos = toStreamError(
      new JsonRpcError(-32603, "disabled in this account for violation of Terms of Service"),
    ) as APICallError;
    expect(APICallError.isInstance(tos)).toBe(true);
    expect(tos.statusCode).toBe(403);
    expect(tos.isRetryable).toBe(false);
    expect(tos.message).toBe(TOS_DISABLED_TEXT);
    expect(tos.cause).toBeInstanceOf(AgyAcpError);
    expect((tos.cause as AgyAcpError).code).toBe("tos_disabled");
    expect(JSON.parse(tos.responseBody!)).toEqual({
      error: { code: "permission_denied", message: TOS_DISABLED_TEXT },
    });

    const invalid = toStreamError(
      new JsonRpcError(-32602, "Invalid prompt: prompt[1]: audio: illegal base64"),
    ) as APICallError;
    expect(APICallError.isInstance(invalid)).toBe(true);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.isRetryable).toBe(false);
    expect(invalid.cause).toBeInstanceOf(AgyAcpError);
    expect((invalid.cause as AgyAcpError).code).toBe("invalid_prompt");
    expect(JSON.parse(invalid.responseBody!).error.code).toBe("invalid_request_error");

    for (const overflowMsg of [
      "Invalid prompt: exceeds context window",
      "Invalid prompt: input is too long",
      "Invalid prompt: exceeds token limit",
    ]) {
      const overflow = toStreamError(new JsonRpcError(-32602, overflowMsg)) as APICallError;
      expect(APICallError.isInstance(overflow)).toBe(true);
      expect(overflow.statusCode).toBe(400);
      expect(JSON.parse(overflow.responseBody!).error.code).toBe("context_length_exceeded");
      expect((overflow.cause as AgyAcpError).code).toBe("invalid_prompt");
    }
  });

  it("returns AgyAcpError unchanged for missing, too_old, plugin_install, bridge_unreachable, crash, empty_reply, other", () => {
    const cases: Array<[unknown, string]> = [
      [{ status: "missing" }, "missing"],
      [{ status: "too_old", version: "1.0.0" }, "too_old"],
      [new Error("Failed to install the agy plugin: boom"), "plugin_install"],
      [new AgyAcpError("bridge_unreachable", BRIDGE_NOT_CONNECTED_TEXT), "bridge_unreachable"],
      [new Error("agy acp exited (code 1): segfault"), "crash"],
      [new AgyAcpError("empty_reply", "empty"), "empty_reply"],
      [new Error("unexpected local failure"), "other"],
    ];
    for (const [input, code] of cases) {
      const out = toStreamError(input);
      expect(APICallError.isInstance(out)).toBe(false);
      expect(out).toBeInstanceOf(AgyAcpError);
      expect((out as AgyAcpError).code).toBe(code);
      if (input instanceof AgyAcpError) expect(out).toBe(input);
    }
  });

  it("passes an existing APICallError through unchanged", () => {
    const existing = new APICallError({
      message: "already wrapped",
      url: "acp://agy",
      requestBodyValues: {},
      statusCode: 429,
      isRetryable: false,
    });
    expect(toStreamError(existing)).toBe(existing);
  });
});
