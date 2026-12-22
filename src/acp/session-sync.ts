import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { LanguageModelV3Message, LanguageModelV3Prompt } from "@ai-sdk/provider";
import { AGY_ACP_PROVIDER_ID, MAX_PROMPT_BYTES, agyAcpDataDir } from "./constants";
import type { BridgeToolDef, ToolImage, ToolOutcome } from "./mcp-bridge";
import { toolSignature } from "./tool-signature";
import type { AcpContentBlock } from "./process";

export interface SessionRecord {
  agySessionId: string;
  fingerprint: string;
  /** Non-secret `method:identity` tag so side-call forks never cross credentials. */
  authKey?: string;
  messageHashes: string[];
  interrupted: boolean;
  /**
   * When `interrupted` is true, the non-system message hashes already submitted to agy
   * before interruption. Resuming requires these hashes to match a prefix of the new prompt
   * so edited/rewound interrupted turns fall back to `session/new` instead of keeping discarded history.
   */
  submittedHashes?: string[];
  pendingTurn?: boolean;
  /**
   * When `pendingTurn` is true, the number of leading entries in `messageHashes` already
   * delivered to agy (equals `messageHashes.length` when no trailing user steering was
   * deferred in memory). Legacy records without this field are not resumed across restarts.
   */
  deliveredCount?: number;
  updatedAt: number;
}

export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface SessionStoreLike {
  get(id: string): Promise<SessionRecord | undefined>;
  set(id: string, r: SessionRecord): Promise<void>;
  delete(id: string): Promise<void>;
}

export class SessionStore implements SessionStoreLike {
  readonly filePath: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(filePath: string = path.join(agyAcpDataDir(), "sessions.json")) {
    this.filePath = filePath;
  }

  private async load(): Promise<Record<string, SessionRecord>> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, SessionRecord>;
      }
    } catch {
      // missing or corrupt: treated as empty
    }
    return {};
  }

  private async save(data: Record<string, SessionRecord>): Promise<void> {
    const cutoff = Date.now() - SESSION_MAX_AGE_MS;
    const kept: Record<string, SessionRecord> = {};
    for (const [id, r] of Object.entries(data)) {
      if (typeof r?.updatedAt === "number" && r.updatedAt >= cutoff) kept[id] = r;
    }
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.sessions-${process.pid}-${randomBytes(6).toString("hex")}.tmp`);
    try {
      await fs.writeFile(tmp, JSON.stringify(kept), { mode: 0o600 });
      await fs.rename(tmp, this.filePath);
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
    await fs.chmod(this.filePath, 0o600);
  }

  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  async get(id: string): Promise<SessionRecord | undefined> {
    await this.chain;
    const data = await this.load();
    return Object.hasOwn(data, id) ? data[id] : undefined;
  }

  set(id: string, r: SessionRecord): Promise<void> {
    return this.serialize(async () => {
      const data = await this.load();
      data[id] = r;
      await this.save(data);
    });
  }

  delete(id: string): Promise<void> {
    return this.serialize(async () => {
      const data = await this.load();
      delete data[id];
      await this.save(data);
    });
  }
}

function toCanonical(v: unknown): unknown {
  if (v instanceof Uint8Array) return Buffer.from(v).toString("base64");
  if (v instanceof URL) return v.toString();
  if (Array.isArray(v)) return v.map(toCanonical);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(v).sort()) {
      if (key === "providerOptions") continue;
      const val = (v as Record<string, unknown>)[key];
      if (val === undefined) continue;
      out[key] = toCanonical(val);
    }
    return out;
  }
  return v;
}

function canonicalJson(v: unknown): string {
  return JSON.stringify(toCanonical(v));
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function visibleContent(content: LanguageModelV3Message["content"]): unknown {
  if (!Array.isArray(content)) return content;
  const out: unknown[] = [];
  let pendingText = "";
  const flushText = (): void => {
    if (pendingText.length > 0) {
      out.push({ type: "text", text: pendingText });
      pendingText = "";
    }
  };
  for (const part of content) {
    if (part.type === "reasoning") continue;
    if (part.type === "text") {
      pendingText += part.text;
      continue;
    }
    flushText();
    out.push(toCanonical(part));
  }
  flushText();
  return out;
}

export function hashMessage(m: LanguageModelV3Message): string {
  return sha256(canonicalJson({ role: m.role, content: visibleContent(m.content) }));
}

function sortTools(tools: BridgeToolDef[]): BridgeToolDef[] {
  return [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function fingerprintOf(
  system: string,
  tools: BridgeToolDef[],
  auth: { method: string; identity: string },
  cwd?: string,
): string {
  return sha256(
    canonicalJson({
      system,
      tools: sortTools(tools),
      authMethod: auth.method,
      authIdentity: auth.identity,
      cwd,
    }),
  );
}

export function renderToolIndex(tools: BridgeToolDef[]): string {
  if (tools.length === 0) return "";
  const lines = sortTools(tools).map((t) => {
    const first = (t.description ?? "").split("\n")[0]?.trim() ?? "";
    const sig = toolSignature(t);
    return first ? `- ${sig}: ${first}` : `- ${sig}`;
  });
  return [
    "OpenCode tools are available through the call_mcp_tool built-in with ServerName opencode-bridge_bridge. " +
      "Pass the tool arguments in Arguments, following each signature below (? marks optional; [T] is an array of T). " +
      "Read files with the OpenCode read tool through call_mcp_tool; agy built-in read_file is disabled. " +
      "Available tools:",
    ...lines,
  ].join("\n");
}

type Part = { type: string; [k: string]: any };

function fileNote(p: Part): string {
  return `[file omitted: ${p.filename ?? p.mediaType ?? "attachment"}]`;
}

function base64Of(data: unknown): string {
  return data instanceof Uint8Array ? Buffer.from(data).toString("base64") : String(data);
}

/** Embedded resources need a URI; agy only uses it as a label when the blob is inline. */
function attachmentUri(p: Part): string {
  const name = typeof p.filename === "string" && p.filename.trim() !== "" ? p.filename.trim() : "attachment";
  return `file:///attachments/${encodeURIComponent(name)}`;
}

/** agy 1.5.27+ reads audio inline and video or PDF as embedded resources. */
function fileBlock(p: Part): AcpContentBlock {
  const mediaType: string = typeof p.mediaType === "string" ? p.mediaType : "";
  const kind = mediaType.startsWith("image/")
    ? "image"
    : mediaType.startsWith("audio/")
      ? "audio"
      : mediaType.startsWith("video/") || mediaType === "application/pdf"
        ? "resource"
        : undefined;
  if (!kind) return { type: "text", text: fileNote(p) };
  if (p.data instanceof URL) return { type: "text", text: `[${kind === "resource" ? "file" : kind} url: ${p.data.toString()}]` };
  const data = base64Of(p.data);
  if (kind === "resource") return { type: "resource", resource: { uri: attachmentUri(p), mimeType: mediaType, blob: data } };
  return { type: kind, data, mimeType: mediaType };
}

const TOOL_MEDIA_PREFIX = "Attached media from tool result:";

export function isToolMedia(m: LanguageModelV3Message): boolean {
  if (m.role !== "user") return false;
  const parts = m.content as Part[];
  if (parts.length <= 1) return false;
  const first = parts[0]!;
  if (first.type !== "text" || first.text !== TOOL_MEDIA_PREFIX) return false;
  return parts.slice(1).every((p) => p.type === "file");
}

function userBlocks(m: LanguageModelV3Message): AcpContentBlock[] {
  if (m.role !== "user") return [];
  const out: AcpContentBlock[] = [];
  for (const p of m.content as Part[]) {
    if (p.type === "text") out.push({ type: "text", text: p.text });
    else if (p.type === "file") {
      const block = fileBlock(p);
      const name = typeof p.filename === "string" ? p.filename.trim() : "";
      if (name !== "" && (block.type === "image" || block.type === "audio")) {
        out.push({ type: "text", text: `Attached ${block.type}: ${name}` });
      }
      out.push(block);
    }
  }
  return out;
}

interface ToolResultFlags {
  toolError?: unknown;
  toolAborted?: unknown;
}

function toolResultFlags(part: Part): { failed: boolean; aborted: boolean } {
  const opts = part.providerOptions;
  const raw = opts && typeof opts === "object" ? (opts as Record<string, unknown>)[AGY_ACP_PROVIDER_ID] : undefined;
  const flags = raw && typeof raw === "object" ? (raw as ToolResultFlags) : undefined;
  return {
    failed: flags?.toolError === true,
    aborted: flags?.toolAborted === true,
  };
}

function toOutcome(output: any, failed = false): ToolOutcome {
  switch (output.type) {
    case "text":
      return { text: output.value, isError: failed };
    case "json":
      return { text: JSON.stringify(output.value), isError: failed };
    case "error-text":
      return { text: output.value, isError: true };
    case "error-json":
      return { text: JSON.stringify(output.value), isError: true };
    case "execution-denied":
      return { text: output.reason ?? "Execution denied", isError: true };
    default:
      return contentOutcome(output.value as Part[], failed);
  }
}

/** Keeps inline images for agy; other attachments become short text notes. */
function contentOutcome(parts: Part[], failed = false): ToolOutcome {
  const lines: string[] = [];
  const images: ToolImage[] = [];
  for (const p of parts) {
    const inline = p.type === "image-data" || p.type === "media" || p.type === "file-data";
    if (p.type === "text") lines.push(p.text);
    else if (inline && typeof p.mediaType === "string" && p.mediaType.startsWith("image/"))
      images.push({ data: String(p.data), mimeType: p.mediaType });
    else if (inline) lines.push(fileNote(p));
    else if (p.type === "image-url") lines.push(`[image url: ${p.url}]`);
    else lines.push(`[${p.type}]`);
  }
  return { text: lines.join("\n"), isError: failed, ...(images.length ? { images } : {}) };
}

const CHECKPOINT_OPEN = "<conversation-checkpoint>\n";
const CHECKPOINT_CLOSE = "\n</conversation-checkpoint>";
const ENTRY_SEP = "\n\n";
const CHECKPOINT_WRAPPER_BYTES = Buffer.byteLength(CHECKPOINT_OPEN + CHECKPOINT_CLOSE, "utf8");
const TOOL_OUTPUT_TIERS = [4_000, 1_000] as const;
const TOOL_CALL_INPUT_CAP = 2_000;

type AssistantPart =
  | { kind: "text"; text: string }
  | { kind: "tool-call"; prefix: string; input: string };

type CheckpointEntry =
  | { kind: "user"; text: string }
  | { kind: "assistant"; parts: AssistantPart[] }
  | { kind: "tool"; header: string; body: string; rawBytes: number };

function byteLen(s: string): number {
  return Buffer.byteLength(s, "utf8");
}

function sliceHeadUtf8(s: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= maxBytes) return s;
  let end = maxBytes;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString("utf8");
}

function sliceTailUtf8(s: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(s, "utf8");
  if (buf.length <= maxBytes) return s;
  let start = buf.length - maxBytes;
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++;
  return buf.subarray(start).toString("utf8");
}

function truncateHeadTail(text: string, maxBytes: number, sep = "\n"): string {
  const total = byteLen(text);
  if (total <= maxBytes) return text;
  const maxMarker = byteLen(`${sep}[... ${total} bytes omitted ...]${sep}`);
  if (maxBytes <= maxMarker) return sliceHeadUtf8(text, maxBytes);
  const keep = maxBytes - maxMarker;
  const headBytes = Math.ceil(keep / 2);
  const tailBytes = keep - headBytes;
  const head = sliceHeadUtf8(text, headBytes);
  const tail = sliceTailUtf8(text, tailBytes);
  const omitted = total - byteLen(head) - byteLen(tail);
  return `${head}${sep}[... ${omitted} bytes omitted ...]${sep}${tail}`;
}

function toEntries(messages: LanguageModelV3Message[]): CheckpointEntry[] {
  const entries: CheckpointEntry[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    if (m.role === "user") {
      const body = (m.content as Part[])
        .map((p) => (p.type === "text" ? p.text : p.type === "file" ? fileNote(p) : `[${p.type}]`))
        .join("\n");
      if (isToolMedia(m)) {
        entries.push({ kind: "tool", header: "[tool]", body, rawBytes: byteLen(body) });
      } else {
        entries.push({ kind: "user", text: `[user]\n${body}` });
      }
    } else if (m.role === "assistant") {
      const parts: AssistantPart[] = [];
      for (const p of m.content as Part[]) {
        if (p.type === "text") parts.push({ kind: "text", text: p.text });
        else if (p.type === "tool-call") {
          parts.push({
            kind: "tool-call",
            prefix: `[tool-call:${p.toolName} id=${p.toolCallId}] `,
            input: canonicalJson(p.input),
          });
        }
      }
      if (parts.length > 0) entries.push({ kind: "assistant", parts });
    } else if (m.role === "tool") {
      for (const p of m.content as Part[]) {
        if (p.type !== "tool-result") continue;
        const body = toOutcome(p.output).text;
        entries.push({
          kind: "tool",
          header: `[tool:${p.toolName} id=${p.toolCallId}]`,
          body,
          rawBytes: byteLen(body),
        });
      }
    }
  }
  return entries;
}

function renderEntry(e: CheckpointEntry): string {
  if (e.kind === "user") return e.text;
  if (e.kind === "tool") return `${e.header}\n${e.body}`;
  const lines = e.parts.map((p) => (p.kind === "tool-call" ? `${p.prefix}${p.input}` : p.text));
  return `[assistant]\n${lines.join("\n")}`;
}

function joinedBytes(items: string[]): number {
  if (items.length === 0) return 0;
  let total = (items.length - 1) * ENTRY_SEP.length;
  for (const s of items) total += byteLen(s);
  return total;
}

function updateEntry(entries: CheckpointEntry[], rendered: string[], idx: number, total: number): number {
  const next = renderEntry(entries[idx]!);
  const delta = byteLen(next) - byteLen(rendered[idx]!);
  rendered[idx] = next;
  return total + delta;
}

function omissionMarker(count: number): string {
  return `[${count} earlier message${count === 1 ? "" : "s"} omitted]`;
}

function packTail(rendered: string[], start: number, budget: number, pinnedFirst?: string): string[] | undefined {
  const maxDropped = rendered.length - start;
  const sep = ENTRY_SEP.length;
  const head = pinnedFirst !== undefined ? [pinnedFirst] : [];
  const baseBytes = pinnedFirst !== undefined ? byteLen(pinnedFirst) + sep : 0;

  const tail: string[] = [];
  let tailBytes = 0;
  for (let i = rendered.length - 1; i >= start; i--) {
    const item = rendered[i]!;
    const itemBytes = byteLen(item);
    const dropped = i - start;
    const markerBytes = dropped > 0 ? byteLen(omissionMarker(dropped)) + sep : 0;
    const nextTailBytes = tailBytes + itemBytes + (tail.length > 0 ? sep : 0);
    if (baseBytes + markerBytes + nextTailBytes > budget) break;
    tail.push(item);
    tailBytes = nextTailBytes;
  }
  if (tail.length === 0) return undefined;
  tail.reverse();
  return [...head, omissionMarker(maxDropped - tail.length), ...tail];
}

export function renderCheckpoint(messages: LanguageModelV3Message[], maxBytes: number = MAX_PROMPT_BYTES): string {
  const entries = toEntries(messages);
  const rendered = entries.map(renderEntry);
  let total = joinedBytes(rendered);
  const bodyBudget = maxBytes - CHECKPOINT_WRAPPER_BYTES;
  if (bodyBudget < 0) {
    return sliceHeadUtf8(`${CHECKPOINT_OPEN}${rendered.join(ENTRY_SEP)}${CHECKPOINT_CLOSE}`, maxBytes);
  }
  if (total <= bodyBudget) {
    return `${CHECKPOINT_OPEN}${rendered.join(ENTRY_SEP)}${CHECKPOINT_CLOSE}`;
  }

  // Stage 1: shrink tool outputs oldest-first (4 KB -> 1 KB -> one-line stub).
  for (const cap of TOOL_OUTPUT_TIERS) {
    for (let i = 0; i < entries.length && total > bodyBudget; i++) {
      const e = entries[i]!;
      if (e.kind !== "tool" || byteLen(e.body) <= cap) continue;
      e.body = truncateHeadTail(e.body, cap);
      total = updateEntry(entries, rendered, i, total);
    }
  }
  for (let i = 0; i < entries.length && total > bodyBudget; i++) {
    const e = entries[i]!;
    if (e.kind !== "tool") continue;
    const stub = `[tool output omitted: ${e.rawBytes} bytes]`;
    if (byteLen(stub) < byteLen(e.body)) {
      e.body = stub;
      total = updateEntry(entries, rendered, i, total);
    }
  }

  // Stage 2: cap oversized tool-call JSON payloads oldest-first.
  for (let i = 0; i < entries.length && total > bodyBudget; i++) {
    const e = entries[i]!;
    if (e.kind !== "assistant") continue;
    for (const p of e.parts) {
      if (total <= bodyBudget) break;
      if (p.kind !== "tool-call" || byteLen(p.input) <= TOOL_CALL_INPUT_CAP) continue;
      p.input = truncateHeadTail(p.input, TOOL_CALL_INPUT_CAP, " ");
      total = updateEntry(entries, rendered, i, total);
    }
  }

  if (total <= bodyBudget) {
    return `${CHECKPOINT_OPEN}${rendered.join(ENTRY_SEP)}${CHECKPOINT_CLOSE}`;
  }

  // Stage 3: evict oldest entries while preserving a small initial user prompt and newest entries.
  const canPinFirst =
    entries.length > 1 && entries[0]!.kind === "user" && byteLen(rendered[0]!) <= Math.floor(bodyBudget / 4);
  const packed =
    (canPinFirst ? packTail(rendered, 1, bodyBudget, rendered[0]!) : undefined) ??
    packTail(rendered, 0, bodyBudget);
  if (packed) {
    return `${CHECKPOINT_OPEN}${packed.join(ENTRY_SEP)}${CHECKPOINT_CLOSE}`;
  }

  // Stage 4: hard UTF-8 byte clamp on the last entry when even it exceeds the budget.
  const last = rendered[rendered.length - 1] ?? "";
  const fallback = rendered.length > 1 ? `${omissionMarker(rendered.length - 1)}${ENTRY_SEP}${last}` : last;
  return `${CHECKPOINT_OPEN}${truncateHeadTail(fallback, bodyBudget)}${CHECKPOINT_CLOSE}`;
}

export type SyncDecision =
  | { kind: "fresh" | "catch-up" | "changed"; blocks: AcpContentBlock[] }
  | {
      kind: "continue";
      blocks: AcpContentBlock[];
      toolResults: Array<{ toolCallId: string; outcome: ToolOutcome }>;
      aborted?: boolean;
      abortedBlocks?: AcpContentBlock[];
    };

export function trailingUserStartIndex(prompt: LanguageModelV3Prompt): number | undefined {
  const msgs = prompt.filter((m) => m.role !== "system");
  let i = msgs.length;
  while (i > 0 && msgs[i - 1]!.role === "user" && !isToolMedia(msgs[i - 1]!)) i--;
  return i < msgs.length ? i : undefined;
}

function textBlocksBytes(blocks: AcpContentBlock[]): number {
  let total = 0;
  let count = 0;
  for (const b of blocks) {
    if (b.type !== "text") continue;
    total += byteLen(b.text) + (count > 0 ? ENTRY_SEP.length : 0);
    count++;
  }
  return total;
}

/** Checkpoint of everything but a trailing user message, which is appended as normal blocks. */
function historyBlocks(msgs: LanguageModelV3Message[], maxBytes: number = MAX_PROMPT_BYTES): AcpContentBlock[] {
  const last = msgs[msgs.length - 1];
  if (msgs.length === 1 && last?.role === "user") return userBlocks(last);
  if (last?.role === "user") {
    const trailing = userBlocks(last);
    const trailingBytes = textBlocksBytes(trailing);
    const sep = trailingBytes > 0 ? ENTRY_SEP.length : 0;
    const checkpointBudget = maxBytes - trailingBytes - sep;
    if (checkpointBudget < CHECKPOINT_WRAPPER_BYTES) return trailing;
    return [{ type: "text", text: renderCheckpoint(msgs.slice(0, -1), checkpointBudget) }, ...trailing];
  }
  return [{ type: "text", text: renderCheckpoint(msgs, maxBytes) }];
}

function foldToolMedia(outcome: ToolOutcome, media: LanguageModelV3Message): ToolOutcome {
  const extraText: string[] = [];
  const extraImages: ToolImage[] = [];
  for (const p of (media.content as Part[]).slice(1)) {
    const mediaType = typeof p.mediaType === "string" ? p.mediaType : "";
    if (p.data instanceof URL) {
      const label = mediaType.startsWith("image/") ? "image" : mediaType.startsWith("audio/") ? "audio" : "file";
      extraText.push(`[${label} url: ${p.data.toString()}]`);
    } else if (mediaType.startsWith("image/")) {
      extraImages.push({ data: base64Of(p.data), mimeType: mediaType });
    } else {
      extraText.push(fileNote(p));
    }
  }
  const text =
    extraText.length === 0
      ? outcome.text
      : outcome.text
        ? `${outcome.text}\n${extraText.join("\n")}`
        : extraText.join("\n");
  const images = extraImages.length > 0 ? [...(outcome.images ?? []), ...extraImages] : outcome.images;
  return { text, isError: outcome.isError, ...(images?.length ? { images } : {}) };
}

function toolResultsOf(msgs: LanguageModelV3Message[]) {
  const results: Array<{ toolCallId: string; outcome: ToolOutcome }> = [];
  let aborted = false;
  for (const m of msgs) {
    if (m.role !== "tool") continue;
    for (const p of m.content as Part[]) {
      if (p.type === "tool-result") {
        const flags = toolResultFlags(p);
        if (flags.aborted) aborted = true;
        results.push({ toolCallId: p.toolCallId, outcome: toOutcome(p.output, flags.failed) });
      }
    }
  }
  return { results, aborted };
}

export function canResumeSession(
  record: SessionRecord | undefined,
  prompt: LanguageModelV3Prompt,
  fingerprint: string,
): boolean {
  if (!record || record.fingerprint !== fingerprint || record.messageHashes.length === 0) return false;
  const msgs = prompt.filter((m) => m.role !== "system");
  const hashes = record.messageHashes;
  if (hashes.length > msgs.length || !hashes.every((h, i) => hashMessage(msgs[i]!) === h)) return false;
  if (record.interrupted) {
    const submitted = record.submittedHashes;
    if (!submitted || submitted.length === 0) return false;
    if (submitted.length > msgs.length || !submitted.every((h, i) => hashMessage(msgs[i]!) === h)) return false;
    if (msgs.length <= hashes.length) return false;
  } else if (record.pendingTurn) {
    if (typeof record.deliveredCount !== "number") return false;
    const startIdx = Math.min(record.deliveredCount, hashes.length);
    if (msgs.length <= startIdx) return false;
  }
  return true;
}

export function decideSync(
  record: SessionRecord | undefined,
  prompt: LanguageModelV3Prompt,
  fingerprint: string,
  maxBytes: number = MAX_PROMPT_BYTES,
  options?: { recoverPendingTurn?: boolean },
): SyncDecision {
  const msgs = prompt.filter((m) => m.role !== "system");
  if (!record) return { kind: "fresh", blocks: historyBlocks(msgs, maxBytes) };

  const hashes = record.messageHashes;
  const isPrefix =
    hashes.length <= msgs.length && hashes.every((h, i) => hashMessage(msgs[i]!) === h);
  if (record.fingerprint !== fingerprint || !isPrefix) {
    return { kind: "changed", blocks: historyBlocks(msgs, maxBytes) };
  }

  if (options?.recoverPendingTurn && record.pendingTurn) {
    if (typeof record.deliveredCount !== "number") {
      return { kind: "changed", blocks: historyBlocks(msgs, maxBytes) };
    }
    const startIdx = Math.min(record.deliveredCount, hashes.length);
    return { kind: "catch-up", blocks: historyBlocks(msgs.slice(startIdx), maxBytes) };
  }

  const afterPrefix = msgs.slice(hashes.length);
  if (record.interrupted) {
    return { kind: "catch-up", blocks: [{ type: "text", text: renderCheckpoint(afterPrefix, maxBytes) }] };
  }

  let start = 0;
  while (start < afterPrefix.length && afterPrefix[start]!.role === "assistant") start++;
  const tail = afterPrefix.slice(start);

  if (tail.length === 0) return { kind: "continue", blocks: [], toolResults: [] };
  if (tail.length === 1 && tail[0]!.role === "user") {
    return { kind: "continue", blocks: userBlocks(tail[0]!), toolResults: [] };
  }
  let toolEnd = 0;
  while (toolEnd < tail.length && tail[toolEnd]!.role === "tool") toolEnd++;
  if (toolEnd > 0) {
    const { results, aborted } = toolResultsOf(tail.slice(0, toolEnd));
    let next = toolEnd;
    if (results.length > 0 && next < tail.length && isToolMedia(tail[next]!)) {
      const last = results[results.length - 1]!;
      results[results.length - 1] = {
        toolCallId: last.toolCallId,
        outcome: foldToolMedia(last.outcome, tail[next]!),
      };
      next++;
    }
    const rest = tail.slice(next);
    if (rest.length === 0) {
      return {
        kind: "continue",
        blocks: [],
        toolResults: results,
        ...(aborted ? { aborted: true, abortedBlocks: historyBlocks(tail, maxBytes) } : {}),
      };
    }
    if (rest.every((m) => m.role === "user")) {
      return {
        kind: "continue",
        blocks: rest.flatMap(userBlocks),
        toolResults: results,
        ...(aborted ? { aborted: true, abortedBlocks: historyBlocks(tail, maxBytes) } : {}),
      };
    }
  }
  return { kind: "catch-up", blocks: historyBlocks(tail, maxBytes) };
}

function hasNonEmptyBlock(blocks: AcpContentBlock[]): boolean {
  return blocks.some((b) => b.type !== "text" || b.text.trim() !== "");
}

/**
 * Computes the delta prompt blocks to send after `session/fork` when `record`'s
 * stored messages are an exact prefix of `prompt` (ignoring system messages).
 * Returns `undefined` when forking would be unsafe or would leave nothing to send.
 */
export function decideForkDelta(
  record: SessionRecord | undefined,
  prompt: LanguageModelV3Prompt,
  maxBytes: number = MAX_PROMPT_BYTES,
): AcpContentBlock[] | undefined {
  if (!record || record.interrupted || record.pendingTurn || record.messageHashes.length === 0) return undefined;
  const msgs = prompt.filter((m) => m.role !== "system");
  const hashes = record.messageHashes;
  if (hashes.length > msgs.length || !hashes.every((h, i) => hashMessage(msgs[i]!) === h)) return undefined;
  const afterPrefix = msgs.slice(hashes.length);
  let start = 0;
  while (start < afterPrefix.length && afterPrefix[start]!.role === "assistant") start++;
  const tail = afterPrefix.slice(start);
  if (tail.length === 0) return undefined;
  const blocks = tail.every((m) => m.role === "user") ? tail.flatMap(userBlocks) : historyBlocks(tail, maxBytes);
  return hasNonEmptyBlock(blocks) ? blocks : undefined;
}
