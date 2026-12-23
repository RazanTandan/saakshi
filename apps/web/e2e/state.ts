/** Shared by the e2e global setup and the tests: the port, the network's staff, the UI strings. */
import { readFileSync } from "node:fs";
import { en } from "../src/i18n/en.ts";
import { ne } from "../src/i18n/ne.ts";
import type { Locale } from "../src/lib/money.ts";

export const E2E_PORT = Number(process.env["E2E_PORT"] ?? "4319");

interface State {
  staff: { username: string; password: string; role: string }[];
  keyFiles: Record<string, string>;
}

let cached: State | undefined;
function state(): State {
  if (cached === undefined) {
    const file = process.env["SAAKSHI_E2E_STATE"];
    if (file === undefined) throw new Error("SAAKSHI_E2E_STATE unset: run through playwright");
    cached = JSON.parse(readFileSync(file, "utf8")) as State;
  }
  return cached;
}

export function passwordOf(username: string): string {
  const s = state().staff.find((x) => x.username === username);
  if (s === undefined) throw new Error(`unknown staff ${username}`);
  return s.password;
}

export function keyFileOf(username: string): string {
  const k = state().keyFiles[username];
  if (k === undefined) throw new Error(`no key file for ${username}`);
  return k;
}

/** The app's own translation of a key, so the Nepali run checks the Nepali UI. */
export function messages(locale: Locale) {
  const table = locale === "ne" ? ne : en;
  return (key: string, vars: Record<string, string | number> = {}): string => {
    let node: unknown = table;
    for (const part of key.split(".")) node = (node as Record<string, unknown>)[part];
    if (typeof node !== "string") throw new Error(`no message ${key}`);
    return node.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars[name] ?? `{{${name}}}`));
  };
}
