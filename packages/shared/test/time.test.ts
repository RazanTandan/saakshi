import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { isInstant, parseInstant } from "../src/index.ts";

describe("parseInstant", () => {
  it("agrees with Date for every instant in 1900-2999", async () => {
    await fc.assert(
      fc.property(
        fc.date({
          min: new Date("1900-01-01T00:00:00.000Z"),
          max: new Date("2999-12-31T23:59:59.999Z"),
          noInvalidDate: true,
        }),
        (d) => {
          expect(parseInstant(d.toISOString())).toBe(d.getTime());
        },
      ),
      { numRuns: 5000 },
    );
  });

  it("handles the epoch and leap days", () => {
    expect(parseInstant("1970-01-01T00:00:00.000Z")).toBe(0);
    expect(parseInstant("2000-02-29T12:00:00.000Z")).toBe(Date.parse("2000-02-29T12:00:00.000Z"));
    expect(parseInstant("1969-12-31T23:59:59.999Z")).toBe(-1);
  });

  const invalid = [
    "2023-02-29T00:00:00.000Z",
    "1900-02-29T00:00:00.000Z",
    "2026-13-01T00:00:00.000Z",
    "2026-00-10T00:00:00.000Z",
    "2026-04-31T00:00:00.000Z",
    "2026-01-01T24:00:00.000Z",
    "2026-01-01T00:60:00.000Z",
    "2026-01-01T00:00:60.000Z",
    "2026-01-01T00:00:00Z",
    "2026-01-01T00:00:00.000+05:45",
    "2026-01-01 00:00:00.000Z",
    " 2026-01-01T00:00:00.000Z",
    "",
  ];
  it.each(invalid)("rejects %j", (text) => {
    expect(parseInstant(text)).toBeNull();
    expect(isInstant(text)).toBe(false);
  });
});
