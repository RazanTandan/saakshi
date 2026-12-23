import { ed25519 } from "@noble/curves/ed25519.js";
import { verifyEntrySignature, zUlid } from "@saakshi/shared";
import { describe, expect, it } from "vitest";
import { generateSecretKey } from "../src/lib/keystore.ts";
import { signIntent, ulid } from "../src/lib/signer.ts";

describe("signer (step 5.2)", () => {
  it("signs entries the shared verifier accepts", () => {
    const secretKey = generateSecretKey();
    const now = Date.parse("2026-12-24T08:00:00Z");
    const intent = signIntent(
      { logId: "log-1", keyId: "k_teller1", secretKey },
      "DEPOSIT",
      { accountRef: "a".repeat(43), amountPaisa: "500000", channel: "COUNTER" },
      now,
    );
    const { signed, sig } = intent.payload;
    expect(signed).toMatchObject({ v: 1, logId: "log-1", kind: "DEPOSIT", keyId: "k_teller1" });
    expect(signed.signedAt).toBe("2026-12-24T08:00:00.000Z");
    expect(signed.intentId).toBe(intent.intentId);
    expect(verifyEntrySignature(signed, sig, ed25519.getPublicKey(secretKey))).toBe(true);
    const tampered = {
      ...signed,
      body: { ...(signed.body as object), amountPaisa: "5000000" },
    } as typeof signed;
    expect(verifyEntrySignature(tampered, sig, ed25519.getPublicKey(secretKey))).toBe(false);
  });

  it("makes valid, time-ordered ULIDs", () => {
    const a = ulid(1_000);
    const b = ulid(2_000);
    expect(zUlid.safeParse(a).success).toBe(true);
    expect(a < b).toBe(true);
    expect(ulid(1_000)).not.toBe(a);
  });
});
