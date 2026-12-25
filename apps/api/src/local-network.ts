/**
 * Generates a fresh local network: keys, the signed GENESIS, the public network config and staff
 * logins. Used by scripts/setup.ts (pnpm setup:local) and by the runtime test. Dev only.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { parseNetworkConfig } from "@saakshi/config";
import {
  DEFAULT_POLICY,
  entryLeafData,
  signEntry,
  type PolicyJson,
  type SignedJson,
} from "@saakshi/shared";
import { ulid } from "./ids.ts";

export const WITNESSES = ["regulator", "auditor", "federation"] as const;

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
  witnessUrls?: Partial<Record<(typeof WITNESSES)[number], string>>;
  /** Where browsers reach the sequencer; defaults to `origin`. */
  sequencerUrl?: string;
  /** GENESIS policy; defaults to DEFAULT_POLICY. Tests use it to shorten time-locks. */
  policy?: PolicyJson;
}): LocalNetwork {
  const { mode, origin } = opts;
  const now = opts.now ?? new Date();
  const b64u = (b: Uint8Array) => base64urlnopad.encode(b);
  const newKey = () => ed25519.utils.randomSecretKey();
  const logId = `saakshi-local-${now.toISOString().slice(0, 10).replaceAll("-", "")}`;

  const sequencerSk = newKey();
  const witnessSk = Object.fromEntries(WITNESSES.map((id) => [id, newKey()])) as Record<
    (typeof WITNESSES)[number],
    Uint8Array
  >;

  interface PersonSpec {
    personId: string;
    role: string;
    orgId: string;
    branchId?: string;
    displayName: string;
  }
  const PEOPLE: PersonSpec[] = [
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
  const personSk = new Map(PEOPLE.map((p) => [p.personId, newKey()]));
  const keyIdOf = (p: PersonSpec) => `k_${p.personId}`;

  const signed: SignedJson = {
    v: 1,
    logId,
    intentId: ulid(now.getTime()),
    kind: "GENESIS",
    keyId: "k_gov_reg",
    signedAt: now.toISOString(),
    body: {
      logId,
      policy: (opts.policy ?? DEFAULT_POLICY) as never,
      initialKeys: PEOPLE.map((p) => ({
        keyId: keyIdOf(p),
        publicKey: b64u(ed25519.getPublicKey(personSk.get(p.personId) ?? new Uint8Array())),
        role: p.role,
        personId: p.personId,
        orgId: p.orgId,
        ...(p.branchId === undefined ? {} : { branchId: p.branchId }),
      })),
      witnesses: WITNESSES.map((id) => ({
        id,
        publicKey: b64u(ed25519.getPublicKey(witnessSk[id])),
      })),
    },
  };
  const genesis = signEntry(0, signed, personSk.get("gov_reg") ?? new Uint8Array());

  const network = parseNetworkConfig({
    logId,
    sequencerPublicKey: b64u(ed25519.getPublicKey(sequencerSk)),
    quorum: 2,
    witnesses: WITNESSES.map((id) => ({
      id,
      publicKey: b64u(ed25519.getPublicKey(witnessSk[id])),
      url:
        opts.witnessUrls?.[id] ??
        (mode === "compose" ? `http://witness-${id}:4100` : `${origin}/w/${id}`),
    })),
    sequencerUrl: opts.sequencerUrl ?? origin,
    genesisHash: bytesToHex(sha256(entryLeafData(genesis))),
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
      piiEncKey: b64u(randomBytes(32)),
      piiHmacKey: b64u(randomBytes(32)),
    },
    ".local/genesis.json": genesis,
    ".local/staff.json": staff,
  };
  for (const p of PEOPLE) {
    files[`.local/keys/${p.personId}.json`] = {
      keyId: keyIdOf(p),
      personId: p.personId,
      role: p.role,
      secretKey: b64u(personSk.get(p.personId) ?? new Uint8Array()),
    };
  }
  return { logId, staff, files };
}
