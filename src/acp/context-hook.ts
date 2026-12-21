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
