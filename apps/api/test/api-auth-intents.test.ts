import { ed25519 } from "@noble/curves/ed25519.js";
import { base64urlnopad } from "@scure/base";
import { beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { entryLeafData } from "@saakshi/shared";
import { b64, leafHash, signedCheckpointFromJson, verifyInclusion } from "@saakshi/tlog";
import { hashPassword, verifyPassword } from "../src/auth/password.ts";
import { buildApi } from "../src/http/app.ts";
import { DrizzleStaffStore } from "../src/staff-store.ts";
import { P } from "@saakshi/witness/test-kit";
import { acct, clock, HASH, network, npr, openNet, resetClock, type Net } from "./kit.ts";

beforeEach(resetClock);

const FAST = { m: 256, t: 1, p: 1 }; // test-only argon2 cost
const ALICE = acct("alice");

async function setup(
  extra: { intentLimitPerKey?: number } = {},
): Promise<{ net: Net; app: FastifyInstance; staff: DrizzleStaffStore }> {
  const net = await openNet();
  await net.seq.tick();
  const staff = new DrizzleStaffStore(net.db.db);
  for (const [id, role, personId] of [
    ["s-teller", "TELLER", "teller1"],
    ["s-manager", "MANAGER", "manager1"],
    ["s-new", "TELLER", "newbie"],
  ] as const) {
    await staff.createStaff({
      id,
      username: id,
      passwordHash: hashPassword(`pw-${id}`, FAST),
      displayName: id,
      role,
      orgId: "COOP",
      branchId: "ktm",
      personId,
    });
  }
  const app = await buildApi({
    sequencer: net.seq,
    staff,
    network: network(),
    clock: () => clock.ms,
    corsOrigins: ["https://regulator.example"],
    ...extra,
  });
  return { net, app, staff };
}

async function login(app: FastifyInstance, user: string, ip = "10.0.0.1") {
  const res = await app.inject({
    method: "POST",
    url: "/v1/auth/login",
    payload: { username: user, password: `pw-${user}` },
    remoteAddress: ip,
  });
  const cookie = String(res.headers["set-cookie"] ?? "").split(";")[0] ?? "";
  return { res, cookie, csrf: res.json<{ csrfToken?: string }>().csrfToken ?? "" };
}

describe("passwords", () => {
  it("hashes with argon2id and verifies; never throws on junk", () => {
    const h = hashPassword("correct horse", FAST);
    expect(h).toMatch(/^\$argon2id\$v=19\$m=256,t=1,p=1\$/);
    expect(verifyPassword("correct horse", h)).toBe(true);
    expect(verifyPassword("wrong", h)).toBe(false);
    expect(verifyPassword("x", "not-a-hash")).toBe(false);
    expect(verifyPassword("x", "$argon2id$v=19$m=256,t=1,p=1$!!!$!!!")).toBe(false);
  });
});

describe("auth (step 4.4)", () => {
  it("logs in with a hardened cookie and answers /me from the session", async () => {
    const { app } = await setup();
    const { res, cookie, csrf } = await login(app, "s-teller");
    expect(res.statusCode).toBe(200);
    const setCookie = String(res.headers["set-cookie"]);
    expect(setCookie).toMatch(
      /^saakshi_sid=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/,
    );
    expect(csrf).toHaveLength(43);
    expect(res.json<{ staff: unknown }>().staff).toMatchObject({
      role: "TELLER",
      keyId: "k_teller1",
      keyStatus: "ACTIVE",
      publicKey: base64urlnopad.encode(ed25519.getPublicKey(P.teller1.sk)),
    });
    const me = await app.inject({ url: "/v1/auth/me", headers: { cookie } });
    expect(me.json()).toMatchObject({
      staff: { id: "s-teller", keyStatus: "ACTIVE" },
      csrfToken: csrf,
    });
    expect((await app.inject({ url: "/v1/auth/me" })).statusCode).toBe(401);
    expect(
      (await app.inject({ url: "/v1/auth/me", headers: { cookie: "saakshi_sid=forged" } }))
        .statusCode,
    ).toBe(401);
  });

  it("gives the same answer for a wrong password and an unknown user", async () => {
    const { app } = await setup();
    const a = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { username: "s-teller", password: "nope" },
    });
    const b = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { username: "ghost", password: "nope" },
    });
    expect(a.statusCode).toBe(401);
    expect(a.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(a.json()).toEqual(b.json());
    const bad = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { username: "" },
    });
    expect(bad.json()).toMatchObject({ status: 400, code: "validation" });
  });

  it("rate-limits logins per IP (5/min) and per username (20/hour)", async () => {
    const { app } = await setup();
    for (let i = 0; i < 5; i++) expect((await login(app, "s-teller")).res.statusCode).toBe(200);
    const refused = (await login(app, "s-teller")).res;
    expect(refused.json()).toMatchObject({ code: "rate-limited" });
    expect(Number(refused.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(Number(refused.headers["retry-after"])).toBeLessThanOrEqual(60);
    clock.ms += 60_000;
    expect((await login(app, "s-teller")).res.statusCode).toBe(200);
    for (let i = 0; i < 14; i++) await login(app, "s-manager", `10.1.0.${String(i)}`);
    for (let i = 0; i < 6; i++) await login(app, "s-manager", `10.2.0.${String(i)}`);
    expect((await login(app, "s-manager", "10.3.0.1")).res.statusCode).toBe(429);
  });

  it("requires the CSRF token on writes, and logout ends the session", async () => {
    const { app } = await setup();
    const { cookie, csrf } = await login(app, "s-teller");
    const noToken = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie },
    });
    expect(noToken.json()).toMatchObject({ status: 403, code: "csrf" });
    const wrong = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie, "x-csrf-token": "x".repeat(43) },
    });
    expect(wrong.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: { cookie, "x-csrf-token": csrf },
    });
    expect(ok.statusCode).toBe(204);
    expect(String(ok.headers["set-cookie"])).toContain("Max-Age=0");
    expect((await app.inject({ url: "/v1/auth/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("expires sessions after 8 idle hours and extends active ones", async () => {
    const { app } = await setup();
    const { cookie } = await login(app, "s-teller");
    clock.ms += 7 * 3600_000;
    expect((await app.inject({ url: "/v1/auth/me", headers: { cookie } })).statusCode).toBe(200);
    clock.ms += 7 * 3600_000; // 14 h after login, 7 h idle
    expect((await app.inject({ url: "/v1/auth/me", headers: { cookie } })).statusCode).toBe(200);
    clock.ms += 8 * 3600_000 + 1;
    expect((await app.inject({ url: "/v1/auth/me", headers: { cookie } })).statusCode).toBe(401);
  });

  it("rate-limits each session to 120 requests a minute", async () => {
    const { app } = await setup();
    const { cookie } = await login(app, "s-teller");
    for (let i = 0; i < 120; i++) await app.inject({ url: "/v1/auth/me", headers: { cookie } });
    expect((await app.inject({ url: "/v1/auth/me", headers: { cookie } })).statusCode).toBe(429);
  });

  it("registers a pending public key for staff without one", async () => {
    const { app } = await setup();
    const { cookie, csrf } = await login(app, "s-new");
    expect((await login(app, "s-new")).res.json<{ staff: unknown }>().staff).toMatchObject({
      keyId: null,
      keyStatus: "NONE",
    });
    const post = (c: string, t: string, publicKey: unknown) =>
      app.inject({
        method: "POST",
        url: "/v1/staff/me/key",
        headers: { cookie: c, "x-csrf-token": t },
        payload: { publicKey },
      });
    expect((await post(cookie, csrf, "short")).statusCode).toBe(400);
    expect((await post(cookie, csrf, "A".repeat(43))).statusCode).toBe(202);
    expect((await app.inject({ url: "/v1/auth/me", headers: { cookie } })).json()).toMatchObject({
      staff: { keyStatus: "PENDING" },
    });
    const teller = await login(app, "s-teller");
    expect((await post(teller.cookie, teller.csrf, "A".repeat(43))).json()).toMatchObject({
      code: "conflict",
    });
  });

  it("lists staff key status for managers; a key that reached the log is never pending again (step 7.1)", async () => {
    const { net, app } = await setup();
    const teller = await login(app, "s-teller");
    expect(
      (await app.inject({ url: "/v1/staff", headers: { cookie: teller.cookie } })).statusCode,
    ).toBe(403);
    let manager = await login(app, "s-manager");
    const list = async () =>
      (await app.inject({ url: "/v1/staff", headers: { cookie: manager.cookie } })).json<{
        items: {
          username: string;
          keyStatus: string;
          keyId: string | null;
          publicKey: string | null;
        }[];
      }>().items;
    const of = async (username: string) => (await list()).find((s) => s.username === username);
    expect((await list()).map((s) => s.username)).toEqual(["s-manager", "s-new", "s-teller"]);
    expect(await of("s-teller")).toMatchObject({ keyStatus: "ACTIVE", keyId: P.teller1.keyId });
    expect(await of("s-new")).toMatchObject({ keyStatus: "NONE", publicKey: null });

    // The newcomer enrols; governance adds the key; it is later revoked (lost laptop).
    const sk = ed25519.utils.randomSecretKey();
    const publicKey = base64urlnopad.encode(ed25519.getPublicKey(sk));
    const newbie = await login(app, "s-new");
    await app.inject({
      method: "POST",
      url: "/v1/staff/me/key",
      headers: { cookie: newbie.cookie, "x-csrf-token": newbie.csrf },
      payload: { publicKey },
    });
    expect(await of("s-new")).toMatchObject({ keyStatus: "PENDING", publicKey });

    const run = async (action: Record<string, unknown>, wait = 0) => {
      const p = await net.submit("manager1", "PROPOSE", { action });
      const proposalSeq = p.body["seq"];
      expect(p.status).toBe(202);
      expect((await net.submit("govAud", "APPROVE", { proposalSeq })).status).toBe(202);
      expect((await net.submit("govFed", "APPROVE", { proposalSeq })).status).toBe(202);
      await net.seq.tick();
      clock.ms += wait;
      expect((await net.submit("manager1", "EXECUTE", { proposalSeq })).status).toBe(202);
      await net.seq.tick();
    };
    const add = {
      type: "GOV_ADD_KEY",
      keyId: "k_newbie",
      publicKey,
      role: "TELLER",
      personId: "newbie",
      orgId: "COOP",
      branchId: "ktm",
    };
    await run(add, 86_400_000);
    manager = await login(app, "s-manager"); // the old session idled out during the time-lock
    expect(await of("s-new")).toMatchObject({ keyStatus: "ACTIVE", keyId: "k_newbie", publicKey });
    await run({ type: "GOV_REVOKE_KEY", keyId: "k_newbie", reasonCode: "KEY_COMPROMISED" });
    expect(await of("s-new")).toMatchObject({ keyStatus: "NONE", keyId: null, publicKey: null });
  });

  it("serves public config, health and security headers", async () => {
    const { app } = await setup();
    const cfg = await app.inject({ url: "/v1/config" });
    expect(cfg.json()).toMatchObject({ logId: "saakshi-test", quorum: 2, demoMode: false });
    expect(cfg.json<{ policy: { maxSignLagSec: number } }>().policy.maxSignLagSec).toBe(600);
    expect(cfg.headers["x-content-type-options"]).toBe("nosniff");
    expect(cfg.headers["content-security-policy"]).toContain("default-src 'none'");
    expect((await app.inject({ url: "/v1/health/live" })).json()).toEqual({ ok: true });
    expect((await app.inject({ url: "/v1/health/ready" })).json()).toMatchObject({
      db: true,
      mode: "normal",
      committedSize: 1,
    });
    expect((await app.inject({ url: "/v1/nope" })).json()).toMatchObject({
      status: 404,
      code: "not-found",
    });
  });

  it("refuses every demo route on a server that is not the demo (ADR-0017)", async () => {
    const { app } = await setup();
    for (const [method, url] of [
      ["GET", "/v1/demo"],
      ["POST", "/v1/demo/login"],
      ["POST", "/v1/demo/reset"],
    ] as const) {
      const res = await app.inject({
        method,
        url,
        headers: { authorization: "Bearer anything" },
        ...(method === "POST" ? { payload: { persona: "teller1" } } : {}),
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: "demo-only" });
    }
  });
});

describe("intents (step 4.4)", () => {
  const openProposal = (net: Net) =>
    net.entry("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
    });

  it("accepts signed entries without a session; status turns committed with a verifying proof", async () => {
    const { net, app } = await setup();
    const e = openProposal(net);
    const payload = { signed: e.signed, sig: e.sig };
    const res = await app.inject({ method: "POST", url: "/v1/intents", payload });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ intentId: e.signed.intentId, status: "pending", seq: 1 });
    expect((await app.inject({ method: "POST", url: "/v1/intents", payload })).statusCode).toBe(
      200,
    );

    const url = `/v1/intents/${e.signed.intentId}`;
    expect((await app.inject({ url })).json()).toMatchObject({ status: "pending", seq: 1 });
    await net.seq.tick();
    const done = (await app.inject({ url })).json<{
      committedCheckpoint: unknown;
      inclusionProof: string[];
    }>();
    const cp = signedCheckpointFromJson(done.committedCheckpoint);
    expect(cp.cosignatures.length).toBeGreaterThanOrEqual(2);
    const leaf = leafHash(entryLeafData({ ...e, seq: 1 }));
    expect(
      verifyInclusion(
        leaf,
        1,
        cp.treeSize,
        done.inclusionProof.map((p) => b64.decode(p)),
        cp.rootHash,
      ),
    ).toBe(true);
    expect((await app.inject({ url: "/v1/intents/unknown" })).statusCode).toBe(404);
  });

  it("returns rules rejections as problem+json with the rules code", async () => {
    const { net, app } = await setup();
    const bad = net.entry("teller1", "WITHDRAWAL", { accountRef: ALICE, amountPaisa: npr(1) });
    const res = await app.inject({
      method: "POST",
      url: "/v1/intents",
      payload: { signed: bad.signed, sig: bad.sig },
    });
    expect(res.statusCode).toBe(422);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.json()).toEqual({
      type: "/problems/account-not-open",
      title: "account not open",
      status: 422,
      code: "account-not-open",
      intentId: bad.signed.intentId,
    });
    expect(
      (await app.inject({ method: "POST", url: "/v1/intents", payload: { x: 1 } })).json(),
    ).toMatchObject({ code: "validation" });
    const dry = openProposal(net);
    const dr = await app.inject({
      method: "POST",
      url: "/v1/intents?dryRun=true",
      payload: { signed: dry.signed, sig: dry.sig },
    });
    expect(dr.json()).toMatchObject({ status: "valid" });
    expect(net.seq.size).toBe(1);
  });

  it("reports intents rejected after acceptance", async () => {
    const { net, app } = await setup();
    const stale = openProposal(net);
    await app.inject({
      method: "POST",
      url: "/v1/intents",
      payload: { signed: stale.signed, sig: stale.sig },
    });
    clock.ms += 601_000; // stale by the time it is sealed
    await net.seq.tick();
    expect(
      (await app.inject({ url: `/v1/intents/${stale.signed.intentId}` })).json(),
    ).toMatchObject({
      status: "rejected",
      rejectCode: "stale-or-future",
    });
  });

  it("warns when witness quorum is unavailable", async () => {
    const { net, app } = await setup();
    net.clients.auditor.down = true;
    net.clients.federation.down = true;
    const first = openProposal(net);
    await app.inject({
      method: "POST",
      url: "/v1/intents",
      payload: { signed: first.signed, sig: first.sig },
    });
    await net.seq.tick(); // marks the two witnesses unreachable
    const next = net.entry("manager1", "APPROVE", { proposalSeq: 1 });
    const r = await app.inject({
      method: "POST",
      url: "/v1/intents",
      payload: { signed: next.signed, sig: next.sig },
    });
    expect(r.json()).toMatchObject({ status: "pending", warning: "witness-quorum-unavailable" });
  });

  it("allows CORS only from configured witness origins", async () => {
    const { app } = await setup();
    const pre = await app.inject({
      method: "OPTIONS",
      url: "/v1/intents",
      headers: { origin: "https://regulator.example" },
    });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("https://regulator.example");
    const evil = await app.inject({
      method: "OPTIONS",
      url: "/v1/intents",
      headers: { origin: "https://evil.example" },
    });
    expect(evil.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("rate-limits intents per key", async () => {
    const { net, app } = await setup();
    let last = 0;
    for (let i = 0; i < 121; i++) {
      const e = openProposal(net);
      last = (
        await app.inject({
          method: "POST",
          url: "/v1/intents?dryRun=true",
          payload: { signed: e.signed, sig: e.sig },
        })
      ).statusCode;
    }
    expect(last).toBe(429);
  });

  it("takes a configured per-key intent limit and says when to retry", async () => {
    const { net, app } = await setup({ intentLimitPerKey: 3 });
    const send = async () => {
      const e = openProposal(net);
      return app.inject({
        method: "POST",
        url: "/v1/intents?dryRun=true",
        payload: { signed: e.signed, sig: e.sig },
      });
    };
    for (let i = 0; i < 3; i++) expect((await send()).statusCode).toBe(200);
    const r = await send();
    expect(r.statusCode).toBe(429);
    expect(r.headers["retry-after"]).toBe("60");
  });

  it("refuses writes in read-only mode with a problem", async () => {
    const { net, app } = await setup();
    for (const c of [net.clients.regulator, net.clients.auditor]) {
      c.override = () => ({ status: 409, body: { error: "inconsistent-tree" } });
    }
    const e = openProposal(net);
    await app.inject({
      method: "POST",
      url: "/v1/intents",
      payload: { signed: e.signed, sig: e.sig },
    });
    await net.seq.tick();
    const e2 = openProposal(net);
    const r = await app.inject({
      method: "POST",
      url: "/v1/intents",
      payload: { signed: e2.signed, sig: e2.sig },
    });
    expect(r.json()).toMatchObject({ status: 503, code: "read-only-mode" });
  });
});
