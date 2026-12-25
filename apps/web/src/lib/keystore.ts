/**
 * The staff signing key never leaves the browser (Spec 01 J11, 03_ARCHITECTURE §12). It is kept
 * in IndexedDB encrypted with the staff password: PBKDF2-SHA256 (600,000 iterations, OWASP
 * 2023 guidance) derives an AES-256-GCM key; the person id and public key are bound in as
 * associated data, so a record moved to another person's slot does not decrypt. The on-log key
 * id is metadata: a generated key gets it later, when the ledger adds the key. The decrypted key lives
 * only in memory and is dropped on sign-out.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";

export const PBKDF2_ITERATIONS = 600_000;

export interface StoredKey {
  v: 1;
  personId: string;
  /** The on-log key id; null for a generated key not yet added to the ledger. */
  keyId: string | null;
  publicKey: string;
  salt: string;
  iv: string;
  ciphertext: string;
  iterations: number;
}

export class WrongPasswordError extends Error {
  constructor() {
    super("wrong password");
    this.name = "WrongPasswordError";
  }
}

const enc = new TextEncoder();
const b64 = base64urlnopad;

/** A fresh ArrayBuffer copy (WebCrypto wants BufferSource, not a view over a shared buffer). */
const buf = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer;

async function deriveAesKey(password: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const aad = (personId: string, publicKey: string) =>
  buf(enc.encode(`saakshi/v1/keystore\n${personId}\n${publicKey}`));

export async function encryptKey(
  secretKey: Uint8Array,
  password: string,
  ids: { personId: string; keyId: string | null },
  iterations: number = PBKDF2_ITERATIONS,
): Promise<StoredKey> {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const publicKey = b64.encode(ed25519.getPublicKey(secretKey));
  const key = await deriveAesKey(password, salt, iterations);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: buf(iv), additionalData: aad(ids.personId, publicKey) },
    key,
    buf(secretKey),
  );
  return {
    v: 1,
    personId: ids.personId,
    keyId: ids.keyId,
    publicKey,
    salt: b64.encode(salt),
    iv: b64.encode(iv),
    ciphertext: b64.encode(new Uint8Array(ct)),
    iterations,
  };
}

export async function decryptKey(record: StoredKey, password: string): Promise<Uint8Array> {
  const key = await deriveAesKey(password, b64.decode(record.salt), record.iterations);
  let plain: ArrayBuffer;
  try {
    plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: buf(b64.decode(record.iv)),
        additionalData: aad(record.personId, record.publicKey),
      },
      key,
      buf(b64.decode(record.ciphertext)),
    );
  } catch {
    throw new WrongPasswordError(); // GCM tag mismatch: wrong password or altered record
  }
  const secret = new Uint8Array(plain);
  if (b64.encode(ed25519.getPublicKey(secret)) !== record.publicKey) throw new WrongPasswordError();
  return secret;
}

// --- key files (issued by `pnpm setup:local`, or exported by an admin) ---------------------

export interface KeyFile {
  keyId: string;
  personId: string;
  secretKey: Uint8Array;
}

export class BadKeyFileError extends Error {
  constructor() {
    super("not a Saakshi key file");
    this.name = "BadKeyFileError";
  }
}

export function parseKeyFile(text: string): KeyFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BadKeyFileError();
  }
  if (typeof json !== "object" || json === null) throw new BadKeyFileError();
  const { keyId, personId, secretKey } = json as Record<string, unknown>;
  if (typeof keyId !== "string" || typeof personId !== "string" || typeof secretKey !== "string") {
    throw new BadKeyFileError();
  }
  let bytes: Uint8Array;
  try {
    bytes = b64.decode(secretKey);
  } catch {
    throw new BadKeyFileError();
  }
  if (bytes.length !== 32) throw new BadKeyFileError();
  return { keyId, personId, secretKey: bytes };
}

export function generateSecretKey(): Uint8Array {
  return ed25519.utils.randomSecretKey();
}

// --- IndexedDB -----------------------------------------------------------------------------

const DB_NAME = "saakshi";
const STORE = "keys";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: "personId" });
    };
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error("IndexedDB unavailable"));
    };
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => {
        resolve(req.result as T);
      };
      tx.onerror = () => {
        reject(tx.error ?? new Error("IndexedDB transaction failed"));
      };
    });
  } finally {
    db.close();
  }
}

export const keyStore = {
  async get(personId: string): Promise<StoredKey | null> {
    const found = await withStore<StoredKey | undefined>("readonly", (s) => s.get(personId));
    return found ?? null;
  },
  async put(record: StoredKey): Promise<void> {
    await withStore("readwrite", (s) => s.put(record));
  },
  async remove(personId: string): Promise<void> {
    await withStore("readwrite", (s) => s.delete(personId));
  },
  /** Every key stored in this browser (the oversight app has no login to name the person). */
  async all(): Promise<StoredKey[]> {
    return withStore<StoredKey[]>("readonly", (s) => s.getAll());
  },
};
