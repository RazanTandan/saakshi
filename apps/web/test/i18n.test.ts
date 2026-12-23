import { describe, expect, it } from "vitest";
import { REJECTION_CODES } from "@saakshi/rules";
import { en } from "../src/i18n/en.ts";
import { createI18n } from "../src/i18n/index.ts";
import { ne } from "../src/i18n/ne.ts";

/** Every leaf path, e.g. "login.title". */
function leaves(obj: object, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix === "" ? k : `${prefix}.${k}`;
    if (typeof v === "string") out.set(path, v);
    else for (const [p, s] of leaves(v as object, path)) out.set(p, s);
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe("i18n (step 5.1)", () => {
  const enLeaves = leaves(en);
  const neLeaves = leaves(ne);

  it("has exactly the same keys in English and Nepali, none empty", () => {
    expect([...neLeaves.keys()].sort()).toEqual([...enLeaves.keys()].sort());
    for (const [path, text] of neLeaves) expect(text.trim(), path).not.toBe("");
  });

  it("uses the same placeholders in both languages", () => {
    for (const [path, text] of enLeaves) {
      expect(placeholders(neLeaves.get(path) ?? ""), path).toEqual(placeholders(text));
    }
  });

  it("writes the Nepali strings in Devanagari", () => {
    const latinOnly = [...neLeaves].filter(
      ([path, text]) => !/[\u0900-\u097F]/.test(text) && path !== "common.otherLanguage",
    );
    expect(latinOnly).toEqual([]);
  });

  it("explains every rule rejection code in both languages", () => {
    for (const code of REJECTION_CODES) {
      expect(enLeaves.has(`rejection.${code}`), code).toBe(true);
    }
  });

  it("interpolates and pluralises", async () => {
    const i18n = await createI18n("en");
    expect(i18n.t("home.pendingApprovals", { count: 1 })).toBe(
      "1 proposal waits for your approval.",
    );
    expect(i18n.t("home.pendingApprovals", { count: 3 })).toBe(
      "3 proposals wait for your approval.",
    );
    await i18n.changeLanguage("ne");
    expect(i18n.t("home.pendingApprovals", { count: 3 })).toBe("3 प्रस्तावहरू तपाईंको स्वीकृति कुर्दैछन्।");
  });
});
