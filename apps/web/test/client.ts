/** A fetch bound to the test server with its own cookie jar: one per simulated browser. */
import { inject } from "vitest";

export function serverFetch(
  base: string = inject("apiBase"),
): typeof fetch & { clearCookies(): void } {
  let cookie: string | null = null;
  const f = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path =
      typeof input === "string" ? input : input instanceof URL ? input.pathname : input.url;
    const headers = new Headers(init.headers);
    if (cookie !== null) headers.set("cookie", cookie);
    const res = await fetch(`${base}${path}`, { ...init, headers });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie !== null) {
      const pair = setCookie.split(";")[0] ?? "";
      cookie = pair.endsWith("=") ? null : pair;
    }
    return res;
  }) as typeof fetch & { clearCookies(): void };
  f.clearCookies = () => {
    cookie = null;
  };
  return f;
}

export const staffOf = (role: string) => {
  const s = inject("staff").find((x) => x.role === role);
  if (s === undefined) throw new Error(`no ${role} in the test network`);
  return s;
};

export const keyFileOf = (personId: string): string => {
  const f = inject("keyFiles")[personId];
  if (f === undefined) throw new Error(`no key file for ${personId}`);
  return f;
};
