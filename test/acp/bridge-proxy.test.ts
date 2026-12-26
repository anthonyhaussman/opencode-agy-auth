import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawn } from "node:child_process";
import { McpBridge, PendingTools } from "../../src/acp/mcp-bridge";

const proxy = path.resolve(__dirname, "../../agy-plugin/bridge-proxy.mjs");
let cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn().catch(() => {});
  cleanup = [];
});

function env(extra: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) base[k] = v;
  delete base.AGY_ACP_BRIDGE_URL;
  delete base.AGY_ACP_BRIDGE_TOKEN;
  return { ...base, ...extra };
}

describe("bridge-proxy", () => {
  it("proxy_round_trip", async () => {
    const pending = new PendingTools({ softTimeoutMs: null });
    const bridge = await McpBridge.start({
      tools: [{ name: "read", inputSchema: { type: "object", properties: { path: { type: "string" } } } }],
      pending,
    });
    cleanup.push(() => bridge.close());
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [proxy],
      env: env({ AGY_ACP_BRIDGE_URL: bridge.url, AGY_ACP_BRIDGE_TOKEN: bridge.token }),
      stderr: "pipe",
    });
    const client = new Client({ name: "t", version: "1" });
    await client.connect(transport);
    cleanup.push(() => client.close());
    const listed = await client.listTools();
    expect(listed.tools.map((t) => t.name)).toEqual(["read"]);
    pending.expect({ callId: "t1", toolName: "read", input: { path: "a" } });
    const call = client.callTool({ name: "read", arguments: { path: "a" } });
    setTimeout(() => pending.resolve("t1", { text: "ok", isError: false }), 30);
    const r: any = await call;
    expect(r.content[0].text).toBe("ok");
  });

  it("proxy stdout contains only JSON-RPC lines", async () => {
    const pending = new PendingTools({ softTimeoutMs: null });
    const bridge = await McpBridge.start({ tools: [{ name: "ping", inputSchema: { type: "object" } }], pending });
    cleanup.push(() => bridge.close());
    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: bridge.url, AGY_ACP_BRIDGE_TOKEN: bridge.token }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    const send = (m: unknown) => child.stdin.write(JSON.stringify(m) + "\n");
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } },
    });
    await new Promise((r) => setTimeout(r, 300));
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await new Promise((r) => setTimeout(r, 300));
    const lines = out.split("\n").filter(Boolean);
    expect(lines.length).toBe(2);
    for (const l of lines) expect(JSON.parse(l).jsonrpc).toBe("2.0");
    send("not an object json");
    child.stdin.write("garbage{\n\n");
    await new Promise((r) => setTimeout(r, 100));
    expect(child.exitCode).toBeNull();
  });

  it("proxy answers a pre-initialize server/discover with the request id", async () => {
    const pending = new PendingTools({ softTimeoutMs: null });
    const bridge = await McpBridge.start({ tools: [{ name: "ping", inputSchema: { type: "object" } }], pending });
    cleanup.push(() => bridge.close());
    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: bridge.url, AGY_ACP_BRIDGE_TOKEN: bridge.token }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: {} }) + "\n");
    await new Promise((r) => setTimeout(r, 300));
    const reply = JSON.parse(out.split("\n").filter(Boolean)[0]);
    expect(reply.id).toBe(1);
    expect(reply.error).toBeDefined();
    expect(child.exitCode).toBeNull();
  });

  it("proxy_fails_without_bridge", async () => {
    const pending = new PendingTools({ softTimeoutMs: null });
    const bridge = await McpBridge.start({ tools: [], pending });
    const { url, token } = bridge;
    await bridge.close();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [proxy],
      env: env({ AGY_ACP_BRIDGE_URL: url, AGY_ACP_BRIDGE_TOKEN: token }),
      stderr: "pipe",
    });
    const client = new Client({ name: "t", version: "1" });
    await expect(client.connect(transport)).rejects.toThrow(/OpenCode bridge unreachable/);
    await client.close().catch(() => {});
  });

  it("proxy fails with missing env", async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [proxy], env: env({}), stderr: "pipe" });
    const client = new Client({ name: "t", version: "1" });
    await expect(client.connect(transport)).rejects.toThrow(/OpenCode bridge unreachable/);
    await client.close().catch(() => {});
  });

  it("proxy exits 1 on connection failure", async () => {
    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: "http://127.0.0.1:1/mcp", AGY_ACP_BRIDGE_TOKEN: "t" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }) + "\n");
    const code: number = await new Promise((r) => child.on("exit", (c) => r(c ?? -1)));
    expect(code).toBe(1);
    const reply = JSON.parse(out.trim());
    expect(reply).toMatchObject({ jsonrpc: "2.0", id: 7, error: { code: -32000 } });
    expect(reply.error.message).toContain("OpenCode bridge unreachable");
    expect(err).toContain("OpenCode bridge unreachable");
  });

  it("proxy exits 1 on connection failure for a notification without writing a reply", async () => {
    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: "http://127.0.0.1:1/mcp", AGY_ACP_BRIDGE_TOKEN: "t" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const code: number = await new Promise((r) => child.on("exit", (c) => r(c ?? -1)));
    expect(code).toBe(1);
    expect(out).toBe("");
  });

  it("proxy_has_no_package_imports", () => {
    const src = readFileSync(proxy, "utf8");
    const specs = [...src.matchAll(/(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]!);
    expect(specs.length).toBeGreaterThan(0);
    for (const s of specs) expect(s.startsWith("node:")).toBe(true);
    expect(src).not.toMatch(/require\(/);
  });

  it("serializes initialize handshake for pipelined burst without sleep", async () => {
    const pending = new PendingTools({ softTimeoutMs: null });
    const bridge = await McpBridge.start({
      tools: [{ name: "ping", inputSchema: { type: "object" } }],
      pending,
    });
    cleanup.push(() => bridge.close());
    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: bridge.url, AGY_ACP_BRIDGE_TOKEN: bridge.token }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());

    const replies: Array<{ id?: number; result?: any; error?: any }> = [];
    let buf = "";
    const twoReplies = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for 2 replies, got ${replies.length}`)), 2000);
      child.stdout.on("data", (chunk) => {
        buf += String(chunk);
        let nl = buf.indexOf("\n");
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) replies.push(JSON.parse(line));
          if (replies.length >= 2) {
            clearTimeout(timer);
            resolve();
            return;
          }
          nl = buf.indexOf("\n");
        }
      });
    });

    const burst =
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ]
        .map((m) => JSON.stringify(m))
        .join("\n") + "\n";
    child.stdin.write(burst);

    await twoReplies;
    expect(replies.map((r) => r.id)).toEqual([1, 2]);
    const initReply = replies[0];
    const listReply = replies[1];
    expect(initReply?.error).toBeUndefined();
    expect(initReply?.result).toBeDefined();
    expect(listReply?.error).toBeUndefined();
    expect(listReply?.result?.tools?.map((t: { name: string }) => t.name)).toEqual(["ping"]);
  });

  it("executes concurrent tools/call requests in parallel without deadlocking", async () => {
    const claimed: string[] = [];
    let resolveBoth!: () => void;
    const bothClaimed = new Promise<void>((r) => (resolveBoth = r));
    const pending = new PendingTools({
      softTimeoutMs: null,
      onClaim: (id) => {
        claimed.push(id);
        if (claimed.length === 2) resolveBoth();
      },
    });
    const bridge = await McpBridge.start({
      tools: [{ name: "read", inputSchema: { type: "object", properties: { path: { type: "string" } } } }],
      pending,
    });
    cleanup.push(async () => {
      pending.rejectAll("cleanup");
      await bridge.close();
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [proxy],
      env: env({ AGY_ACP_BRIDGE_URL: bridge.url, AGY_ACP_BRIDGE_TOKEN: bridge.token }),
      stderr: "pipe",
    });
    const client = new Client({ name: "t", version: "1" });
    await client.connect(transport);
    cleanup.push(() => client.close());

    pending.expect({ callId: "c1", toolName: "read", input: { path: "a" } });
    pending.expect({ callId: "c2", toolName: "read", input: { path: "b" } });

    const p1 = client.callTool({ name: "read", arguments: { path: "a" } });
    const p2 = client.callTool({ name: "read", arguments: { path: "b" } });

    let parallelTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        bothClaimed,
        new Promise<never>((_, rej) => {
          parallelTimer = setTimeout(() => rej(new Error("concurrent tools/call serialized or deadlocked")), 2000);
        }),
      ]);
    } finally {
      clearTimeout(parallelTimer);
    }

    const firstPayload = `first:${"a".repeat(65536)}`;
    const secondPayload = `second:${"b".repeat(65536)}`;
    pending.resolve("c2", { text: secondPayload, isError: false });
    pending.resolve("c1", { text: firstPayload, isError: false });

    const [r1, r2]: any = await Promise.all([p1, p2]);
    expect(claimed.sort()).toEqual(["c1", "c2"]);
    expect(r1.content[0].text).toBe(firstPayload);
    expect(r2.content[0].text).toBe(secondPayload);
  });

  it("aborts in-flight tools/call and exits 0 within 1s on stdin EOF", async () => {
    let markClaimed!: () => void;
    const claimed = new Promise<void>((r) => (markClaimed = r));
    const pending = new PendingTools({
      softTimeoutMs: null,
      onClaim: () => markClaimed(),
    });
    const bridge = await McpBridge.start({
      tools: [{ name: "slow", inputSchema: { type: "object" } }],
      pending,
    });
    cleanup.push(async () => {
      pending.rejectAll("cleanup");
      await bridge.close();
    });

    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: bridge.url, AGY_ACP_BRIDGE_TOKEN: bridge.token }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());

    let err = "";
    child.stderr.on("data", (d) => (err += String(d)));

    const initDone = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for initialize")), 2000);
      let buf = "";
      const onData = (chunk: Buffer) => {
        buf += String(chunk);
        if (buf.includes("\n")) {
          clearTimeout(timer);
          child.stdout.off("data", onData);
          resolve();
        }
      };
      child.stdout.on("data", onData);
    });

    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "x", version: "1" } },
      }) + "\n",
    );
    await initDone;

    pending.expect({ callId: "s1", toolName: "slow", input: {} });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "slow", arguments: {} } }) + "\n",
    );
    await claimed;

    const started = Date.now();
    child.stdin.end();
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    let code: number | null;
    try {
      code = await Promise.race([
        new Promise<number | null>((resolve) => child.once("exit", (c) => resolve(c))),
        new Promise<never>((_, reject) => {
          exitTimer = setTimeout(() => reject(new Error("proxy did not exit within 1s")), 1000);
        }),
      ]);
    } finally {
      clearTimeout(exitTimer);
    }
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(err).toBe("");
  });

  it("omits stale Mcp-Session-Id header when sending a second initialize request", async () => {
    const seen: Array<{ method?: string; sessionId?: string | string[] }> = [];
    let initCount = 0;
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seen.push({ method: body.method, sessionId: req.headers["mcp-session-id"] });
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (body.method === "initialize") {
        initCount++;
        headers["Mcp-Session-Id"] = `sid-${initCount}`;
      }
      res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    cleanup.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    );
    const port = (server.address() as AddressInfo).port;

    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: `http://127.0.0.1:${port}/mcp`, AGY_ACP_BRIDGE_TOKEN: "tok" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());

    const replies: Array<{ id?: number }> = [];
    let buf = "";
    const waitReplies = (count: number) =>
      new Promise<void>((resolve, reject) => {
        if (replies.length >= count) {
          resolve();
          return;
        }
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${count} replies, got ${replies.length}`)), 2000);
        const onData = (chunk: Buffer) => {
          buf += String(chunk);
          let nl = buf.indexOf("\n");
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) replies.push(JSON.parse(line));
            nl = buf.indexOf("\n");
          }
          if (replies.length >= count) {
            clearTimeout(timer);
            child.stdout.off("data", onData);
            resolve();
          }
        };
        child.stdout.on("data", onData);
      });

    const send = (msg: unknown) => child.stdin.write(`${JSON.stringify(msg)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await waitReplies(1);
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    await waitReplies(2);
    send({ jsonrpc: "2.0", id: 3, method: "initialize", params: {} });
    await waitReplies(3);
    send({ jsonrpc: "2.0", id: 4, method: "tools/list" });
    await waitReplies(4);

    expect(seen).toEqual([
      { method: "initialize", sessionId: undefined },
      { method: "tools/list", sessionId: "sid-1" },
      { method: "initialize", sessionId: undefined },
      { method: "tools/list", sessionId: "sid-2" },
    ]);
  });

  it("sends Connection: close on every HTTP request", async () => {
    const connections: Array<string | undefined> = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      connections.push(req.headers.connection);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (body.method === "initialize") headers["Mcp-Session-Id"] = "sid-1";
      res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    cleanup.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    );
    const port = (server.address() as AddressInfo).port;
    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: `http://127.0.0.1:${port}/mcp`, AGY_ACP_BRIDGE_TOKEN: "tok" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());

    const replies: Array<{ id?: number }> = [];
    let buf = "";
    const waitReplies = (count: number) =>
      new Promise<void>((resolve, reject) => {
        if (replies.length >= count) {
          resolve();
          return;
        }
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${count} replies, got ${replies.length}`)), 2000);
        const onData = (chunk: Buffer) => {
          buf += String(chunk);
          let nl = buf.indexOf("\n");
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) replies.push(JSON.parse(line));
            nl = buf.indexOf("\n");
          }
          if (replies.length >= count) {
            clearTimeout(timer);
            child.stdout.off("data", onData);
            resolve();
          }
        };
        child.stdout.on("data", onData);
      });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    await waitReplies(1);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await waitReplies(2);

    expect(connections).toEqual(["close", "close"]);
  });

  it("retries transient socket resets without exiting and preserves Mcp-Session-Id", async () => {
    let connIndex = 0;
    const seenMethods: string[] = [];
    let recoveredSessionId: string | undefined;
    const server = createNetServer((socket) => {
      const idx = ++connIndex;
      let raw = "";
      socket.on("data", (chunk) => {
        raw += chunk.toString("utf8");
        const sep = raw.indexOf("\r\n\r\n");
        if (sep === -1) return;
        const head = raw.slice(0, sep);
        const clMatch = /content-length:\s*(\d+)/i.exec(head);
        const expectedLen = clMatch ? Number(clMatch[1]) : 0;
        const bodyStr = raw.slice(sep + 4);
        if (Buffer.byteLength(bodyStr, "utf8") < expectedLen) return;
        const msg = JSON.parse(bodyStr);
        seenMethods.push(msg.method);
        if (idx === 1) {
          const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} });
          socket.end(
            `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: sid-keep\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`,
          );
          return;
        }
        if (idx === 2 || idx === 3) {
          socket.destroy();
          return;
        }
        const sidMatch = /mcp-session-id:\s*([^\r\n]+)/i.exec(head);
        recoveredSessionId = sidMatch?.[1]?.trim();
        const payload = JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } });
        socket.end(
          `HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`,
        );
      });
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as AddressInfo).port;

    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: `http://127.0.0.1:${port}/mcp`, AGY_ACP_BRIDGE_TOKEN: "tok" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());

    const replies: Array<{ id?: number; result?: any; error?: any }> = [];
    let buf = "";
    const waitReplies = (count: number) =>
      new Promise<void>((resolve, reject) => {
        if (replies.length >= count) {
          resolve();
          return;
        }
        const timer = setTimeout(() => reject(new Error(`timed out waiting for ${count} replies, got ${replies.length}`)), 3000);
        const onData = (chunk: Buffer) => {
          buf += String(chunk);
          let nl = buf.indexOf("\n");
          while (nl !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (line) replies.push(JSON.parse(line));
            nl = buf.indexOf("\n");
          }
          if (replies.length >= count) {
            clearTimeout(timer);
            child.stdout.off("data", onData);
            resolve();
          }
        };
        child.stdout.on("data", onData);
      });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    await waitReplies(1);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await waitReplies(2);

    expect(child.exitCode).toBeNull();
    expect(replies[1]).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
    expect(recoveredSessionId).toBe("sid-keep");
    expect(seenMethods).toEqual(["initialize", "tools/list", "tools/list", "tools/list"]);
  });

  it("fails and exits 1 after exhausting retries on persistent socket resets", async () => {
    let attempts = 0;
    const server = createNetServer((socket) => {
      attempts++;
      socket.once("data", () => socket.destroy());
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as AddressInfo).port;

    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: `http://127.0.0.1:${port}/mcp`, AGY_ACP_BRIDGE_TOKEN: "tok" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/list" })}\n`);

    const code: number = await new Promise((r) => child.on("exit", (c) => r(c ?? -1)));
    expect(code).toBe(1);
    expect(attempts).toBe(4);
    const reply = JSON.parse(out.trim());
    expect(reply).toMatchObject({ jsonrpc: "2.0", id: 9, error: { code: -32000 } });
    expect(reply.error.message).toContain("OpenCode bridge unreachable");
    expect(err).toContain("OpenCode bridge unreachable");
  });

  it("aborts retry backoff and exits 0 quickly on stdin EOF", async () => {
    const server = createNetServer((socket) => {
      socket.once("data", () => {
        socket.destroy();
      });
      socket.on("error", () => {});
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const port = (server.address() as AddressInfo).port;

    const child = spawn(process.execPath, [proxy], {
      env: env({ AGY_ACP_BRIDGE_URL: `http://127.0.0.1:${port}/mcp`, AGY_ACP_BRIDGE_TOKEN: "tok" }),
      stdio: ["pipe", "pipe", "pipe"],
    });
    cleanup.push(async () => void child.kill());
    let out = "";
    let err = "";
    let markRetrying!: () => void;
    const retrying = new Promise<void>((r) => (markRetrying = r));
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => {
      err += String(d);
      if (err.includes("retrying (1/3)")) markRetrying();
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list" })}\n`);

    await retrying;
    const started = Date.now();
    child.stdin.end();
    const code: number | null = await new Promise((resolve) => child.once("exit", (c) => resolve(c)));
    expect(code).toBe(0);
    expect(Date.now() - started).toBeLessThan(500);
    expect(out).toBe("");
  });
});
