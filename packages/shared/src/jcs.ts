/**
 * JSON Canonicalization Scheme (RFC 8785).
 *
 * - {@link canonicalizeJson}: the full RFC 8785 algorithm for any I-JSON value
 *   (finite numbers serialized per ECMAScript Number::toString, §3.2.2.3).
 * - {@link jcs}: the form Saakshi signs and hashes. Same output, but it additionally refuses
 *   any number that is not a safe integer, so money and counters never pass through floats
 *   (amounts travel as decimal strings; Spec 02).
 *
 * Both throw {@link CanonicalizationError} instead of silently dropping or coercing values
 * (JSON.stringify would drop `undefined`, turn NaN into null and call toJSON).
 */

export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export class CanonicalizationError extends Error {
  override readonly name = "CanonicalizationError";
}

// In a /u regex a surrogate PAIR is one code point, so this matches only LONE surrogates.
const LONE_SURROGATE = /\p{Cs}/u;

interface Options {
  readonly integersOnly: boolean;
}

function fail(path: string, message: string): never {
  throw new CanonicalizationError(`${path}: ${message}`);
}

function serializeString(value: string, path: string): string {
  // RFC 8785 §3.2.2.2 relies on I-JSON (RFC 7493): strings must be valid Unicode.
  if (LONE_SURROGATE.test(value)) fail(path, "string contains a lone surrogate");
  // ECMAScript JSON.stringify string escaping is exactly what §3.2.2.2 specifies.
  return JSON.stringify(value);
}

function serializeNumber(value: number, path: string, opts: Options): string {
  if (!Number.isFinite(value)) fail(path, `non-finite number ${String(value)}`);
  if (opts.integersOnly && !Number.isSafeInteger(value)) {
    fail(path, `number ${String(value)} is not a safe integer (send it as a decimal string)`);
  }
  // Number::toString; -0 serializes as "0" per §3.2.2.3.
  return String(value);
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function serialize(value: unknown, path: string, opts: Options, seen: Set<object>): string {
  switch (typeof value) {
    case "string":
      return serializeString(value, path);
    case "number":
      return serializeNumber(value, path, opts);
    case "boolean":
      return value ? "true" : "false";
    case "object":
      break;
    default:
      fail(path, `unsupported type ${typeof value}`);
  }
  if (value === null) return "null";
  if (seen.has(value)) fail(path, "circular reference");
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) fail(`${path}[${String(i)}]`, "sparse array hole");
        items.push(serialize(value[i], `${path}[${String(i)}]`, opts, seen));
      }
      return `[${items.join(",")}]`;
    }
    if (!isPlainObject(value)) fail(path, "only plain objects and arrays are allowed");
    if (Object.getOwnPropertySymbols(value).length > 0) fail(path, "symbol keys are not allowed");
    // §3.2.3: sort by UTF-16 code units. The default JS string sort compares exactly that.
    const keys = Object.keys(value).sort();
    const members = keys.map((key) => {
      const memberPath = `${path}.${key}`;
      return `${serializeString(key, memberPath)}:${serialize(value[key], memberPath, opts, seen)}`;
    });
    return `{${members.join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

/** Full RFC 8785 canonical JSON text. */
export function canonicalizeJson(value: unknown): string {
  return serialize(value, "$", { integersOnly: false }, new Set());
}

/** Saakshi's canonical JSON text: RFC 8785, restricted to safe-integer numbers. */
export function jcs(value: unknown): string {
  return serialize(value, "$", { integersOnly: true }, new Set());
}

/** UTF-8 bytes of {@link jcs}: what gets signed and hashed. */
export function jcsBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(jcs(value));
}
