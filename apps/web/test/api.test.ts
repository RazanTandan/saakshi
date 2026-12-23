import { describe, expect, it, vi } from "vitest";
import { Api, ApiError, OfflineError } from "../src/lib/api.ts";

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers }),
  );
}

describe("api client (step 5.1)", () => {
  it("sends the CSRF token on writes only", async () => {
    const f = fakeFetch(200, { ok: true });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    api.setCsrf("tok");
    await api.get("/v1/x");
    await api.post("/v1/y", { a: 1 });
    const getHeaders = f.mock.calls[0]?.[1]?.headers as Record<string, string>;
    const postInit = f.mock.calls[1]?.[1];
    expect(getHeaders["x-csrf-token"]).toBeUndefined();
    expect((postInit?.headers as Record<string, string>)["x-csrf-token"]).toBe("tok");
    expect(postInit?.body).toBe('{"a":1}');
  });

  it("turns problems into ApiError and reports 401s", async () => {
    const onUnauthenticated = vi.fn();
    const api = new Api({
      fetch: fakeFetch(
        429,
        { code: "rate-limited", detail: "slow down" },
        {
          "retry-after": "7",
        },
      ) as unknown as typeof fetch,
      onUnauthenticated,
    });
    const err = await api.get("/v1/x").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 429, code: "rate-limited", detail: "slow down" });
    expect((err as ApiError).body["retryAfter"]).toBe("7");
    expect(onUnauthenticated).not.toHaveBeenCalled();

    const api401 = new Api({
      fetch: fakeFetch(401, { code: "unauthenticated" }) as unknown as typeof fetch,
      onUnauthenticated,
    });
    await expect(api401.get("/v1/auth/me")).rejects.toMatchObject({ code: "unauthenticated" });
    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });

  it("handles empty, non-JSON and failed responses", async () => {
    await expect(
      new Api({ fetch: fakeFetch(204, undefined) as unknown as typeof fetch }).post("/v1/logout"),
    ).resolves.toBeUndefined();
    const html = vi.fn(async () => new Response("<h1>Bad gateway</h1>", { status: 502 }));
    await expect(
      new Api({ fetch: html as unknown as typeof fetch }).get("/x"),
    ).rejects.toMatchObject({
      status: 502,
      code: "http-502",
      detail: "<h1>Bad gateway</h1>",
    });
    const down = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(
      new Api({ fetch: down as unknown as typeof fetch }).get("/x"),
    ).rejects.toBeInstanceOf(OfflineError);
  });
});
