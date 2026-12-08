import type { BridgeToolDef } from "./mcp-bridge";

/** Longest signature rendered for one tool, in characters. */
export const SIGNATURE_MAX_CHARS = 300;

/** Object, array, and union levels expanded inside one argument before collapsing. */
const MAX_DEPTH = 3;

const VALID_SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "null", "array", "object"]);

type Schema = Record<string, unknown>;

function isSchema(v: unknown): v is Schema {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function properties(s: Schema): Schema | undefined {
  return isSchema(s.properties) ? s.properties : undefined;
}

function fields(s: Schema, depth: number, maxDepth: number): string {
  const required = new Set(Array.isArray(s.required) ? s.required : []);
  return Object.entries(properties(s) ?? {})
    .map(([key, value]) => `${key}${required.has(key) ? "" : "?"}: ${render(value, depth, maxDepth)}`)
    .join(", ");
}

function render(s: unknown, depth: number, maxDepth: number): string {
  if (!isSchema(s)) return "any";
  if (Array.isArray(s.enum) && s.enum.length > 0) return s.enum.map((v) => JSON.stringify(v)).join("|");
  if ("const" in s) return JSON.stringify(s.const);
  const union =
    Array.isArray(s.anyOf) && s.anyOf.length > 0
      ? s.anyOf
      : Array.isArray(s.oneOf) && s.oneOf.length > 0
        ? s.oneOf
        : undefined;
  if (union) {
    if (depth >= maxDepth) return "any";
    return union.map((u) => render(u, depth + 1, maxDepth)).join("|");
  }
  if (Array.isArray(s.type)) {
    const types = s.type.filter((t): t is string => typeof t === "string" && VALID_SCHEMA_TYPES.has(t));
    return types.length > 0 ? types.join("|") : "any";
  }
  if (s.type === "array") {
    if (depth >= maxDepth) return "[any]";
    return `[${render(s.items, depth + 1, maxDepth)}]`;
  }
  if (s.type === "object" || properties(s)) {
    if (!properties(s) || depth >= maxDepth) return "object";
    return `{${fields(s, depth + 1, maxDepth)}}`;
  }
  return typeof s.type === "string" ? s.type : "any";
}

/**
 * Compact call signature for an OpenCode tool, such as
 * `compress(topic: string, content: [{startId: string, endId: string, summary: string}])`.
 * agy only shows the model a schemaless `call_mcp_tool`, so this is how it learns argument shapes.
 * Returns the bare name when the schema declares no properties.
 */
export function toolSignature(tool: BridgeToolDef): string {
  const schema = tool.inputSchema;
  if (!properties(schema)) return tool.name;
  let sig = "";
  for (let maxDepth = MAX_DEPTH; maxDepth >= 0; maxDepth--) {
    sig = `${tool.name}(${fields(schema, 0, maxDepth)})`;
    if (sig.length <= SIGNATURE_MAX_CHARS) return sig;
  }
  return `${sig.slice(0, SIGNATURE_MAX_CHARS - 4)}...)`;
}
