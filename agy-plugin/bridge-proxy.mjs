#!/usr/bin/env node
// Stdio -> HTTP MCP proxy launched by agy. Only node: imports are allowed here.
import readline from "node:readline";

const url = process.env.AGY_ACP_BRIDGE_URL;
const token = process.env.AGY_ACP_BRIDGE_TOKEN;
const shutdown = new AbortController();
const RETRY_DELAYS_MS = [100, 250, 500];
const TRANSIENT_CODES = new Set([
  "ECONNRESET",
  "EPIPE",
  "ECONNABORTED",
  "UND_ERR_SOCKET",
  "ConnectionClosed",
]);
const TRANSIENT_MESSAGE = /ECONNRESET|socket connection was closed unexpectedly|other side closed/i;
let sessionId;
let failing = false;
let writeChain = Promise.resolve();
let initPending = Promise.resolve();

function errorChain(error) {
  const out = [];
  let cur = error;
  for (let i = 0; i < 4 && cur && typeof cur === "object"; i++) {
    out.push(cur);
    cur = cur.cause;
  }
  return out;
}

function isTransientError(error) {
  for (const item of errorChain(error)) {
    if (typeof item.code === "string" && TRANSIENT_CODES.has(item.code)) return true;
    if (typeof item.message === "string" && TRANSIENT_MESSAGE.test(item.message)) return true;
  }
  return false;
}

function formatError(error) {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  if (cause && typeof cause === "object") {
    const code = typeof cause.code === "string" ? cause.code : "";
    const msg = typeof cause.message === "string" ? cause.message : "";
    const detail = code && msg ? `${code}: ${msg}` : code || msg;
    if (detail && !error.message.includes(detail)) return `${error.message} (${detail})`;
  }
  return error.message;
}

function sleep(ms, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function write(message) {
  const line = `${JSON.stringify(message)}\n`;
  const next = writeChain.then(
    () =>
      new Promise((resolve) => {
        process.stdout.write(line, () => resolve());
      }),
  );
  writeChain = next.catch(() => {});
  return next;
}

async function fail(message, reason) {
  if (failing) return;
  failing = true;
  const text = `OpenCode bridge unreachable: ${reason}`;
  process.stderr.write(`bridge-proxy: ${text}\n`);
  if (message && message.id !== undefined && message.id !== null) {
    await write({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: text } });
  }
  process.exit(1);
}

function parseBody(contentType, text) {
  if (!text.trim()) return [];
  const out = [];
  if (contentType.includes("text/event-stream")) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trimStart())
        .join("\n");
      if (data) out.push(JSON.parse(data));
    }
    return out;
  }
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function send(message) {
  if (failing || shutdown.signal.aborted) return;
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Connection: "close",
  };
  if (sessionId && message?.method !== "initialize") headers["Mcp-Session-Id"] = sessionId;
  const body = JSON.stringify(message);

  for (let attempt = 0; ; attempt++) {
    if (failing || shutdown.signal.aborted) return;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body,
        keepalive: false,
        signal: shutdown.signal,
      });
      const sid = res.headers.get("mcp-session-id");
      if (sid) sessionId = sid;
      const text = await res.text();
      if (shutdown.signal.aborted) return;
      for (const reply of parseBody(res.headers.get("content-type") ?? "", text)) {
        // Transport-level errors (e.g. a pre-initialize server/discover) carry id null; agy
        // drops replies it cannot correlate, so echo the request id.
        if (reply && reply.error && reply.id == null && message.id !== undefined && message.id !== null) {
          reply.id = message.id;
        }
        await write(reply);
      }
      if (!res.ok && !text.trim() && message.id !== undefined) {
        await write({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32000, message: `OpenCode bridge returned HTTP ${res.status}` },
        });
      }
      return;
    } catch (error) {
      if (failing || shutdown.signal.aborted) return;
      if (attempt < RETRY_DELAYS_MS.length && isTransientError(error)) {
        const delay = RETRY_DELAYS_MS[attempt];
        process.stderr.write(
          `bridge-proxy: transient error (${formatError(error)}), retrying (${attempt + 1}/${RETRY_DELAYS_MS.length}) in ${delay}ms\n`,
        );
        await sleep(delay, shutdown.signal);
        continue;
      }
      await fail(message, formatError(error));
      return;
    }
  }
}

function forward(line) {
  if (!line.trim()) return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    process.stderr.write("bridge-proxy: ignoring non-JSON input line\n");
    return;
  }
  if (!url || !token) {
    void fail(message, "AGY_ACP_BRIDGE_URL or AGY_ACP_BRIDGE_TOKEN is not set");
    return;
  }
  if (message && typeof message === "object" && message.method === "initialize") {
    const prev = initPending;
    const next = prev.then(() => send(message));
    initPending = next.catch(() => {});
    return next;
  }
  const wait = initPending;
  return wait.then(() => send(message));
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  void forward(line);
});
rl.on("close", () => {
  shutdown.abort();
});
