import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@saakshi/shared";
import { applyEntry, initialState, stateHash } from "../src/index.ts";
import { acct, genesisBody, iso, Ledger, LOG_ID, npr, P, person, T0_MS } from "./harness.ts";

describe("GENESIS (step 2.2)", () => {
  it("installs policy, keys and witnesses", () => {
    const l = new Ledger();
    expect(l.state.nextSeq).toBe(1);
    expect(l.state.policy?.proposalTtlSec).toBe(604_800);
    expect(l.state.registry.size).toBe(Object.keys(P).length);
    expect(l.state.registry.get("k_teller1")).toMatchObject({
      role: "TELLER",
      branchId: "ktm",
      status: "ACTIVE",
    });
    expect(l.state.activeKeyByPerson.get("board1")).toBe("k_board1");
    expect([...l.state.witnesses.keys()]).toEqual(["regulator", "auditor"]);
  });

  it("produces a fixed stateHash (snapshot)", () => {
    // If this changes, every node's state hash changes: treat as a protocol change.
    expect(stateHash(new Ledger().state)).toMatchInlineSnapshot(
      `"8010624f1bce63fa523da8b1aa737412fcfbb94be49a777cabb6f6391e6ceda4"`,
    );
  });

  it("stateHash ignores Map insertion order", () => {
    const a = new Ledger();
    const b = new Ledger();
    const entries = [...b.state.registry.entries()].reverse();
    b.state.registry.clear();
    for (const [k, v] of entries) b.state.registry.set(k, v);
    expect(stateHash(b.state)).toBe(stateHash(a.state));
  });

  it("is required first: any other kind at seq 0 is bad-seq", () => {
    const l = new Ledger({ genesis: false });
    l.fails(
      "teller1",
      "DEPOSIT",
      { accountRef: acct("x"), amountPaisa: "1", channel: "COUNTER" },
      "bad-seq",
    );
  });

  it("only once: a second GENESIS is bad-seq", () => {
    const l = new Ledger();
    l.fails("govReg", "GENESIS", genesisBody(), "bad-seq");
  });

  const fresh = (): Ledger => new Ledger({ genesis: false });

  it("must be signed by a listed key", () => {
    const stranger = person("stranger", "GOVERNOR", "REGULATOR");
    fresh().fails(stranger, "GENESIS", genesisBody(), "unknown-key");
  });

  it("must be signed by a GOVERNOR", () => {
    fresh().fails("manager1", "GENESIS", genesisBody(), "forbidden-role");
  });

  it("checks the signature against the listed key", () => {
    const l = fresh();
    const e = l.sign("govReg", "GENESIS", genesisBody(), { keyId: "k_gov_aud" });
    expect(l.apply(e)).toEqual({ ok: false, code: "bad-signature" });
  });

  it("body logId must match the log", () => {
    fresh().fails(
      "govReg",
      "GENESIS",
      { ...genesisBody(), logId: "other-log" },
      "genesis-mismatch",
    );
  });

  it("rejects an invalid policy", () => {
    fresh().fails(
      "govReg",
      "GENESIS",
      genesisBody({ ...DEFAULT_POLICY, proposalTtlSec: 0 }),
      "invalid-policy",
    );
  });

  it("rejects duplicate keys, duplicate persons and role/org mismatches", () => {
    const dupKey = person("someone", "BOARD", "COOP", undefined, "k_board1");
    fresh().fails(
      "govReg",
      "GENESIS",
      genesisBody(DEFAULT_POLICY, [P.govReg, P.board1, dupKey]),
      "key-exists",
    );
    const samePerson = person("board1", "BOARD", "COOP", undefined, "k_board1_b");
    fresh().fails(
      "govReg",
      "GENESIS",
      genesisBody(DEFAULT_POLICY, [P.govReg, P.board1, samePerson]),
      "person-has-key",
    );
    const coopGovernor = person("cg", "GOVERNOR", "COOP");
    fresh().fails(
      "govReg",
      "GENESIS",
      genesisBody(DEFAULT_POLICY, [P.govReg, coopGovernor]),
      "role-org-mismatch",
    );
    const tellerNoBranch = person("tnb", "TELLER", "COOP");
    fresh().fails(
      "govReg",
      "GENESIS",
      genesisBody(DEFAULT_POLICY, [P.govReg, tellerNoBranch]),
      "role-org-mismatch",
    );
    const auditorWithBranch = person("awb", "AUDITOR", "AUDITOR", "ktm");
    fresh().fails(
      "govReg",
      "GENESIS",
      genesisBody(DEFAULT_POLICY, [P.govReg, auditorWithBranch]),
      "role-org-mismatch",
    );
  });

  it("rejects duplicate witness ids and malformed bodies", () => {
    const body = genesisBody();
    const w = body["witnesses"] as unknown[];
    fresh().fails("govReg", "GENESIS", { ...body, witnesses: [w[0], w[0]] }, "bad-body");
    fresh().fails("govReg", "GENESIS", { ...body, extra: true }, "bad-body");
  });

  it("applies the time check with the genesis policy", () => {
    const l = fresh();
    const e = l.sign("govReg", "GENESIS", genesisBody(), { signedAt: iso(T0_MS - 601_000) });
    expect(l.apply(e)).toEqual({ ok: false, code: "stale-or-future" });
  });
});

describe("envelope checks (step 2.3)", () => {
  const deposit = { accountRef: acct("alice"), amountPaisa: npr(100), channel: "COUNTER" };
  const setup = (): Ledger => {
    const l = new Ledger();
    l.openAccount("alice");
    return l;
  };

  it("wrong-log", () => {
    const l = setup();
    expect(l.apply(l.sign("teller1", "DEPOSIT", deposit, { logId: "other-log" }))).toEqual({
      ok: false,
      code: "wrong-log",
    });
  });

  it("bad-seq (gap and rewind)", () => {
    const l = setup();
    expect(l.apply(l.sign("teller1", "DEPOSIT", deposit, { seq: l.state.nextSeq + 1 }))).toEqual({
      ok: false,
      code: "bad-seq",
    });
    expect(l.apply(l.sign("teller1", "DEPOSIT", deposit, { seq: 1 }))).toEqual({
      ok: false,
      code: "bad-seq",
    });
  });

  it("replay (same intentId re-submitted)", () => {
    const l = setup();
    const intentId = l.nextIntent();
    expect(l.apply(l.sign("teller1", "DEPOSIT", deposit, { intentId }))).toEqual({ ok: true });
    expect(l.apply(l.sign("teller1", "DEPOSIT", deposit, { intentId }))).toEqual({
      ok: false,
      code: "replay",
    });
  });

  it("unknown-key", () => {
    const l = setup();
    l.fails(person("ghost", "TELLER", "COOP", "ktm"), "DEPOSIT", deposit, "unknown-key");
  });

  it("revoked-key", () => {
    const l = setup();
    const p = l.propose("govReg", {
      type: "GOV_REVOKE_KEY",
      keyId: "k_teller1",
      reasonCode: "LEFT_JOB",
    });
    l.approve("govAud", p);
    l.approve("govFed", p);
    l.execute("govReg", p);
    l.fails("teller1", "DEPOSIT", deposit, "revoked-key");
  });

  it("bad-signature (signed by someone else's key)", () => {
    const l = setup();
    expect(l.apply(l.sign("teller2", "DEPOSIT", deposit, { keyId: "k_teller1" }))).toEqual({
      ok: false,
      code: "bad-signature",
    });
  });

  it("signatureAlreadyVerified skips the signature check and no other check", () => {
    const now = iso(T0_MS);
    const trusted = { now, signatureAlreadyVerified: true };
    const forged = (l: Ledger, over: Record<string, unknown> = {}) => {
      const e = l.sign("teller2", "DEPOSIT", deposit, { keyId: "k_teller1" });
      return { ...e, signed: { ...e.signed, ...over } };
    };
    const l = setup();
    expect(applyEntry(l.state, forged(l), { now, signatureAlreadyVerified: false })).toEqual({
      ok: false,
      code: "bad-signature",
    });
    for (const [over, code] of [
      [{ logId: "other" }, "wrong-log"],
      [{ keyId: "k_nobody" }, "unknown-key"],
      [{ keyId: "k_auditor1" }, "forbidden-role"],
      [{ signedAt: "2020-01-01T00:00:00.000Z" }, "stale-or-future"],
    ] as const) {
      expect(applyEntry(l.state, forged(l, over), trusted)).toEqual({ ok: false, code });
    }
    expect(applyEntry(l.state, forged(l), trusted)).toEqual({ ok: true });
  });

  it("bad-signature (body changed after signing)", () => {
    const l = setup();
    const e = l.sign("teller1", "DEPOSIT", deposit);
    const tampered = {
      ...e,
      signed: { ...e.signed, body: { ...deposit, amountPaisa: npr(1_000_000) } },
    };
    expect(l.apply(tampered)).toEqual({ ok: false, code: "bad-signature" });
  });

  it("stale-or-future (boundaries are inclusive)", () => {
    const l = setup();
    const ok = (signedAt: string) => l.apply(l.sign("teller1", "DEPOSIT", deposit, { signedAt }));
    expect(ok(iso(l.nowMs - 600_001))).toEqual({ ok: false, code: "stale-or-future" });
    expect(ok(iso(l.nowMs + 120_001))).toEqual({ ok: false, code: "stale-or-future" });
    expect(ok(iso(l.nowMs - 600_000))).toEqual({ ok: true });
    expect(ok(iso(l.nowMs + 120_000))).toEqual({ ok: true });
  });

  it("forbidden-role (kind-level)", () => {
    const l = setup();
    l.fails("board1", "DEPOSIT", deposit, "forbidden-role");
    l.fails("teller1", "VETO", { proposalSeq: 1, reasonCode: "X1" }, "forbidden-role");
    l.fails(
      "auditor1",
      "PROPOSE",
      { action: { type: "ACCOUNT_OPEN", accountRef: acct("z"), kycDocHash: "ab".repeat(32) } },
      "forbidden-role",
    );
  });

  it("bad-body (extra field, wrong type, malformed envelope)", () => {
    const l = setup();
    l.fails("teller1", "DEPOSIT", { ...deposit, note: "hi" }, "bad-body");
    l.fails("teller1", "DEPOSIT", { ...deposit, amountPaisa: 100 }, "bad-body");
    expect(l.apply({ seq: l.state.nextSeq })).toEqual({ ok: false, code: "bad-body" });
    expect(l.apply(null)).toEqual({ ok: false, code: "bad-body" });
  });

  it("checks run in spec order (wrong log beats bad seq beats bad signature)", () => {
    const l = setup();
    const e = l.sign("teller2", "DEPOSIT", deposit, {
      logId: "other-log",
      seq: 99,
      keyId: "k_teller1",
    });
    expect(l.apply(e)).toEqual({ ok: false, code: "wrong-log" });
    const e2 = l.sign("teller2", "DEPOSIT", deposit, { seq: 99, keyId: "k_teller1" });
    expect(l.apply(e2)).toEqual({ ok: false, code: "bad-seq" });
  });

  it("throws on an invalid ctx.now (programmer error, not a rejection)", () => {
    expect(() => applyEntry(initialState(LOG_ID), {}, { now: "yesterday" })).toThrow(RangeError);
  });
});
