/**
 * Generates a fresh local network: keys, the signed GENESIS, the public network config and staff
 * logins. Used by scripts/setup.ts (pnpm setup:local) and by the runtime test. Dev only.
 *
 * The people, the GENESIS and the network config are built by the exported helpers, which the
 * public demo (src/demo/network.ts) shares with different key sources.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { parseNetworkConfig, type NetworkConfig } from "@saakshi/config";
import {
  DEFAULT_POLICY,
  entryLeafData,
  signEntry,
  type Entry,
  type PolicyJson,
  type SignedJson,
} from "@saakshi/shared";
import { ulid } from "./ids.ts";

export const WITNESSES = ["regulator", "auditor", "federation"] as const;
export type WitnessName = (typeof WITNESSES)[number];

export interface PersonSpec {
  personId: string;
  role: string;
  orgId: string;
  branchId?: string;
  displayName: string;
}

/** The people GENESIS registers, one key each. COOP people also get staff logins. */
export const PEOPLE: readonly PersonSpec[] = [
  {
    personId: "gov_reg",
    role: "GOVERNOR",
    orgId: "REGULATOR",
    displayName: "Governor (Regulator)",
  },
  { personId: "gov_aud", role: "GOVERNOR", orgId: "AUDITOR", displayName: "Governor (Auditor)" },
  {
    personId: "gov_fed",
    role: "GOVERNOR",
    orgId: "FEDERATION",
    displayName: "Governor (Federation)",
  },
  {
    personId: "teller1",
    role: "TELLER",
    orgId: "COOP",
    branchId: "ktm",
    displayName: "Sita Teller",
  },
  {
    personId: "teller2",
    role: "TELLER",
    orgId: "COOP",
    branchId: "ktm",
    displayName: "Bina Teller",
  },
  {
    personId: "manager1",
    role: "MANAGER",
    orgId: "COOP",
    branchId: "ktm",
    displayName: "Hari Manager",
  },
  {
    personId: "manager2",
    role: "MANAGER",
    orgId: "COOP",
    branchId: "ktm",
    displayName: "Gita Manager",
  },
  { personId: "board1", role: "BOARD", orgId: "COOP", displayName: "Ram Board" },
  { personId: "board2", role: "BOARD", orgId: "COOP", displayName: "Maya Board" },
  { personId: "auditor1", role: "AUDITOR", orgId: "AUDITOR", displayName: "Auditor One" },
  { personId: "regulator1", role: "REGULATOR", orgId: "REGULATOR", displayName: "Regulator One" },
];

export const keyIdOf = (personId: string): string => `k_${personId}`;

const b64u = (b: Uint8Array) => base64urlnopad.encode(b);

/** The GENESIS entry (seq 0), signed by the regulator's governor. */
export function signGenesis(opts: {
  logId: string;
  now: Date;
  personKey: (personId: string) => Uint8Array;
  witnessKeys: Record<WitnessName, Uint8Array>;
  policy?: PolicyJson;
}): Entry {
  const { logId, now } = opts;
  const signed: SignedJson = {
    v: 1,
    logId,
    intentId: ulid(now.getTime()),
    kind: "GENESIS",
    keyId: keyIdOf("gov_reg"),
    signedAt: now.toISOString(),
    body: {
      logId,
      policy: (opts.policy ?? DEFAULT_POLICY) as never,
      initialKeys: PEOPLE.map((p) => ({
        keyId: keyIdOf(p.personId),
        publicKey: b64u(ed25519.getPublicKey(opts.personKey(p.personId))),
        role: p.role,
        personId: p.personId,
        orgId: p.orgId,
        ...(p.branchId === undefined ? {} : { branchId: p.branchId }),
      })),
      witnesses: WITNESSES.map((id) => ({
        id,
        publicKey: b64u(ed25519.getPublicKey(opts.witnessKeys[id])),
      })),
    },
  };
  return signEntry(0, signed, opts.personKey("gov_reg"));
}

/** The public network config for a log, from its GENESIS: witness keys come from GENESIS itself. */
export function networkFromGenesis(opts: {
  genesis: Entry;
  sequencerPublicKey: Uint8Array;
  witnessUrl: (id: string) => string;
  sequencerUrl: string;
}): NetworkConfig {
  const body = opts.genesis.signed.body as { witnesses: { id: string; publicKey: string }[] };
  return parseNetworkConfig({
    logId: opts.genesis.signed.logId,
    sequencerPublicKey: b64u(opts.sequencerPublicKey),
    quorum: 2,
    witnesses: body.witnesses.map((w) => ({
      id: w.id,
      publicKey: w.publicKey,
      url: opts.witnessUrl(w.id),
    })),
    sequencerUrl: opts.sequencerUrl,
    genesisHash: bytesToHex(sha256(entryLeafData(opts.genesis))),
  });
}

export interface LocalNetwork {
  logId: string;
  staff: { username: string; password: string; role: string }[];
  /** Files to write, by path relative to the repository root, as JSON values. */
  files: Record<string, unknown>;
}

export function generateLocalNetwork(opts: {
  mode: "cohosted" | "compose";
  origin: string;
  now?: Date;
  /** Explicit witness URLs by id, e.g. separate ports on one machine (tests). */
  witnessUrls?: Partial<Record<WitnessName, string>>;
  /** Where browsers reach the sequencer; defaults to `origin`. */
  sequencerUrl?: string;
  /** GENESIS policy; defaults to DEFAULT_POLICY. Tests use it to shorten time-locks. */
  policy?: PolicyJson;
}): LocalNetwork {
  const { mode, origin } = opts;
  const now = opts.now ?? new Date();
  const logId = `saakshi-local-${now.toISOString().slice(0, 10).replaceAll("-", "")}`;
  const newKey = () => ed25519.utils.randomSecretKey();

  const sequencerSk = newKey();
  const witnessSk = Object.fromEntries(WITNESSES.map((id) => [id, newKey()])) as Record<
    WitnessName,
    Uint8Array
  >;
  const personSk = new Map(PEOPLE.map((p) => [p.personId, newKey()]));
  const personKey = (id: string) => personSk.get(id) ?? new Uint8Array();

  const genesis = signGenesis({
    logId,
    now,
    personKey,
    witnessKeys: witnessSk,
    ...(opts.policy === undefined ? {} : { policy: opts.policy }),
  });
  const network = networkFromGenesis({
    genesis,
    sequencerPublicKey: ed25519.getPublicKey(sequencerSk),
    witnessUrl: (id) =>
      opts.witnessUrls?.[id as WitnessName] ??
      (mode === "compose" ? `http://witness-${id}:4100` : `${origin}/w/${id}`),
    sequencerUrl: opts.sequencerUrl ?? origin,
  });

  const password = () => b64u(randomBytes(12));
  const staff = PEOPLE.filter((p) => p.orgId === "COOP").map((p) => ({
    username: p.personId,
    password: password(),
    displayName: p.displayName,
    role: p.role,
    personId: p.personId,
    branchId: p.branchId ?? null,
  }));

  const files: Record<string, unknown> = {
    "config/network.json": network,
    ".local/secrets.json": {
      sequencerSecretKey: b64u(sequencerSk),
      witnessSecretKeys: Object.fromEntries(WITNESSES.map((id) => [id, b64u(witnessSk[id])])),
      // Each witness operator's token for its dashboard endpoints (standalone witnesses only).
      witnessOperatorTokens: Object.fromEntries(WITNESSES.map((id) => [id, b64u(randomBytes(32))])),
      piiEncKey: b64u(randomBytes(32)),
      piiHmacKey: b64u(randomBytes(32)),
    },
    ".local/genesis.json": genesis,
    ".local/staff.json": staff,
  };
  for (const p of PEOPLE) {
    files[`.local/keys/${p.personId}.json`] = {
      keyId: keyIdOf(p.personId),
      personId: p.personId,
      role: p.role,
      secretKey: b64u(personKey(p.personId)),
    };
  }
  return { logId, staff, files };
}
