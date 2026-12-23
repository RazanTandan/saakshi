import { describe, expect, it } from "vitest";
import { b64, b64url, bytesEqual, hex, isHash, utf8 } from "../src/index.ts";

describe("bytes helpers", () => {
  it("round-trips UTF-8, including non-ASCII", () => {
    expect(utf8.decode(utf8.encode("साक्षी €"))).toBe("साक्षी €");
  });

  it("rejects invalid UTF-8 instead of inserting U+FFFD", () => {
    expect(() => utf8.decode(new Uint8Array([0xc3, 0x28]))).toThrow(TypeError);
  });

  it("round-trips hex, base64 and base64url", () => {
    const bytes = new Uint8Array([0xfb, 0xff, 0x00, 0x10]);
    expect(hex.decode(hex.encode(bytes))).toEqual(bytes);
    expect(b64.encode(bytes)).toBe("+/8AEA==");
    expect(b64url.encode(bytes)).toBe("-_8AEA");
    expect(b64url.decode("-_8AEA")).toEqual(bytes);
  });

  it("compares bytes and recognises hashes", () => {
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(bytesEqual(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(bytesEqual(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
    expect(isHash(new Uint8Array(32))).toBe(true);
    expect(isHash(new Uint8Array(31))).toBe(false);
    expect(isHash("not bytes")).toBe(false);
  });
});
