/** Member card codes (Spec 03 §6): the API prints them, the portal reads them back. */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { accountRefFromSecret, cardCodes, parseCardInput } from "../src/index.ts";

const secretArb = fc.uint8Array({ minLength: 16, maxLength: 16 });

describe("member card codes", () => {
  it("reads back the secret from the QR payload and from the backup code", async () => {
    await fc.assert(
      fc.property(secretArb, (secret) => {
        const { qrPayload, fallbackCode } = cardCodes(secret);
        expect(fallbackCode).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{2}$/);
        expect(parseCardInput(qrPayload)).toEqual(secret);
        expect(parseCardInput(fallbackCode)).toEqual(secret);
        // Typed loosely: lowercase, spaces instead of dashes, surrounding whitespace.
        expect(parseCardInput(`  ${fallbackCode.toLowerCase().replaceAll("-", " ")} `)).toEqual(
          secret,
        );
      }),
    );
  });

  it("accepts Crockford look-alikes and refuses anything else", () => {
    const secret = new Uint8Array(16);
    const code = cardCodes(secret).fallbackCode; // all zeros
    expect(parseCardInput(code.replaceAll("0", "O"))).toEqual(secret);
    const ones = new Uint8Array(16).fill(0x08); // contains 1s in Crockford
    const c1 = cardCodes(ones).fallbackCode;
    expect(parseCardInput(c1.replaceAll("1", "I"))).toEqual(ones);
    expect(parseCardInput(c1.replaceAll("1", "l"))).toEqual(ones);

    expect(parseCardInput("")).toBeNull();
    expect(parseCardInput(code.slice(0, -1))).toBeNull(); // too short
    expect(parseCardInput(`${code}0`)).toBeNull(); // too long
    expect(parseCardInput(code.replace("0", "U"))).toBeNull(); // U is not Crockford
    expect(parseCardInput("saakshi:card:v1:AAAA")).toBeNull(); // wrong length
    expect(parseCardInput("saakshi:card:v1:!!")).toBeNull(); // not base64url
    expect(() => cardCodes(new Uint8Array(15))).toThrow(RangeError);
  });

  it("derives the account reference with the card domain (known answer)", () => {
    const secret = new Uint8Array(16);
    // Computed independently: node -e "crypto.createHash('sha256').update(Buffer.concat([
    //   Buffer.from('saakshi/v1/account\\n'), Buffer.alloc(16)])).digest('base64url')"
    expect(accountRefFromSecret(secret)).toBe("myHYoeBAZNPIp2HqOAe9us37qUjqHkiHNU1A2_nBnwU");
  });
});
