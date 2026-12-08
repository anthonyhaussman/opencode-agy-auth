import { describe, expect, it } from "vitest";
import { SIGNATURE_MAX_CHARS, toolSignature } from "../../src/acp/tool-signature";

const COMPRESS = {
  name: "compress",
  inputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      topic: { type: "string" },
      content: {
        type: "array",
        items: {
          type: "object",
          properties: {
            startId: { type: "string" },
            endId: { type: "string" },
            summary: { type: "string" },
          },
          required: ["startId", "endId", "summary"],
        },
      },
    },
    required: ["topic", "content"],
  },
};

describe("toolSignature", () => {
  it("renders nested arrays of objects", () => {
    expect(toolSignature(COMPRESS)).toBe(
      "compress(topic: string, content: [{startId: string, endId: string, summary: string}])",
    );
  });

  it("marks optional arguments", () => {
    const sig = toolSignature({
      name: "read",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" }, offset: { type: "integer" } },
        required: ["path"],
      },
    });
    expect(sig).toBe("read(path: string, offset?: integer)");
  });

  it("renders enums, unions and untyped values", () => {
    const sig = toolSignature({
      name: "t",
      inputSchema: {
        type: "object",
        properties: {
          status: { enum: ["pending", "done"] },
          kind: { const: "x" },
          n: { type: ["number", "null"] },
          u: { anyOf: [{ type: "string" }, { type: "boolean" }] },
          o: { oneOf: [{ type: "string" }, { type: "array", items: { type: "number" } }] },
          free: {},
          bag: { type: "object" },
          list: { type: "array" },
        },
        required: ["status", "kind", "n", "u", "o", "free", "bag", "list"],
      },
    });
    expect(sig).toBe(
      't(status: "pending"|"done", kind: "x", n: number|null, u: string|boolean, o: string|[number], free: any, bag: object, list: [any])',
    );
  });

  it("returns the bare name when the schema has no properties", () => {
    expect(toolSignature({ name: "ping", inputSchema: { type: "object" } })).toBe("ping");
    expect(toolSignature({ name: "ping", inputSchema: {} })).toBe("ping");
  });

  it("renders a property-less top-level object with no arguments as name()", () => {
    expect(toolSignature({ name: "noop", inputSchema: { type: "object", properties: {} } })).toBe("noop()");
  });

  it("collapses deep nesting", () => {
    const deep = {
      type: "object",
      properties: { a: { type: "object", properties: { b: { type: "object", properties: { c: { type: "object", properties: { d: { type: "string" } } } } } } } },
    };
    expect(toolSignature({ name: "deep", inputSchema: { type: "object", properties: { x: deep }, required: ["x"] } })).toBe(
      "deep(x: {a?: {b?: {c?: object}}})",
    );
  });

  it("caps the signature length", () => {
    const properties: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++) properties[`argument_${i}`] = { type: "object", properties: { inner: { type: "string" } } };
    const sig = toolSignature({ name: "big", inputSchema: { type: "object", properties } });
    expect(sig.length).toBeLessThanOrEqual(SIGNATURE_MAX_CHARS);
    expect(sig.startsWith("big(argument_0?: object")).toBe(true);
    expect(sig.endsWith("...)")).toBe(true);
  });

  it("caps deep array and union nesting, falls back past empty anyOf, and filters invalid type arrays", () => {
    const sig = toolSignature({
      name: "edge",
      inputSchema: {
        type: "object",
        properties: {
          deepArr: {
            type: "array",
            items: { type: "array", items: { type: "array", items: { type: "array", items: { type: "string" } } } },
          },
          deepUnion: {
            anyOf: [{ anyOf: [{ anyOf: [{ anyOf: [{ type: "string" }, { type: "number" }] }] }] }],
          },
          fallback: { anyOf: [], oneOf: [{ type: "string" }, { type: "number" }] },
          invalidTypes: { type: ["", "bogus", 123] },
          mixedTypes: { type: ["string", "bogus", "null"] },
        },
        required: ["deepArr", "deepUnion", "fallback", "invalidTypes", "mixedTypes"],
      },
    });
    expect(sig).toBe(
      "edge(deepArr: [[[[any]]]], deepUnion: any, fallback: string|number, invalidTypes: any, mixedTypes: string|null)",
    );
  });
});
