export type Schema<T> = {
  parse(value: unknown, path?: string): T;
};

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

type Shape = Record<string, Schema<unknown>>;
type Infer<S extends Shape> = { [K in keyof S]: S[K] extends Schema<infer T> ? T : never };

class SchemaError extends Error {}

function invalid(path: string, expected: string): never {
  throw new SchemaError(`${path} must be ${expected}`);
}

function invalidMessage(message: string): never {
  throw new SchemaError(message);
}

export const schema = {
  string(options: { min?: number; max?: number; pattern?: RegExp } = {}): Schema<string> {
    return {
      parse(value, path = "value") {
        if (typeof value !== "string") invalid(path, "a string");
        if (options.min !== undefined && value.length < options.min)
          invalid(path, `at least ${options.min} characters`);
        if (options.max !== undefined && value.length > options.max) invalid(path, `at most ${options.max} characters`);
        if (options.pattern && !options.pattern.test(value)) invalid(path, "in the expected format");
        return value;
      },
    };
  },
  number(options: { integer?: boolean; min?: number; max?: number } = {}): Schema<number> {
    return {
      parse(value, path = "value") {
        if (typeof value !== "number" || !Number.isFinite(value)) invalid(path, "a finite number");
        if (options.integer && !Number.isInteger(value)) invalid(path, "an integer");
        if (options.min !== undefined && value < options.min) invalid(path, `at least ${options.min}`);
        if (options.max !== undefined && value > options.max) invalid(path, `at most ${options.max}`);
        return value;
      },
    };
  },
  boolean(): Schema<boolean> {
    return {
      parse(value, path = "value") {
        if (typeof value !== "boolean") invalid(path, "a boolean");
        return value;
      },
    };
  },
  jsonValue(options: { maxDepth?: number; maxEntries?: number } = {}): Schema<JsonValue> {
    const maxDepth = options.maxDepth ?? 16;
    const maxEntries = options.maxEntries ?? 10_000;
    return {
      parse(value, path = "value") {
        let entries = 0;
        const ancestors = new WeakSet<object>();
        const visit = (item: unknown, itemPath: string, depth: number): JsonValue => {
          if (item === null || typeof item === "string" || typeof item === "boolean") return item;
          if (typeof item === "number" && Number.isFinite(item)) return item;
          if (depth > maxDepth) invalid(itemPath, `a JSON value no deeper than ${maxDepth} levels`);
          if (Array.isArray(item)) {
            if (ancestors.has(item)) invalid(itemPath, "a JSON value without cycles");
            let length: number;
            try {
              length = item.length;
            } catch {
              invalid(itemPath, "a JSON array");
            }
            entries += length;
            if (entries > maxEntries) invalid(itemPath, `a JSON value with at most ${maxEntries} items`);
            ancestors.add(item);
            try {
              return Array.from({ length }, (_, index) => {
                try {
                  return visit(item[index], `${itemPath}[${index}]`, depth + 1);
                } catch (error) {
                  if (error instanceof SchemaError) throw error;
                  return invalid(`${itemPath}[${index}]`, "a JSON value");
                }
              });
            } catch (error) {
              if (error instanceof SchemaError) throw error;
              return invalid(itemPath, "a JSON array");
            } finally {
              ancestors.delete(item);
            }
          }
          if (typeof item === "object") {
            if (ancestors.has(item)) invalid(itemPath, "a JSON value without cycles");
            let prototype: object | null;
            let keys: string[];
            let record: Record<string, unknown>;
            try {
              prototype = Object.getPrototypeOf(item);
              record = item as Record<string, unknown>;
              keys = Object.keys(record);
            } catch (error) {
              if (error instanceof SchemaError) throw error;
              invalid(itemPath, "a plain JSON object");
            }
            if (prototype !== Object.prototype && prototype !== null) invalid(itemPath, "a plain JSON object");
            entries += keys.length;
            if (entries > maxEntries) invalid(itemPath, `a JSON value with at most ${maxEntries} items`);
            ancestors.add(item);
            try {
              const output: Record<string, JsonValue> = {};
              for (const key of keys) {
                let child: unknown;
                try {
                  child = record[key];
                } catch (error) {
                  if (error instanceof SchemaError) throw error;
                  invalid(`${itemPath}.${key}`, "a JSON value");
                }
                Object.defineProperty(output, key, {
                  value: visit(child, `${itemPath}.${key}`, depth + 1),
                  enumerable: true,
                  configurable: true,
                  writable: true,
                });
              }
              return output;
            } finally {
              ancestors.delete(item);
            }
          }
          return invalid(itemPath, "a JSON value");
        };
        return visit(value, path, 0);
      },
    };
  },
  jsonObject(options: { maxDepth?: number; maxEntries?: number } = {}): Schema<{ [key: string]: JsonValue }> {
    return {
      parse(value, path = "value") {
        const parsed = schema.jsonValue(options).parse(value, path);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) invalid(path, "an object");
        return parsed;
      },
    };
  },
  literal<const T extends string | number | boolean | null>(...values: T[]): Schema<T> {
    return {
      parse(value, path = "value") {
        if (!values.some((allowed) => Object.is(value, allowed))) invalid(path, values.map(String).join(" or "));
        return value as T;
      },
    };
  },
  optional<T>(inner: Schema<T>): Schema<T | undefined> {
    return {
      parse(value, path = "value") {
        return value === undefined ? undefined : inner.parse(value, path);
      },
    };
  },
  nullable<T>(inner: Schema<T>): Schema<T | null> {
    return {
      parse(value, path = "value") {
        return value === null ? null : inner.parse(value, path);
      },
    };
  },
  array<T>(inner: Schema<T>, options: { min?: number; max?: number } = {}): Schema<T[]> {
    return {
      parse(value, path = "value") {
        if (!Array.isArray(value)) invalid(path, "an array");
        if (options.min !== undefined && value.length < options.min) invalid(path, `at least ${options.min} items`);
        if (options.max !== undefined && value.length > options.max) invalid(path, `at most ${options.max} items`);
        return value.map((item, index) => inner.parse(item, `${path}[${index}]`));
      },
    };
  },
  object<const S extends Shape>(shape: S, options: { unknownKeys?: "reject" | "strip" } = {}): Schema<Infer<S>> {
    return {
      parse(value, path = "value") {
        if (!value || typeof value !== "object" || Array.isArray(value)) invalid(path, "an object");
        const input = value as Record<string, unknown>;
        let keys: string[];
        try {
          keys = Object.keys(input);
        } catch {
          invalid(path, "a plain object");
        }
        for (const key of keys) {
          if (options.unknownKeys !== "strip" && !Object.hasOwn(shape, key)) {
            invalidMessage(`${path}.${key} is not allowed`);
          }
        }
        const output: Record<string, unknown> = {};
        for (const [key, field] of Object.entries(shape)) {
          let fieldValue: unknown;
          try {
            fieldValue = input[key];
          } catch {
            invalid(`${path}.${key}`, "a readable value");
          }
          const parsed = field.parse(fieldValue, `${path}.${key}`);
          if (parsed !== undefined) output[key] = parsed;
        }
        return output as Infer<S>;
      },
    };
  },
  refine<T>(inner: Schema<T>, check: (value: T) => boolean, expected: string): Schema<T> {
    return {
      parse(value, path = "value") {
        const parsed = inner.parse(value, path);
        if (!check(parsed)) invalid(path, expected);
        return parsed;
      },
    };
  },
};

export function parseWith<T>(
  validator: Schema<T>,
  value: unknown,
): { ok: true; value: T } | { ok: false; error: string } {
  try {
    return { ok: true, value: validator.parse(value) };
  } catch (error) {
    return { ok: false, error: error instanceof SchemaError ? error.message : "value must be valid" };
  }
}
