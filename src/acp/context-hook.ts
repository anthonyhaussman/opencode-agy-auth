import { AGY_ACP_PROVIDER_ID } from "./constants";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Stamps `providerMetadata[providerID]` on error `tool-result` parts inside
 * OpenCode `session.hook("context")` messages so `AgyAcpLanguageModel` receives
 * `toolError` and `toolAborted` flags even after the AI SDK bridge flattens
 * error results into text outputs. Never mutates incoming messages or parts,
 * and preserves sibling `providerMetadata` keys.
 */
export function flagContextToolErrors(
  messages: readonly any[],
  providerID: string = AGY_ACP_PROVIDER_ID,
): any[] {
  return messages.map((msg) => {
    if (!msg || (msg.role !== "tool" && msg.role !== "assistant") || !Array.isArray(msg.content)) {
      return msg;
    }
    let changed = false;
    const content = msg.content.map((part: any) => {
      if (!part || part.type !== "tool-result" || part.result?.type !== "error") {
        return part;
      }
      changed = true;
      const toolAborted = part.result.value?.error?.type === "aborted";
      const existingMeta = isRecord(part.providerMetadata) ? part.providerMetadata : undefined;
      const existingProvider = existingMeta && isRecord(existingMeta[providerID]) ? existingMeta[providerID] : undefined;
      return {
        ...part,
        providerMetadata: {
          ...existingMeta,
          [providerID]: {
            ...existingProvider,
            toolError: true,
            toolAborted,
          },
        },
      };
    });
    return changed ? { ...msg, content } : msg;
  });
}

const DUPLICATE_INSTRUCTION_KEYS = new Set(["core/date", "core/environment"]);

/**
 * Strips `core/date` and `core/environment` entries from OpenCode's structured
 * `metadata.experimental.instructions` system parts because `agy` already
 * injects date and environment context. Leaves plain parts and parts without
 * those keys untouched by reference, drops parts when no sources remain, and
 * never mutates inputs.
 */
export function stripDuplicateSystemInstructions(
  system: ReadonlyArray<{ text: string; metadata?: Record<string, unknown> }>,
): Array<{ text: string; metadata?: Record<string, unknown> }> {
  const out: Array<{ text: string; metadata?: Record<string, unknown> }> = [];
  for (const part of system) {
    if (!part || !isRecord(part.metadata)) {
      out.push(part);
      continue;
    }
    const experimental = part.metadata.experimental;
    if (!isRecord(experimental) || !Array.isArray(experimental.instructions)) {
      out.push(part);
      continue;
    }
    const instructions = experimental.instructions;
    const kept = instructions.filter(
      (entry) => !(isRecord(entry) && typeof entry.key === "string" && DUPLICATE_INSTRUCTION_KEYS.has(entry.key)),
    );
    if (kept.length === instructions.length) {
      out.push(part);
      continue;
    }
    if (kept.length === 0) continue;
    const text = kept
      .map((entry) => (isRecord(entry) && typeof entry.text === "string" ? entry.text : ""))
      .filter((t) => t.length > 0)
      .join("\n\n");
    out.push({
      ...part,
      text,
      metadata: {
        ...part.metadata,
        experimental: {
          ...experimental,
          instructions: kept,
        },
      },
    });
  }
  return out;
}
