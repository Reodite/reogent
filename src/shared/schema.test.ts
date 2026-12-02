import { describe, expect, it } from "vitest";
import { parseWith, schema } from "./schema";

describe("shared runtime schemas", () => {
  const record = schema.object({
    name: schema.string({ min: 1, max: 8 }),
    count: schema.number({ integer: true, min: 0 }),
    enabled: schema.boolean(),
    note: schema.optional(schema.nullable(schema.string({ max: 12 }))),
    tags: schema.array(schema.literal("one", "two"), { max: 2 }),
  });

  it("parses supported values and omits absent optional fields", () => {
    expect(record.parse({ name: "sample", count: 2, enabled: true, tags: ["one"] })).toEqual({
      name: "sample",
      count: 2,
      enabled: true,
      tags: ["one"],
    });
    expect(record.parse({ name: "sample", count: 0, enabled: false, note: null, tags: [] }).note).toBeNull();
  });

  it("rejects unknown keys, wrong nested types, and values outside bounds with paths", () => {
    expect(() => record.parse({ name: "sample", count: 1, enabled: true, tags: [], hidden: true })).toThrow(
      "value.hidden is not allowed",
    );
    expect(() => record.parse({ name: "sample", count: 1, enabled: true, tags: ["three"] })).toThrow(
      "value.tags[0] must be one or two",
    );
    expect(() => record.parse({ name: "", count: 1, enabled: true, tags: [] })).toThrow(
      "value.name must be at least 1 characters",
    );
  });

  it("returns typed errors without throwing at a request boundary", () => {
    expect(parseWith(record, null)).toEqual({ ok: false, error: "value must be an object" });
  });

  it("accepts JSON data and rejects cycles, sparse arrays, and non-JSON values", () => {
    const jsonValue = schema.jsonValue();
    expect(jsonValue.parse({ items: ["x", 1, null] })).toEqual({ items: ["x", 1, null] });

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => jsonValue.parse(cyclic)).toThrow("value.self must be a JSON value without cycles");

    const sparse = Array(1);
    expect(() => jsonValue.parse(sparse)).toThrow("value[0] must be a JSON value");
    expect(() => jsonValue.parse(new Date())).toThrow("value must be a plain JSON object");
    expect(() => jsonValue.parse(Number.NaN)).toThrow("value must be a JSON value");
  });

  it("bounds depth and safely copies special object keys", () => {
    const value = schema.jsonValue({ maxDepth: 1 });
    expect(value.parse({ child: 1 })).toEqual({ child: 1 });
    expect(() => value.parse({ child: { deep: { tooDeep: true } } })).toThrow(
      "value.child.deep must be a JSON value no deeper than 1 levels",
    );
    const special = JSON.parse('{"__proto__":{"safe":true}}');
    const parsed = schema.jsonValue().parse(special) as Record<string, unknown>;
    expect(Object.hasOwn(parsed, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype);
  });

  it("converts throwing accessors and proxies into validation errors", () => {
    const accessor = Object.defineProperty({}, "value", {
      enumerable: true,
      get() {
        throw new Error("secret getter detail");
      },
    });
    expect(parseWith(schema.jsonValue(), accessor)).toEqual({ ok: false, error: "value.value must be a JSON value" });
    const proxy = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("secret proxy detail");
        },
      },
    );
    expect(parseWith(schema.object({ value: schema.string() }), proxy)).toEqual({
      ok: false,
      error: "value must be a plain object",
    });
  });
});
