/**
 * Demo data on a fresh demo log (ADR-0017). Every entry is signed with a persona's key and goes
 * through the real sequencer, so the witnesses validate and cosign the seed like any other
 * traffic; members' personal data is encrypted and stored off the log as in production.
 *
 * All people, numbers and documents are synthetic. What a visitor finds after a reset:
 * - eight members with ordinary deposits and withdrawals; cards 1 and 2 have fixed backup codes
 *   (shown on the demo pages) so the member portal can be tried;
 * - a Rs 3,00,000 withdrawal approved by a manager and waiting for a BOARD approval, after which a
 *   time-lock starts and the regulator or auditor can veto it;
 * - a related-party loan, proposed by board1 for a relative of board2, flagged on the oversight
 *   dashboard and waiting for its approvals.
 */
import { deflateSync, crc32 } from "node:zlib";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  accountRefFromSecret,
  cardCodes,
  jcsBytes,
  signEntry,
  type EntryKind,
  type JsonValue,
} from "@saakshi/shared";
import { ulid } from "../ids.ts";
import type { MembersStore } from "../members-store.ts";
import { encrypt, encryptText, nidHmac, normalizeNid, type PiiKeys } from "../pii.ts";
import type { Sequencer } from "../sequencer.ts";
import { keyIdOf } from "../local-network.ts";
import { demoCardSecret, personaKey } from "./network.ts";

interface SeedMember {
  fullName: string;
  fullNameNe: string;
  address: string;
  dob: string;
  /** First deposit, rupees. */
  opening: number;
}

/** Synthetic people: common given names and surnames, not anyone in particular. */
const MEMBERS: SeedMember[] = [
  {
    fullName: "Sunita Shrestha",
    fullNameNe: "सुनिता श्रेष्ठ",
    address: "Kathmandu-10",
    dob: "1984-03-12",
    opening: 85_000,
  },
  {
    fullName: "Bikash Tamang",
    fullNameNe: "विकास तामाङ",
    address: "Lalitpur-5",
    dob: "1991-07-02",
    opening: 42_500,
  },
  {
    fullName: "Kamala Gurung",
    fullNameNe: "कमला गुरुङ",
    address: "Kathmandu-4",
    dob: "1968-11-23",
    opening: 520_000,
  },
  {
    fullName: "Ramesh Karki",
    fullNameNe: "रमेश कार्की",
    address: "Bhaktapur-2",
    dob: "1979-01-30",
    opening: 18_000,
  },
  {
    fullName: "Anita Maharjan",
    fullNameNe: "अनिता महर्जन",
    address: "Lalitpur-12",
    dob: "1995-05-17",
    opening: 64_000,
  },
  {
    fullName: "Dipak Adhikari",
    fullNameNe: "दिपक अधिकारी",
    address: "Kathmandu-32",
    dob: "1988-09-08",
    opening: 150_000,
  },
  {
    fullName: "Laxmi Thapa",
    fullNameNe: "लक्ष्मी थापा",
    address: "Kirtipur-3",
    dob: "1973-12-01",
    opening: 31_000,
  },
  {
    fullName: "Suresh Rai",
    fullNameNe: "सुरेश राई",
    address: "Kathmandu-16",
    dob: "1999-02-14",
    opening: 9_500,
  },
];

/** Index of the member who is board2's relative (the flagged loan). */
const RELATIVE = 5;

export interface DemoCard {
  fullName: string;
  accountRef: string;
  fallbackCode: string;
}

/** The two demo member cards: derived from DEMO_SEED, so they are the same after every reset. */
export function demoCards(seed: Uint8Array): DemoCard[] {
  return MEMBERS.slice(0, 2).map((m, i) => {
    const secret = demoCardSecret(seed, i);
    return {
      fullName: m.fullName,
      accountRef: accountRefFromSecret(secret),
      fallbackCode: cardCodes(secret).fallbackCode,
    };
  });
}

/** A valid 1×1 PNG of one colour: a stand-in "KYC document", different for each member. */
function tinyPng(i: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    out.set(data, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  const pixel = Uint8Array.from([0, (i * 37) % 256, (i * 91) % 256, (i * 53) % 256]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(pixel)),
    chunk("IEND", new Uint8Array()),
  ]);
}

const rupees = (n: number): string => (BigInt(n) * 100n).toString();
const hexOf = (bytes: Uint8Array): string => bytesToHex(sha256(bytes));

export interface SeedDeps {
  sequencer: Sequencer;
  logId: string;
  members: MembersStore;
  pii: PiiKeys;
  seed: Uint8Array;
  clock: () => number;
}

/** Writes the demo data and waits until every entry is committed. */
export async function seedDemo(deps: SeedDeps): Promise<void> {
  const { sequencer: seq, seed, logId } = deps;

  const submit = async (persona: string, kind: EntryKind, body: unknown): Promise<number> => {
    const e = signEntry(
      0,
      {
        v: 1,
        logId,
        intentId: ulid(deps.clock()),
        kind,
        keyId: keyIdOf(persona),
        signedAt: new Date(deps.clock()).toISOString(),
        body: body as JsonValue,
      },
      personaKey(seed, persona),
    );
    const r = await seq.submit({ signed: e.signed, sig: e.sig });
    if (r.status !== 202) throw new Error(`demo seed: ${kind} refused: ${JSON.stringify(r.body)}`);
    return r.body["seq"] as number;
  };

  const refs: string[] = [];
  const ids: string[] = [];
  for (const [i, m] of MEMBERS.entries()) {
    const secret = demoCardSecret(seed, i);
    const accountRef = accountRefFromSecret(secret);
    const kyc = tinyPng(i);
    const kycDocHash = hexOf(kyc);
    const nid = `DEMO-${String(10_000 + i)}`;
    const id = ulid(deps.clock());
    const created = await deps.members.createMember(
      {
        id,
        fullName: m.fullName,
        fullNameNe: m.fullNameNe,
        nidEnc: encryptText(deps.pii, normalizeNid(nid)),
        nidHmac: nidHmac(deps.pii, nid),
        phoneEnc: encryptText(deps.pii, `98000000${String(10 + i)}`),
        address: m.address,
        dob: m.dob,
        kycDocHash,
        accountRef,
        createdBy: "teller1",
      },
      {
        id: ulid(deps.clock()),
        sha256: kycDocHash,
        mime: "image/png",
        bytesEnc: encrypt(deps.pii, kyc),
      },
    );
    if ("conflict" in created) throw new Error(`demo seed: member conflict (${created.conflict})`);
    refs.push(accountRef);
    ids.push(id);
    const open = await submit("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef, kycDocHash },
    });
    await submit("manager1", "APPROVE", { proposalSeq: open });
    await submit("teller1", "EXECUTE", { proposalSeq: open });
    await submit("teller1", "DEPOSIT", {
      accountRef,
      amountPaisa: rupees(m.opening),
      channel: "COUNTER",
    });
  }
  const ref = (i: number) => refs[i] ?? "";

  // Ordinary counter traffic: direct-tier deposits and withdrawals by both tellers.
  const traffic: [string, "DEPOSIT" | "WITHDRAWAL", number, number][] = [
    ["teller2", "DEPOSIT", 0, 12_000],
    ["teller1", "WITHDRAWAL", 0, 8_500],
    ["teller2", "DEPOSIT", 1, 5_000],
    ["teller1", "WITHDRAWAL", 3, 4_000],
    ["teller2", "DEPOSIT", 4, 20_000],
    ["teller1", "WITHDRAWAL", 5, 24_000],
    ["teller2", "DEPOSIT", 6, 3_500],
    ["teller1", "DEPOSIT", 7, 2_000],
    ["teller2", "WITHDRAWAL", 1, 15_000],
    ["teller1", "DEPOSIT", 0, 7_250],
  ];
  for (const [who, kind, i, amount] of traffic) {
    await submit(
      who,
      kind,
      kind === "DEPOSIT"
        ? { accountRef: ref(i), amountPaisa: rupees(amount), channel: "COUNTER" }
        : { accountRef: ref(i), amountPaisa: rupees(amount) },
    );
  }

  // Middle tier: Rs 60,000 needs one manager; approved and executed.
  const mid = await submit("teller1", "PROPOSE", {
    action: { type: "WITHDRAWAL", accountRef: ref(5), amountPaisa: rupees(60_000) },
  });
  await submit("manager2", "APPROVE", { proposalSeq: mid });
  await submit("teller1", "EXECUTE", { proposalSeq: mid });

  // Top tier, left open: approved by a manager, waiting for BOARD; then time-lock and veto window.
  const big = await submit("teller1", "PROPOSE", {
    action: { type: "WITHDRAWAL", accountRef: ref(2), amountPaisa: rupees(300_000) },
  });
  await submit("manager1", "APPROVE", { proposalSeq: big });

  // Related party: board2 declares a relative; board1 proposes a loan to them, which is flagged.
  await deps.members.addRelatedParty({
    id: ulid(deps.clock()),
    insiderStaffId: "board2",
    memberId: ids[RELATIVE] ?? "",
    relationship: "SIBLING",
    declaredBy: "board2",
  });
  const declared = JSON.parse(
    JSON.stringify(await deps.members.listRelatedParties(ids[RELATIVE] ?? "")),
  ) as unknown;
  await submit("board1", "PROPOSE", {
    action: {
      type: "LOAN_DISBURSE",
      loanId: ulid(deps.clock()),
      borrowerAccountRef: ref(RELATIVE),
      amountPaisa: rupees(400_000),
      relatedParty: true,
      relatedPartyDeclHash: hexOf(jcsBytes(declared)),
      collateralDocHash: hexOf(new TextEncoder().encode("demo collateral: land certificate")),
      purposeCode: "BUSINESS",
    },
  });

  // Seal and replicate until the witnesses have committed everything.
  for (let i = 0; i < 20 && seq.committed < seq.size; i++) await seq.tick();
  if (seq.committed < seq.size) {
    throw new Error(`demo seed: ${String(seq.size - seq.committed)} entries not committed`);
  }
}
