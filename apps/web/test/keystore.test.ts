import { ed25519 } from "@noble/curves/ed25519.js";
import { base64urlnopad } from "@scure/base";
import { describe, expect, it } from "vitest";
import {
  BadKeyFileError,
  decryptKey,
  encryptKey,
  generateSecretKey,
  keyStore,
  parseKeyFile,
  PBKDF2_ITERATIONS,
  WrongPasswordError,
} from "../src/lib/keystore.ts";

const FAST = 1_000; // iterations for the fast tests; one test runs the real count
const ids = { personId: "teller1", keyId: "k_teller1" };

describe("keystore (step 5.2)", () => {
  it("encrypts with the password and decrypts only with it", async () => {
    const secret = generateSecretKey();
    const record = await encryptKey(secret, "correct horse", ids, FAST);
    expect(record.publicKey).toBe(base64urlnopad.encode(ed25519.getPublicKey(secret)));
    expect(record.ciphertext).not.toContain(base64urlnopad.encode(secret));
    expect(await decryptKey(record, "correct horse")).toEqual(secret);
    await expect(decryptKey(record, "wrong horse")).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it("detects a tampered record or one moved to another person", async () => {
    const record = await encryptKey(generateSecretKey(), "pw", ids, FAST);
    const ct = base64urlnopad.decode(record.ciphertext);
    ct[0] = (ct[0] ?? 0) ^ 1;
    await expect(
      decryptKey({ ...record, ciphertext: base64urlnopad.encode(ct) }, "pw"),
    ).rejects.toBeInstanceOf(WrongPasswordError);
    await expect(decryptKey({ ...record, personId: "manager1" }, "pw")).rejects.toBeInstanceOf(
      WrongPasswordError,
    );
    const other = base64urlnopad.encode(ed25519.getPublicKey(generateSecretKey()));
    await expect(decryptKey({ ...record, publicKey: other }, "pw")).rejects.toBeInstanceOf(
      WrongPasswordError,
    );
    // The on-log key id is metadata: adopting it later does not break decryption.
    expect(await decryptKey({ ...record, keyId: null }, "pw")).toHaveLength(32);
  });

  it("uses 600,000 PBKDF2 iterations by default", async () => {
    expect(PBKDF2_ITERATIONS).toBe(600_000);
    const record = await encryptKey(generateSecretKey(), "pw", ids);
    expect(record.iterations).toBe(600_000);
    expect(await decryptKey(record, "pw")).toHaveLength(32);
  });

  it("keeps one record per person in IndexedDB", async () => {
    const record = await encryptKey(generateSecretKey(), "pw", ids, FAST);
    expect(await keyStore.get("teller1")).toBeNull();
    await keyStore.put(record);
    expect(await keyStore.get("teller1")).toEqual(record);
    await keyStore.put({ ...record, keyId: "k_new" });
    expect((await keyStore.get("teller1"))?.keyId).toBe("k_new");
    await keyStore.remove("teller1");
    expect(await keyStore.get("teller1")).toBeNull();
  });

  it("parses key files and refuses anything else", () => {
    const secret = generateSecretKey();
    const file = JSON.stringify({
      keyId: "k_teller1",
      personId: "teller1",
      role: "TELLER",
      secretKey: base64urlnopad.encode(secret),
    });
    expect(parseKeyFile(file)).toEqual({
      keyId: "k_teller1",
      personId: "teller1",
      secretKey: secret,
    });
    for (const bad of [
      "not json",
      "null",
      JSON.stringify({ keyId: "k", personId: "p" }),
      JSON.stringify({ keyId: "k", personId: "p", secretKey: "!!" }),
      JSON.stringify({
        keyId: "k",
        personId: "p",
        secretKey: base64urlnopad.encode(new Uint8Array(16)),
      }),
    ]) {
      expect(() => parseKeyFile(bad), bad).toThrow(BadKeyFileError);
    }
  });
});
