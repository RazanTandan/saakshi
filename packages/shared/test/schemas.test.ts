import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  BODY_SCHEMAS,
  DEFAULT_POLICY,
  ENTRY_DOMAIN,
  entryLeafData,
  jcs,
  signEntry,
  verifyEntrySignature,
  zAction,
  zEntry,
  zPolicy,
  zPublicKey,
  zSigned,
  type SignedJson,
} from "../src/index.ts";

const ACCOUNT = "A".repeat(43);
const HASH = "ab".repeat(32);
const ULID = "01JH8ZX0000000000000000000";

const signed: SignedJson = {
  v: 1,
  logId: "saakshi-test",
  intentId: ULID,
  kind: "DEPOSIT",
  keyId: "k_teller01",
  signedAt: "2026-12-23T10:15:00.000Z",
  body: { accountRef: ACCOUNT, amountPaisa: "150000", channel: "COUNTER" },
};

describe("envelope schema", () => {
  it("accepts a valid envelope", () => {
    expect(zSigned.safeParse(signed).success).toBe(true);
  });

  it.each([
    ["extra field", { ...signed, extra: 1 }],
    ["v 2", { ...signed, v: 2 }],
    ["unknown kind", { ...signed, kind: "MINT" }],
    ["bad intentId (lowercase)", { ...signed, intentId: ULID.toLowerCase() }],
    ["bad intentId (letter U)", { ...signed, intentId: "U".repeat(26) }],
    ["bad signedAt", { ...signed, signedAt: "2026-12-23T10:15:00Z" }],
    ["bad logId", { ...signed, logId: "SAAKSHI" }],
    ["bad keyId", { ...signed, keyId: "K!" }],
  ])("rejects %s", (_name, value) => {
    expect(zSigned.safeParse(value).success).toBe(false);
  });

  it("rejects an entry with an extra top-level field or malformed signature", () => {
    const sk = new Uint8Array(32).fill(5);
    const entry = signEntry(0, signed, sk);
    expect(zEntry.safeParse(entry).success).toBe(true);
    expect(zEntry.safeParse({ ...entry, note: "x" }).success).toBe(false);
    expect(zEntry.safeParse({ ...entry, sig: entry.sig.slice(1) }).success).toBe(false);
    expect(zEntry.safeParse({ ...entry, seq: -1 }).success).toBe(false);
    expect(zEntry.safeParse({ ...entry, seq: 1.5 }).success).toBe(false);
  });
});

describe("body schemas", () => {
  it("parses amounts to bigint", () => {
    const r = BODY_SCHEMAS.DEPOSIT.parse(signed.body);
    expect(r.amountPaisa).toBe(150000n);
  });

  it.each([
    ["extra field", { accountRef: ACCOUNT, amountPaisa: "1", channel: "COUNTER", memo: "hi" }],
    ["zero amount", { accountRef: ACCOUNT, amountPaisa: "0", channel: "COUNTER" }],
    ["leading zero", { accountRef: ACCOUNT, amountPaisa: "01", channel: "COUNTER" }],
    ["negative", { accountRef: ACCOUNT, amountPaisa: "-1", channel: "COUNTER" }],
    ["decimal", { accountRef: ACCOUNT, amountPaisa: "1.5", channel: "COUNTER" }],
    ["number amount", { accountRef: ACCOUNT, amountPaisa: 100, channel: "COUNTER" }],
    ["19 digits", { accountRef: ACCOUNT, amountPaisa: "1" + "0".repeat(18), channel: "COUNTER" }],
    ["short accountRef", { accountRef: "A".repeat(42), amountPaisa: "1", channel: "COUNTER" }],
    ["bad channel", { accountRef: ACCOUNT, amountPaisa: "1", channel: "ONLINE" }],
    [
      "uppercase docHash",
      { accountRef: ACCOUNT, amountPaisa: "1", channel: "FIELD", docHash: HASH.toUpperCase() },
    ],
  ])("DEPOSIT rejects %s", (_name, body) => {
    expect(BODY_SCHEMAS.DEPOSIT.safeParse(body).success).toBe(false);
  });

  it("PROPOSE actions are strict and discriminated", () => {
    expect(
      zAction.safeParse({ type: "ACCOUNT_OPEN", accountRef: ACCOUNT, kycDocHash: HASH }).success,
    ).toBe(true);
    expect(
      zAction.safeParse({ type: "ACCOUNT_OPEN", accountRef: ACCOUNT, kycDocHash: HASH, x: 1 })
        .success,
    ).toBe(false);
    expect(zAction.safeParse({ type: "MINT", amountPaisa: "1" }).success).toBe(false);
    expect(
      zAction.safeParse({ type: "CASH_COUNT", branchId: "ktm", countedPaisa: "0" }).success,
    ).toBe(true);
  });

  it("rejects non-canonical public keys", () => {
    const pk = ed25519.getPublicKey(new Uint8Array(32).fill(1));
    const good = Buffer.from(pk).toString("base64url");
    expect(zPublicKey.safeParse(good).success).toBe(true);
    expect(zPublicKey.safeParse(good + "=").success).toBe(false);
    expect(zPublicKey.safeParse(good.slice(0, 42)).success).toBe(false);
    // Same 32 bytes, but non-zero trailing bits in the last character.
    const last = good.at(-1) ?? "A";
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const tweaked = good.slice(0, 42) + (alphabet[alphabet.indexOf(last) ^ 1] ?? "A");
    expect(zPublicKey.safeParse(tweaked).success).toBe(false);
  });
});

describe("policy schema", () => {
  it("accepts the default policy", () => {
    const p = zPolicy.parse(DEFAULT_POLICY);
    expect(p.withdrawalTiers[1]?.maxPaisa).toBe(20000000n);
    expect(p.withdrawalTiers[2]?.maxPaisa).toBeNull();
  });

  const tiers = DEFAULT_POLICY.withdrawalTiers;
  it.each([
    ["descending tiers", { ...DEFAULT_POLICY, withdrawalTiers: [tiers[1], tiers[0], tiers[2]] }],
    ["bounded last tier", { ...DEFAULT_POLICY, withdrawalTiers: [tiers[0], tiers[1]] }],
    [
      "unbounded middle tier",
      { ...DEFAULT_POLICY, withdrawalTiers: [tiers[0], tiers[2], tiers[2]] },
    ],
    ["approvals on tier 0", { ...DEFAULT_POLICY, withdrawalTiers: [tiers[1], tiers[2]] }],
    ["one tier", { ...DEFAULT_POLICY, withdrawalTiers: [tiers[2]] }],
    [
      "governance without distinct orgs",
      {
        ...DEFAULT_POLICY,
        governance: { ...DEFAULT_POLICY.governance, require: [{ role: "GOVERNOR", count: 2 }] },
      },
    ],
    ["extra field", { ...DEFAULT_POLICY, superuser: "k_admin" }],
    ["negative ttl", { ...DEFAULT_POLICY, proposalTtlSec: -1 }],
  ])("rejects %s", (_name, value) => {
    expect(zPolicy.safeParse(value).success).toBe(false);
  });
});

describe("entry signing", () => {
  const sk = new Uint8Array(32).fill(7);
  const pk = ed25519.getPublicKey(sk);

  it("signs over the domain prefix and JCS of `signed`", () => {
    const entry = signEntry(3, signed, sk);
    const message = new TextEncoder().encode(ENTRY_DOMAIN + jcs(signed));
    const sig = Buffer.from(entry.sig, "base64url");
    expect(ed25519.verify(sig, message, pk)).toBe(true);
    expect(verifyEntrySignature(entry.signed, entry.sig, pk)).toBe(true);
  });

  it("is independent of key order in the signed object", () => {
    const reordered = Object.fromEntries(Object.entries(signed).reverse()) as unknown as SignedJson;
    const a = signEntry(0, signed, sk);
    expect(verifyEntrySignature(reordered, a.sig, pk)).toBe(true);
  });

  it("fails on tampering, wrong key, garbage, or without the domain", () => {
    const entry = signEntry(0, signed, sk);
    const tampered = { ...signed, body: { ...(signed.body as object), amountPaisa: "150001" } };
    expect(verifyEntrySignature(tampered, entry.sig, pk)).toBe(false);
    expect(verifyEntrySignature(signed, entry.sig, ed25519.getPublicKey(new Uint8Array(32)))).toBe(
      false,
    );
    expect(verifyEntrySignature(signed, "not base64!", pk)).toBe(false);
    expect(verifyEntrySignature(signed, entry.sig, pk.slice(1))).toBe(false);
    const bare = Buffer.from(ed25519.sign(new TextEncoder().encode(jcs(signed)), sk)).toString(
      "base64url",
    );
    expect(verifyEntrySignature(signed, bare, pk)).toBe(false);
  });

  it("leaf data is JCS of {seq, signed, sig}", () => {
    const entry = signEntry(9, signed, sk);
    expect(new TextDecoder().decode(entryLeafData(entry))).toBe(
      jcs({ seq: 9, signed, sig: entry.sig }),
    );
  });
});
