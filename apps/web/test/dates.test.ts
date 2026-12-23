import { describe, expect, it } from "vitest";
import { formatAd, formatBs, formatDateTime, nepalIsoDate, toBs } from "../src/lib/dates.ts";

describe("dates (step 5.1)", () => {
  it("converts Nepali New Year dates to 1 Baisakh", () => {
    // 1 Baisakh 2080, 2081 and 2082 BS fell on 14 Apr 2023, 13 Apr 2024 and 14 Apr 2025.
    expect(toBs(new Date("2023-04-14T06:00:00Z"))).toEqual({ year: 2080, month: 1, day: 1 });
    expect(toBs(new Date("2024-04-13T06:00:00Z"))).toEqual({ year: 2081, month: 1, day: 1 });
    expect(toBs(new Date("2025-04-14T06:00:00Z"))).toEqual({ year: 2082, month: 1, day: 1 });
  });

  it("uses the Nepal calendar day, not UTC", () => {
    // 20:00 UTC on 13 Apr 2024 is already 01:45 on 14 Apr in Kathmandu.
    expect(nepalIsoDate(new Date("2024-04-13T20:00:00Z"))).toBe("2024-04-14");
    expect(toBs(new Date("2024-04-12T18:30:00Z"))).toEqual({ year: 2081, month: 1, day: 1 });
  });

  it("formats AD and BS in both languages", () => {
    const t = new Date("2024-04-13T08:20:00Z");
    expect(formatAd(t, "en")).toBe("13 Apr 2024, 14:05");
    expect(formatBs(t, "en")).toBe("1 Baisakh 2081");
    expect(formatBs(t, "ne")).toBe("१ बैशाख २०८१");
    expect(formatDateTime(t.toISOString(), "en")).toBe("13 Apr 2024, 14:05 (1 Baisakh 2081)");
    expect(formatAd(t, "ne")).toContain("२०२४");
  });

  it("falls back to AD only outside the BS table", () => {
    const far = new Date("2040-01-01T00:00:00Z");
    expect(toBs(far)).toBeNull();
    expect(formatDateTime(far, "en")).toBe(formatAd(far, "en"));
  });
});
