import { Writable } from "node:stream";
import { beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { base64, base64urlnopad } from "@scure/base";
import { hashPassword } from "../src/auth/password.ts";
import { buildApi, LOG_REDACT } from "../src/http/app.ts";
import { DrizzleMembersStore } from "../src/members-store.ts";
import { accountRefFromSecret } from "@saakshi/shared";
import {
  checkPiiKeys,
  decrypt,
  encrypt,
  kycTypeMatches,
  newCard,
  type PiiKeys,
} from "../src/pii.ts";
import { DrizzleStaffStore } from "../src/staff-store.ts";
import { clock, network, openNet, resetClock, type Net } from "./kit.ts";

beforeEach(resetClock);

const PII: PiiKeys = { encKey: new Uint8Array(32).fill(1), hmacKey: new Uint8Array(32).fill(2) };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const KYC = { mime: "image/png", dataBase64: base64.encode(PNG) };
const RAM = {
  fullName: "Ram Bahadur Thapa",
  fullNameNe: "राम बहादुर थापा",
  nid: "123-456-789",
  phone: "+977 9800000001",
  address: "Kathmandu",
  dob: "1980-04-14",
  kyc: KYC,
};

interface Ctx {
  net: Net;
  app: FastifyInstance;
  logs: string[];
  as: (user: string) => Promise<{ cookie: string; csrf: string }>;
}

async function setup(): Promise<Ctx> {
  const net = await openNet();
  await net.seq.tick();
  const staff = new DrizzleStaffStore(net.db.db);
  for (const [id, role] of [
    ["teller", "TELLER"],
    ["manager", "MANAGER"],
    ["board", "BOARD"],
  ] as const) {
    await staff.createStaff({
      id,
      username: id,
      passwordHash: hashPassword(`pw-${id}`, { m: 256, t: 1, p: 1 }),
      displayName: id,
      role,
      orgId: "COOP",
      branchId: "ktm",
      personId: `${id}1`,
    });
  }
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      logs.push(chunk.toString());
      cb();
    },
  });
  const app = await buildApi({
    sequencer: net.seq,
    staff,
    network: network(),
    clock: () => clock.ms,
    members: new DrizzleMembersStore(net.db.db),
    pii: PII,
    logger: { level: "info", stream, redact: LOG_REDACT },
  });
  const sessions = new Map<string, { cookie: string; csrf: string }>();
  const as = async (user: string) => {
    const known = sessions.get(user);
    if (known !== undefined) return known;
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { username: user, password: `pw-${user}` },
    });
    const session = {
      cookie: String(res.headers["set-cookie"]).split(";")[0] ?? "",
      csrf: res.json<{ csrfToken: string }>().csrfToken,
    };
    sessions.set(user, session);
    return session;
  };
  return { net, app, logs, as };
}

async function create(ctx: Ctx, user: string, payload: Record<string, unknown>) {
  const { cookie, csrf } = await ctx.as(user);
  return ctx.app.inject({
    method: "POST",
    url: "/v1/members",
    headers: { cookie, "x-csrf-token": csrf },
    payload,
  });
}

describe("PII primitives", () => {
  it("encrypts with AES-256-GCM: fresh nonce each time, tampering detected", () => {
    const a = encrypt(PII, new TextEncoder().encode("secret"));
    const b = encrypt(PII, new TextEncoder().encode("secret"));
    expect(a).not.toEqual(b);
    expect(new TextDecoder().decode(decrypt(PII, a))).toBe("secret");
    const bad = a.slice();
    bad[14] = (bad[14] ?? 0) ^ 1;
    expect(() => decrypt(PII, bad)).toThrow();
    expect(() => decrypt(PII, new Uint8Array(5))).toThrow();
    expect(() => {
      checkPiiKeys({ encKey: new Uint8Array(16), hmacKey: new Uint8Array(32) });
    }).toThrow();
  });

  it("makes cards whose secret derives the accountRef (Spec 03 §6)", () => {
    const card = newCard();
    const secret = base64urlnopad.decode(card.qrPayload.replace("saakshi:card:v1:", ""));
    expect(secret).toHaveLength(16);
    expect(card.accountRef).toBe(accountRefFromSecret(secret));
    expect(card.accountRef).toHaveLength(43);
    expect(card.fallbackCode).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){6}[0-9A-HJKMNP-TV-Z]{2}$/);
    expect(newCard().accountRef).not.toBe(card.accountRef);
  });

  it("checks KYC files by their first bytes, not just the declared type", () => {
    expect(kycTypeMatches("image/png", PNG)).toBe(true);
    expect(kycTypeMatches("application/pdf", PNG)).toBe(false);
    expect(kycTypeMatches("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0]))).toBe(true);
    expect(kycTypeMatches("text/html", PNG)).toBe(false);
  });
});

describe("members (step 4.5)", () => {
  it("onboards a member: card returned once, only accountRef stored, PII encrypted", async () => {
    const ctx = await setup();
    const res = await create(ctx, "teller", RAM);
    expect(res.statusCode).toBe(201);
    const body = res.json<{
      memberId: string;
      memberNo: string;
      accountRef: string;
      kycDocHash: string;
      card: { qrPayload: string };
    }>();
    expect(body).toMatchObject({ memberNo: "M-000001", status: "PENDING" });
    const secret = body.card.qrPayload.replace("saakshi:card:v1:", "");
    expect(accountRefFromSecret(base64urlnopad.decode(secret))).toBe(body.accountRef);

    // Nothing in the database contains the card secret or the plaintext NID/phone.
    const dump =
      JSON.stringify((await ctx.net.db.pg.query("select * from members")).rows) +
      JSON.stringify((await ctx.net.db.pg.query("select * from kyc_files")).rows);
    for (const needle of [secret, "123456789", "123-456-789", "9800000001"])
      expect(dump).not.toContain(needle);

    // The detail view masks the NID and never shows the card again.
    const { cookie } = await ctx.as("board");
    const detail = await ctx.app.inject({
      url: `/v1/members/${body.memberId}`,
      headers: { cookie },
    });
    expect(detail.json()).toMatchObject({
      memberNo: "M-000001",
      nidMasked: "*****6789",
      phone: "+977 9800000001",
      fullNameNe: "राम बहादुर थापा",
    });
    expect(detail.body).not.toContain(secret);
    expect(detail.body).not.toContain("qrPayload");
  });

  it("enforces one member per NID, whatever the formatting", async () => {
    const ctx = await setup();
    expect((await create(ctx, "teller", RAM)).statusCode).toBe(201);
    const dup = await create(ctx, "manager", {
      ...RAM,
      fullName: "Someone Else",
      nid: "123 456 789",
    });
    expect(dup.json()).toMatchObject({ status: 409, code: "conflict" });
    expect((await create(ctx, "manager", { ...RAM, nid: "987654321" })).json()).toMatchObject({
      memberNo: "M-000002",
    });
  });

  it("validates input and KYC files", async () => {
    const ctx = await setup();
    const cases: Record<string, unknown>[] = [
      { ...RAM, nid: "x" },
      { ...RAM, fullName: "" },
      { ...RAM, dob: "14/04/1980" },
      { ...RAM, extra: 1 },
      { ...RAM, kyc: { mime: "application/pdf", dataBase64: KYC.dataBase64 } },
      { ...RAM, kyc: { mime: "image/png", dataBase64: "!!!!" } },
      { ...RAM, kyc: { mime: "text/html", dataBase64: KYC.dataBase64 } },
    ];
    for (const payload of cases) {
      expect(
        (await create(ctx, "teller", payload)).json(),
        JSON.stringify(payload).slice(0, 80),
      ).toMatchObject({ status: 400 });
    }
  });

  it("applies roles: board cannot onboard; tellers cannot declare related parties", async () => {
    const ctx = await setup();
    expect((await create(ctx, "board", RAM)).statusCode).toBe(403);
    expect(
      (await ctx.app.inject({ method: "POST", url: "/v1/members", payload: RAM })).statusCode,
    ).toBe(401);
    const id = (await create(ctx, "teller", RAM)).json<{ memberId: string }>().memberId;
    const rp = async (user: string, payload: unknown, memberId = id) => {
      const { cookie, csrf } = await ctx.as(user);
      return ctx.app.inject({
        method: "POST",
        url: `/v1/members/${memberId}/related-parties`,
        headers: { cookie, "x-csrf-token": csrf },
        payload: payload as Record<string, unknown>,
      });
    };
    expect(
      (await rp("teller", { insiderStaffId: "manager", relationship: "SPOUSE" })).statusCode,
    ).toBe(403);
    expect(
      (await rp("manager", { insiderStaffId: "manager", relationship: "COUSIN" })).statusCode,
    ).toBe(400);
    expect(
      (await rp("manager", { insiderStaffId: "ghost", relationship: "SPOUSE" })).statusCode,
    ).toBe(404);
    expect(
      (await rp("manager", { insiderStaffId: "board", relationship: "SPOUSE" }, "nobody"))
        .statusCode,
    ).toBe(404);
    expect(
      (await rp("board", { insiderStaffId: "manager", relationship: "SPOUSE" })).statusCode,
    ).toBe(201);
    const { cookie } = await ctx.as("teller");
    const detail = await ctx.app.inject({ url: `/v1/members/${id}`, headers: { cookie } });
    expect(detail.json<{ relatedParties: unknown[] }>().relatedParties).toMatchObject([
      { insiderStaffId: "manager", relationship: "SPOUSE" },
    ]);
  });

  it("searches by name (either script) or member number, and logs every PII access", async () => {
    const ctx = await setup();
    const id = (await create(ctx, "teller", RAM)).json<{ memberId: string }>().memberId;
    await create(ctx, "teller", {
      ...RAM,
      fullName: "Sita Sharma",
      fullNameNe: "सीता शर्मा",
      nid: "555555555",
    });
    const { cookie } = await ctx.as("board");
    const search = async (q: string) =>
      (
        await ctx.app.inject({ url: `/v1/members?q=${encodeURIComponent(q)}`, headers: { cookie } })
      ).json<{ items: { memberNo: string }[] }>();
    expect((await search("thapa")).items.map((m) => m.memberNo)).toEqual(["M-000001"]);
    expect((await search("सीता")).items.map((m) => m.memberNo)).toEqual(["M-000002"]);
    expect((await search("m-000002")).items.map((m) => m.memberNo)).toEqual(["M-000002"]);
    expect((await search("%%")).items).toEqual([]); // wildcards are literal
    expect((await ctx.app.inject({ url: "/v1/members?q=a", headers: { cookie } })).statusCode).toBe(
      400,
    );
    expect(
      (await ctx.app.inject({ url: "/v1/members/nobody", headers: { cookie } })).statusCode,
    ).toBe(404);
    await ctx.app.inject({ url: `/v1/members/${id}`, headers: { cookie } });
    const log = await ctx.net.db.pg.query<{ staff_id: string; action: string }>(
      "select staff_id, action from pii_access_log order by id",
    );
    expect(log.rows.map((r) => `${r.staff_id}:${r.action}`)).toEqual([
      "teller:create",
      "teller:create",
      "board:search",
      "board:search",
      "board:search",
      "board:view",
    ]);
  });

  it("shows the member OPEN once ACCOUNT_OPEN executes on the log", async () => {
    const ctx = await setup();
    const { memberId, accountRef, kycDocHash } = (await create(ctx, "teller", RAM)).json<{
      memberId: string;
      accountRef: string;
      kycDocHash: string;
    }>();
    const p = await ctx.net.submit("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef, kycDocHash },
    });
    await ctx.net.submit("manager1", "APPROVE", { proposalSeq: p.body["seq"] });
    await ctx.net.submit("teller1", "EXECUTE", { proposalSeq: p.body["seq"] });
    const { cookie } = await ctx.as("teller");
    expect(
      (await ctx.app.inject({ url: `/v1/members/${memberId}`, headers: { cookie } })).json(),
    ).toMatchObject({ status: "OPEN" });
  });

  it("never writes PII or secrets to the logs", async () => {
    const ctx = await setup();
    const res = await create(ctx, "teller", RAM);
    const { memberId } = res.json<{ memberId: string }>();
    const { cookie } = await ctx.as("manager");
    await ctx.app.inject({ url: `/v1/members/${memberId}`, headers: { cookie } });
    await ctx.app.inject({
      url: `/v1/members?q=${encodeURIComponent("Ram Bahadur")}`,
      headers: { cookie },
    });
    const text = ctx.logs.join("");
    expect(text.length).toBeGreaterThan(0);
    for (const needle of [
      "123-456-789",
      "123456789",
      "9800000001",
      "Thapa",
      "थापा",
      "pw-teller",
      cookie.split("=")[1] ?? "x",
    ]) {
      expect(text, needle).not.toContain(needle);
    }
  });
});
