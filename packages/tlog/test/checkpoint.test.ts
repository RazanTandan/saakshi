import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  b64,
  b64url,
  CheckpointFormatError,
  cosignCheckpoint,
  countValidCosignatures,
  encodeCheckpointBody,
  hex,
  isCommitted,
  isValidTimestamp,
  parseCheckpointBody,
  signCheckpoint,
  signedCheckpointFromJson,
  signedCheckpointToJson,
  utf8,
  verifyCheckpointSignature,
  verifyCosignature,
  type Checkpoint,
  type Cosignature,
  type SignedCheckpoint,
  type TrustConfig,
} from "../src/index.ts";

/** Deterministic test keys: never use fixed keys outside tests. */
function key(seed: number): { sk: Uint8Array; pk: Uint8Array } {
  const sk = new Uint8Array(32).fill(seed);
  return { sk, pk: ed25519.getPublicKey(sk) };
}

const SEQ = key(1);
const REG = key(2);
const AUD = key(3);
const FED = key(4);
const OUTSIDER = key(9);

const CP: Checkpoint = {
  logId: "saakshi-demo-20261223",
  treeSize: 1043,
  rootHash: new Uint8Array(32).map((_, i) => i),
  timestamp: "2026-12-23T10:15:30.123Z",
};

const AT = "2026-12-23T10:15:31.000Z";

const witnessKeys = new Map([
  ["regulator", REG.pk],
  ["auditor", AUD.pk],
  ["federation", FED.pk],
]);

const trust: TrustConfig = {
  logId: CP.logId,
  sequencerPublicKey: SEQ.pk,
  witnessKeys,
  quorum: 2,
};

function flipBit(bytes: Uint8Array, bit: number): Uint8Array {
  const out = bytes.slice();
  const i = Math.floor(bit / 8) % out.length;
  out[i] = (out[i] ?? 0) ^ (1 << (bit % 8));
  return out;
}

describe("Ed25519 library sanity (RFC 8032 §7.1 TEST 1)", () => {
  it("matches the published known-answer vector", () => {
    const sk = hex.decode("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
    const pk = ed25519.getPublicKey(sk);
    expect(hex.encode(pk)).toBe("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a");
    const sig = ed25519.sign(new Uint8Array(0), sk);
    expect(hex.encode(sig)).toBe(
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    );
  });
});

describe("checkpoint body", () => {
  it("encodes to the exact spec bytes", () => {
    expect(encodeCheckpointBody(CP)).toBe(
      "saakshi-demo-20261223\n1043\nAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=\n2026-12-23T10:15:30.123Z\n",
    );
  });

  it("round-trips through parse", async () => {
    await fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9-]{3,64}$/),
        fc.nat({ max: Number.MAX_SAFE_INTEGER }),
        fc.uint8Array({ minLength: 32, maxLength: 32 }),
        fc.date({
          min: new Date("2000-01-01T00:00:00.000Z"),
          max: new Date("2999-12-31T23:59:59.999Z"),
          noInvalidDate: true,
        }),
        (logId, treeSize, rootHash, date) => {
          const cp = { logId, treeSize, rootHash, timestamp: date.toISOString() };
          const body = encodeCheckpointBody(cp);
          const parsed = parseCheckpointBody(body);
          expect(parsed).toEqual(cp);
          expect(encodeCheckpointBody(parsed)).toBe(body);
        },
      ),
    );
  });

  const good = encodeCheckpointBody(CP);
  const root = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
  const bad: [string, string][] = [
    ["no trailing newline", good.slice(0, -1)],
    ["CRLF line endings", good.replaceAll("\n", "\r\n")],
    ["extra line", good + "extra\n"],
    ["missing line", "saakshi-demo\n1\n" + root + "\n"],
    ["uppercase logId", good.replace("saakshi", "Saakshi")],
    ["short logId", good.replace("saakshi-demo-20261223", "ab")],
    ["leading zero size", good.replace("\n1043\n", "\n01043\n")],
    ["negative size", good.replace("\n1043\n", "\n-1\n")],
    ["plus sign size", good.replace("\n1043\n", "\n+1043\n")],
    ["unsafe size", good.replace("\n1043\n", "\n9007199254740992\n")],
    ["float size", good.replace("\n1043\n", "\n1043.0\n")],
    ["root not base64", good.replace(root, "!!!!")],
    ["root unpadded", good.replace(root, root.slice(0, -1))],
    [
      "root url alphabet",
      good.replace(root, b64.encode(new Uint8Array(32).fill(0xff)).replaceAll("/", "_")),
    ],
    ["root 31 bytes", good.replace(root, "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHg==")],
    ["timestamp seconds only", good.replace(".123Z", "Z")],
    ["timestamp offset", good.replace(".123Z", ".123+00:00")],
    ["timestamp micros", good.replace(".123Z", ".123456Z")],
    ["impossible date", good.replace("2026-12-23", "2026-02-30")],
    ["impossible hour", good.replace("T10:", "T24:")],
  ];
  it.each(bad)("rejects %s", (_name, body) => {
    expect(() => parseCheckpointBody(body)).toThrow(CheckpointFormatError);
  });

  it("refuses to encode an invalid checkpoint", () => {
    expect(() => encodeCheckpointBody({ ...CP, treeSize: -1 })).toThrow(CheckpointFormatError);
    expect(() => encodeCheckpointBody({ ...CP, treeSize: 1.5 })).toThrow(CheckpointFormatError);
    expect(() => encodeCheckpointBody({ ...CP, rootHash: new Uint8Array(31) })).toThrow(
      CheckpointFormatError,
    );
    expect(() => encodeCheckpointBody({ ...CP, logId: "has space" })).toThrow(
      CheckpointFormatError,
    );
    expect(() => encodeCheckpointBody({ ...CP, timestamp: "yesterday" })).toThrow(
      CheckpointFormatError,
    );
  });

  it("validates timestamps", () => {
    expect(isValidTimestamp("2024-02-29T00:00:00.000Z")).toBe(true);
    expect(isValidTimestamp("2023-02-29T00:00:00.000Z")).toBe(false);
    expect(isValidTimestamp("2026-12-23T10:15:60.000Z")).toBe(false);
  });
});

describe("sequencer signature", () => {
  const sig = signCheckpoint(CP, SEQ.sk);

  it("verifies with the sequencer key", () => {
    expect(sig.length).toBe(64);
    expect(verifyCheckpointSignature(CP, sig, SEQ.pk)).toBe(true);
  });

  it("is deterministic (RFC 8032)", () => {
    expect(signCheckpoint(CP, SEQ.sk)).toEqual(sig);
  });

  it("fails with another key", () => {
    expect(verifyCheckpointSignature(CP, sig, REG.pk)).toBe(false);
  });

  it("fails when any field changes", () => {
    expect(verifyCheckpointSignature({ ...CP, logId: "other-log" }, sig, SEQ.pk)).toBe(false);
    expect(verifyCheckpointSignature({ ...CP, treeSize: 1044 }, sig, SEQ.pk)).toBe(false);
    expect(
      verifyCheckpointSignature({ ...CP, rootHash: flipBit(CP.rootHash, 0) }, sig, SEQ.pk),
    ).toBe(false);
    expect(
      verifyCheckpointSignature({ ...CP, timestamp: "2026-12-23T10:15:30.124Z" }, sig, SEQ.pk),
    ).toBe(false);
  });

  it("fails for any single bit flip in the signature", async () => {
    await fc.assert(
      fc.property(fc.nat({ max: 511 }), (bit) => {
        expect(verifyCheckpointSignature(CP, flipBit(sig, bit), SEQ.pk)).toBe(false);
      }),
      { numRuns: 512 },
    );
  });

  it("fails without the domain prefix", () => {
    const bare = ed25519.sign(utf8.encode(encodeCheckpointBody(CP)), SEQ.sk);
    expect(verifyCheckpointSignature(CP, bare, SEQ.pk)).toBe(false);
  });

  it("fails with the cosign domain prefix (no cross-protocol reuse)", () => {
    const wrong = ed25519.sign(
      utf8.encode("saakshi/v1/cosign\n" + encodeCheckpointBody(CP)),
      SEQ.sk,
    );
    expect(verifyCheckpointSignature(CP, wrong, SEQ.pk)).toBe(false);
  });

  it("rejects the small-order-key universal forgery (fails if zip215 were enabled)", () => {
    // Identity point as public key, R = identity, S = 0: satisfies the cofactored
    // (ZIP-215) equation for ANY message. Strict RFC 8032 verification must refuse it.
    const identity = new Uint8Array(32);
    identity[0] = 1;
    const forged = new Uint8Array(64);
    forged[0] = 1;
    expect(verifyCheckpointSignature(CP, forged, identity)).toBe(false);
    expect(
      verifyCosignature(CP, { witnessId: "regulator", cosignedAt: AT, sig: forged }, identity),
    ).toBe(false);
  });

  it("rejects a malleated signature (S + L)", () => {
    const L = 2n ** 252n + 27742317777372353535851937790883648493n;
    let s = 0n;
    for (let i = 31; i >= 0; i--) s = (s << 8n) | BigInt(sig[32 + i] ?? 0);
    let sPlusL = s + L;
    const mauled = sig.slice();
    for (let i = 0; i < 32; i++) {
      mauled[32 + i] = Number(sPlusL & 0xffn);
      sPlusL >>= 8n;
    }
    expect(sPlusL).toBe(0n); // still fits in 32 bytes
    expect(verifyCheckpointSignature(CP, mauled, SEQ.pk)).toBe(false);
  });

  it("returns false (never throws) on malformed input", () => {
    expect(verifyCheckpointSignature(CP, sig.slice(0, 63), SEQ.pk)).toBe(false);
    expect(verifyCheckpointSignature(CP, sig, SEQ.pk.slice(0, 31))).toBe(false);
    expect(verifyCheckpointSignature(CP, sig, new Uint8Array(32).fill(0xff))).toBe(false);
    expect(verifyCheckpointSignature({ ...CP, treeSize: -1 }, sig, SEQ.pk)).toBe(false);
  });
});

describe("witness cosignature", () => {
  const cosig = cosignCheckpoint(CP, "regulator", AT, REG.sk);

  it("verifies with the witness key", () => {
    expect(cosig).toMatchObject({ witnessId: "regulator", cosignedAt: AT });
    expect(verifyCosignature(CP, cosig, REG.pk)).toBe(true);
  });

  it("binds the witness id and cosign time", () => {
    expect(verifyCosignature(CP, { ...cosig, witnessId: "auditor" }, REG.pk)).toBe(false);
    expect(
      verifyCosignature(CP, { ...cosig, cosignedAt: "2026-12-23T10:15:31.001Z" }, REG.pk),
    ).toBe(false);
  });

  it("binds the checkpoint", () => {
    expect(verifyCosignature({ ...CP, treeSize: 1042 }, cosig, REG.pk)).toBe(false);
  });

  it("is not interchangeable with a sequencer signature", () => {
    const seqSig = signCheckpoint(CP, REG.sk);
    expect(verifyCosignature(CP, { ...cosig, sig: seqSig }, REG.pk)).toBe(false);
    expect(verifyCheckpointSignature(CP, cosig.sig, REG.pk)).toBe(false);
  });

  it("fails with the checkpoint domain prefix", () => {
    const wrong = ed25519.sign(
      utf8.encode(`saakshi/v1/checkpoint\nregulator\n${AT}\n${encodeCheckpointBody(CP)}`),
      REG.sk,
    );
    expect(verifyCosignature(CP, { ...cosig, sig: wrong }, REG.pk)).toBe(false);
  });

  it("refuses to cosign with an invalid id or time, and verify returns false for them", () => {
    expect(() => cosignCheckpoint(CP, "R", AT, REG.sk)).toThrow(CheckpointFormatError);
    expect(() => cosignCheckpoint(CP, "regulator", "now", REG.sk)).toThrow(CheckpointFormatError);
    expect(verifyCosignature(CP, { ...cosig, witnessId: "R" }, REG.pk)).toBe(false);
  });
});

describe("quorum", () => {
  const seqSig = signCheckpoint(CP, SEQ.sk);
  const reg = cosignCheckpoint(CP, "regulator", AT, REG.sk);
  const aud = cosignCheckpoint(CP, "auditor", AT, AUD.sk);
  const fed = cosignCheckpoint(CP, "federation", AT, FED.sk);
  const signed = (cosignatures: Cosignature[]): SignedCheckpoint => ({
    ...CP,
    sequencerSig: seqSig,
    cosignatures,
  });

  it("counts distinct valid configured witnesses", () => {
    expect(countValidCosignatures(CP, [], witnessKeys)).toBe(0);
    expect(countValidCosignatures(CP, [reg], witnessKeys)).toBe(1);
    expect(countValidCosignatures(CP, [reg, aud, fed], witnessKeys)).toBe(3);
  });

  it("does not count the same witness twice", () => {
    const regLater = cosignCheckpoint(CP, "regulator", "2026-12-23T10:16:00.000Z", REG.sk);
    expect(countValidCosignatures(CP, [reg, reg, regLater], witnessKeys)).toBe(1);
  });

  it("counts a witness once even if a bad copy comes first", () => {
    const badReg = { ...reg, sig: flipBit(reg.sig, 3) };
    expect(countValidCosignatures(CP, [badReg, reg], witnessKeys)).toBe(1);
  });

  it("ignores unknown witnesses and witnesses signing under another's id", () => {
    const outsider = cosignCheckpoint(CP, "outsider", AT, OUTSIDER.sk);
    const impostor = cosignCheckpoint(CP, "auditor", AT, REG.sk);
    expect(countValidCosignatures(CP, [reg, outsider, impostor], witnessKeys)).toBe(1);
  });

  it("is committed at 2 of 3, not at 1 of 3", () => {
    expect(isCommitted(signed([reg]), trust)).toBe(false);
    expect(isCommitted(signed([reg, aud]), trust)).toBe(true);
    expect(isCommitted(signed([aud, fed]), trust)).toBe(true);
    expect(isCommitted(signed([reg, reg]), trust)).toBe(false);
  });

  it("is not committed with a bad sequencer signature or the wrong log", () => {
    expect(isCommitted({ ...signed([reg, aud]), sequencerSig: flipBit(seqSig, 0) }, trust)).toBe(
      false,
    );
    expect(isCommitted(signed([reg, aud]), { ...trust, logId: "another-log" })).toBe(false);
  });

  it("rejects a nonsensical quorum", () => {
    expect(() => isCommitted(signed([reg, aud]), { ...trust, quorum: 0 })).toThrow(RangeError);
  });
});

describe("JSON transport", () => {
  const scp: SignedCheckpoint = {
    ...CP,
    sequencerSig: signCheckpoint(CP, SEQ.sk),
    cosignatures: [
      cosignCheckpoint(CP, "regulator", AT, REG.sk),
      cosignCheckpoint(CP, "auditor", AT, AUD.sk),
    ],
  };

  it("round-trips and still verifies", () => {
    const json = JSON.parse(JSON.stringify(signedCheckpointToJson(scp))) as unknown;
    const back = signedCheckpointFromJson(json);
    expect(back).toEqual(scp);
    expect(isCommitted(back, trust)).toBe(true);
  });

  it("uses base64url signatures and standard base64 roots", () => {
    const json = signedCheckpointToJson(scp);
    expect(json.rootHash).toBe("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=");
    expect(json.sequencerSig).toBe(b64url.encode(scp.sequencerSig));
    expect(json.sequencerSig).not.toMatch(/[+/=]/);
  });

  const base = signedCheckpointToJson(scp);
  const firstCosig = base.cosignatures[0];
  const bad: [string, unknown][] = [
    ["null", null],
    ["array", []],
    ["string treeSize", { ...base, treeSize: "1043" }],
    ["float treeSize", { ...base, treeSize: 1.5 }],
    ["huge treeSize", { ...base, treeSize: 1e21 }],
    ["missing logId", { ...base, logId: undefined }],
    ["logId with newline", { ...base, logId: "abc\n1" }],
    ["short sequencerSig", { ...base, sequencerSig: "AAAA" }],
    ["bad sequencerSig", { ...base, sequencerSig: "***" }],
    ["cosignatures not array", { ...base, cosignatures: {} }],
    ["cosignature not object", { ...base, cosignatures: [42] }],
    ["bad witnessId", { ...base, cosignatures: [{ ...firstCosig, witnessId: "X" }] }],
    ["bad cosignedAt", { ...base, cosignatures: [{ ...firstCosig, cosignedAt: "2026" }] }],
    ["bad cosig sig", { ...base, cosignatures: [{ ...firstCosig, sig: "" }] }],
  ];
  it.each(bad)("rejects %s", (_name, value) => {
    expect(() => signedCheckpointFromJson(value)).toThrow(CheckpointFormatError);
  });
});
