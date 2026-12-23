import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { CanonicalizationError, canonicalizeJson, jcs, jcsBytes } from "../src/index.ts";

const dir = new URL("./vectors/rfc8785/", import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, dir), "utf8");

function hexToBytes(text: string): Uint8Array {
  const clean = text.replace(/\s+/g, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function doubleFromHex(h: string): number {
  return new DataView(hexToBytes(h).buffer).getFloat64(0, false);
}

describe("RFC 8785 vectors", () => {
  it("§3.2.4 sample: exact canonical UTF-8 bytes", () => {
    const input = JSON.parse(read("sample-input.json")) as unknown;
    const expected = hexToBytes(read("sample-expected-utf8.hex"));
    expect(new TextEncoder().encode(canonicalizeJson(input))).toEqual(expected);
  });

  it("§3.2.3 property sorting by UTF-16 code units", () => {
    const input = JSON.parse(read("sort-input.json")) as Record<string, string>;
    const expectedOrder = read("sort-expected-order.txt")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string);
    // Check order on the TEXT: re-parsing would let JS move integer-like keys ("1") first.
    const text = canonicalizeJson(input);
    const positions = expectedOrder.map((value) => text.indexOf(JSON.stringify(value)));
    expect(positions.every((p) => p > 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    // jcs() accepts it too (no numbers involved), with identical output.
    expect(jcs(input)).toBe(canonicalizeJson(input));
  });

  const samples = read("number-samples.txt")
    .trim()
    .split("\n")
    .map((line) => line.split(" ") as [string, string]);

  it("has all 26 Appendix B rows", () => {
    expect(samples).toHaveLength(26);
  });

  it.each(samples)("Appendix B: %s -> %s", (ieee, expected) => {
    const n = doubleFromHex(ieee);
    if (expected === "ERROR") {
      expect(() => canonicalizeJson(n)).toThrow(CanonicalizationError);
    } else {
      expect(canonicalizeJson(n)).toBe(expected);
    }
  });
});

describe("jcs (Saakshi profile)", () => {
  it("canonicalizes a typical signed envelope", () => {
    const envelope = {
      v: 1,
      logId: "saakshi-demo-20261223",
      kind: "DEPOSIT",
      body: { amountPaisa: "150000", account: "abc" },
      nonce: 7,
    };
    expect(jcs(envelope)).toBe(
      '{"body":{"account":"abc","amountPaisa":"150000"},"kind":"DEPOSIT","logId":"saakshi-demo-20261223","nonce":7,"v":1}',
    );
  });

  it("output does not depend on key insertion order", async () => {
    await fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.oneof(fc.string(), fc.integer())), (obj) => {
        const reversed = Object.fromEntries(Object.entries(obj).reverse());
        expect(jcs(reversed)).toBe(jcs(obj));
      }),
    );
  });

  it("is idempotent: canonical text re-parses to the same canonical text", async () => {
    const json = fc.letrec((tie) => ({
      value: fc.oneof(
        { depthSize: "small" },
        fc.constant(null),
        fc.boolean(),
        fc.maxSafeInteger(),
        fc.string({ unit: "grapheme" }),
        fc.array(tie("value")),
        fc.dictionary(fc.string({ unit: "grapheme" }), tie("value")),
      ),
    })).value;
    await fc.assert(
      fc.property(json, (v) => {
        const text = jcs(v);
        expect(jcs(JSON.parse(text))).toBe(text);
      }),
    );
  });

  it("encodes UTF-8 without escaping non-ASCII", () => {
    expect(jcs({ name: "साक्षी" })).toBe('{"name":"साक्षी"}');
    expect(jcsBytes("€")).toEqual(new Uint8Array([0x22, 0xe2, 0x82, 0xac, 0x22]));
  });

  it("serializes -0 as 0", () => {
    expect(jcs(-0)).toBe("0");
  });

  it("accepts the safe-integer boundaries", () => {
    expect(jcs([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER])).toBe(
      "[9007199254740991,-9007199254740991]",
    );
  });

  const rejected: [string, unknown][] = [
    ["a float", { amount: 1.5 }],
    ["an unsafe integer", 2 ** 53],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["undefined", undefined],
    ["an undefined member", { a: undefined }],
    ["a bigint", 10n],
    ["a function", () => 1],
    ["a symbol", Symbol("x")],
    ["a Date", new Date(0)],
    ["a Map", new Map()],
    ["a Uint8Array", new Uint8Array(1)],
    [
      "a class instance",
      new (class Point {
        x = 1;
      })(),
    ],
    ["an object with toJSON", { toJSON: () => "x" }],
    ["a sparse array", Object.assign(new Array<number>(3), { 0: 1, 2: 3 })],
    ["a lone high surrogate", "\ud800"],
    ["a lone low surrogate key", { "\udc00": 1 }],
    ["a symbol key", { [Symbol("k")]: 1 }],
  ];
  it.each(rejected)("rejects %s", (_name, value) => {
    expect(() => jcs(value)).toThrow(CanonicalizationError);
  });

  it("rejects circular structures but allows shared (non-circular) references", () => {
    const shared = { x: 1 };
    expect(jcs({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}');
    const loop: Record<string, unknown> = {};
    loop["self"] = loop;
    expect(() => jcs(loop)).toThrow(/circular/);
  });

  it("accepts null-prototype objects", () => {
    const o = Object.create(null) as Record<string, unknown>;
    o["b"] = 2;
    o["a"] = 1;
    expect(jcs(o)).toBe('{"a":1,"b":2}');
  });

  it("reports the path of the offending value", () => {
    expect(() => jcs({ body: { items: [1, 2.5] } })).toThrow("$.body.items[1]");
  });
});
