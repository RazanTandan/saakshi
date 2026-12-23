import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatPaisa, groupLakh, parseRupees, toDevanagariDigits } from "../src/lib/money.ts";

describe("money formatting (step 5.1)", () => {
  it("groups in lakhs and crores", () => {
    expect(groupLakh("1")).toBe("1");
    expect(groupLakh("999")).toBe("999");
    expect(groupLakh("1000")).toBe("1,000");
    expect(groupLakh("100000")).toBe("1,00,000");
    expect(groupLakh("12345678")).toBe("1,23,45,678");
  });

  it("formats paisa as rupees in both scripts", () => {
    expect(formatPaisa("10000000")).toBe("Rs 1,00,000.00");
    expect(formatPaisa(10000000n, "ne")).toBe("रु १,००,०००.००");
    expect(formatPaisa("5")).toBe("Rs 0.05");
    expect(formatPaisa(-250050n)).toBe("Rs -2,500.50");
    expect(toDevanagariDigits("2083")).toBe("२०८३");
  });

  it("parses typed amounts without floating point", () => {
    expect(parseRupees("25000")).toBe(2500000n);
    expect(parseRupees("1,00,000.5")).toBe(10000050n);
    expect(parseRupees(" २५,००० ")).toBe(2500000n);
    expect(parseRupees("0.01")).toBe(1n);
    expect(parseRupees("9999999999999999.99")).toBe(10n ** 18n - 1n);
    for (const bad of ["", "0", "-5", "1.234", "1e5", "abc", "12.", "0.00", "99999999999999999"]) {
      expect(parseRupees(bad), bad).toBeNull();
    }
  });

  it("round-trips every amount through format and parse", async () => {
    await fc.assert(
      fc.property(fc.bigInt({ min: 1n, max: 10n ** 18n - 1n }), (paisa) => {
        expect(parseRupees(formatPaisa(paisa).slice(3))).toBe(paisa);
        expect(parseRupees(formatPaisa(paisa, "ne").slice(3))).toBe(paisa);
      }),
    );
  });
});
