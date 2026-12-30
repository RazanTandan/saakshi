/** Spec 03 §9: per-IP read limits, and the operator token on a standalone witness's dashboard. */
import Fastify from "fastify";
import { beforeEach, describe, expect, it } from "vitest";
import { bearerMatches, ReadLimiter } from "../src/access.ts";
import { buildWitnessApp } from "../src/app.ts";
import { witnessPlugin } from "../src/plugin.ts";
import { clock, openWitness, T0 } from "./kit.ts";

const TOKEN = "t".repeat(43);
const DASHBOARD = ["/v1/summary", "/v1/proposals", "/v1/alerts"];

beforeEach(() => {
  clock.ms = T0;
});

describe("read limit", () => {
  it("refuses an IP's reads over the limit until its minute ends, and nobody else's", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness, false, {
      readLimitPerIp: 3,
      clock: () => clock.ms,
      trustProxyHops: 1,
    });
    const read = (ip: string, url = "/v1/network", method: "GET" | "HEAD" = "GET") =>
      app.inject({ method, url, headers: { "x-forwarded-for": ip } });
    expect((await read("10.0.0.1")).statusCode).toBe(200);
    expect((await read("10.0.0.1", "/v1/network", "HEAD")).statusCode).toBe(200);
    expect((await read("10.0.0.1", "/v1/entries?limit=1")).statusCode).toBe(200);
    clock.ms += 20_000;
    const refused = await read("10.0.0.1");
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: "rate-limited" });
    expect(refused.headers["retry-after"]).toBe("40");
    expect(refused.headers["access-control-allow-origin"]).toBe("*");
    expect((await read("10.0.0.1", "/v1/network", "HEAD")).statusCode).toBe(429);
    expect((await read("10.0.0.2")).statusCode).toBe(200);
    clock.ms += 40_000;
    expect((await read("10.0.0.1")).statusCode).toBe(200);
  });

  it("never limits what the sequencer, the peers and the host poll, nor vetoes", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness, false, { readLimitPerIp: 1 });
    await app.inject({ url: "/v1/network" });
    expect((await app.inject({ url: "/v1/network" })).statusCode).toBe(429);
    for (const url of ["/v1/state", "/v1/checkpoint", "/v1/health/live", "/v1/health/ready"]) {
      for (let i = 0; i < 3; i++) expect((await app.inject({ url })).statusCode).not.toBe(429);
    }
    const veto = await app.inject({ method: "POST", url: "/v1/vetoes", payload: {} });
    expect(veto.statusCode).not.toBe(429);
  });

  it("ignores X-Forwarded-For unless a proxy is configured", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness, false, { readLimitPerIp: 1 });
    const from = (ip: string) =>
      app.inject({ url: "/v1/network", headers: { "x-forwarded-for": ip } });
    expect((await from("10.0.0.1")).statusCode).toBe(200);
    expect((await from("10.0.0.2")).statusCode).toBe(429);
  });

  it("works under a prefix, each witness counting for itself", async () => {
    const app = Fastify();
    for (const id of ["regulator", "auditor"] as const) {
      const { witness } = await openWitness(id);
      await app.register(witnessPlugin, { witness, prefix: `/w/${id}`, readLimitPerIp: 1 });
    }
    expect((await app.inject({ url: "/w/regulator/v1/summary" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/w/regulator/v1/summary" })).statusCode).toBe(429);
    expect((await app.inject({ url: "/w/auditor/v1/summary" })).statusCode).toBe(200);
  });

  it("forgets old windows once it tracks many addresses", () => {
    let now = 0;
    const l = new ReadLimiter(1, () => now);
    for (let i = 0; i <= 10_000; i++) l.hit(`ip${String(i)}`);
    expect(l.hit("ip0")).toBe(60);
    now = 60_000;
    expect(l.hit("fresh")).toBeNull();
    expect((l as unknown as { hits: Map<string, unknown> }).hits.size).toBe(1);
  });
});

describe("operator token", () => {
  it("guards only the dashboard endpoints, and says so in /v1/network", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness, false, { operatorToken: { token: TOKEN } });
    expect((await app.inject({ url: "/v1/network" })).json()).toMatchObject({
      operatorTokenRequired: true,
    });
    for (const url of DASHBOARD) {
      for (const path of [url, `${url}?status=OPEN`]) {
        expect((await app.inject({ url: path })).statusCode).toBe(401);
      }
      const none = await app.inject({ url });
      expect(none.statusCode).toBe(401);
      expect(none.headers["www-authenticate"]).toBe("Bearer");
      const authorization = `Bearer ${TOKEN}`;
      expect((await app.inject({ url, headers: { authorization } })).statusCode).toBe(200);
      expect(
        (await app.inject({ url, headers: { authorization: `${authorization}x` } })).statusCode,
      ).toBe(401);
      expect((await app.inject({ method: "HEAD", url })).statusCode).toBe(401);
    }
    // Encoding a letter reaches the same route, and the same guard.
    expect((await app.inject({ url: "/v1/%73ummary" })).statusCode).toBe(401);
  });

  it("closes the dashboard when a standalone witness has no token", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness, false, { operatorToken: null });
    for (const url of DASHBOARD) {
      const headers = { authorization: "Bearer null" };
      expect((await app.inject({ url, headers })).statusCode).toBe(401);
    }
  });

  it("does not limit the operator, but does limit guesses", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness, false, {
      operatorToken: { token: TOKEN },
      readLimitPerIp: 2,
    });
    const summary = async (token: string) =>
      (await app.inject({ url: "/v1/summary", headers: { authorization: `Bearer ${token}` } }))
        .statusCode;
    for (let i = 0; i < 5; i++) expect(await summary(TOKEN)).toBe(200);
    expect([await summary("a"), await summary("b"), await summary("c")]).toEqual([401, 401, 429]);
    expect(await summary(TOKEN)).toBe(200);
  });

  it("reads the Bearer scheme strictly", () => {
    expect(bearerMatches(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(bearerMatches(`bearer ${TOKEN}`, TOKEN)).toBe(true); // RFC 9110: case-insensitive
    for (const h of [undefined, "", TOKEN, `Basic ${TOKEN}`, `Bearer ${TOKEN} x`]) {
      expect(bearerMatches(h, TOKEN)).toBe(false);
    }
  });
});
