/**
 * Staff actions straight through the API, for tests that need ledger data but are not about
 * the staff screens (those are covered in journeys.test.tsx): sign in, sign with the person's
 * key file, wait for the witnesses.
 */
import { Api } from "../src/lib/api.ts";
import { submitIntent, trackIntent } from "../src/lib/intents.ts";
import { parseKeyFile } from "../src/lib/keystore.ts";
import { signIntent, type Signer } from "../src/lib/signer.ts";
import type { SignedJson } from "@saakshi/shared";
import { keyFileOf, serverFetch } from "./client.ts";
import { passwordOf, randomNid } from "./ui.tsx";

export class StaffApi {
  readonly api: Api;
  private readonly signer: Signer;

  private constructor(api: Api, signer: Signer) {
    this.api = api;
    this.signer = signer;
  }

  static async signIn(username: string): Promise<StaffApi> {
    const api = new Api({ fetch: serverFetch() });
    const me = await api.post<{ csrfToken: string }>("/v1/auth/login", {
      username,
      password: passwordOf(username),
    });
    api.setCsrf(me.csrfToken);
    const { logId } = await api.get<{ logId: string }>("/v1/config");
    const key = parseKeyFile(keyFileOf(username));
    return new StaffApi(api, { logId, keyId: key.keyId, secretKey: key.secretKey });
  }

  /**
   * A signer with no session: GOVERNORs (and the regulator and auditor) have no coop login.
   * POST /v1/intents is authenticated by the signature alone (Spec 05).
   */
  static async keyOnly(personId: string): Promise<StaffApi> {
    const api = new Api({ fetch: serverFetch() });
    const { logId } = await api.get<{ logId: string }>("/v1/config");
    const key = parseKeyFile(keyFileOf(personId));
    return new StaffApi(api, { logId, keyId: key.keyId, secretKey: key.secretKey });
  }

  /** Signs, submits and waits until 2 of 3 witnesses cosigned. Returns the entry's seq. */
  async sign(kind: SignedJson["kind"], body: Record<string, unknown>): Promise<number> {
    const accepted = await submitIntent(this.api, signIntent(this.signer, kind, body));
    const outcome = await trackIntent(this.api, accepted, { pollMs: 50, timeoutMs: 20_000 });
    if (outcome.status !== "committed")
      throw new Error(`not committed: ${JSON.stringify(outcome)}`);
    // The seq in the 202 reply is provisional (ADR-0011); the committed one is final.
    return outcome.seq;
  }
}

export interface Member {
  id: string;
  memberNo: string;
  accountRef: string;
  qrPayload: string;
  fallbackCode: string;
}

/** Registers a member, opens the account (teller proposes, manager approves, executes). */
export async function openMember(
  teller: StaffApi,
  manager: StaffApi,
  fullName = "Portal Test Member",
): Promise<Member> {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
  const member = await teller.api.post<{
    memberId: string;
    memberNo: string;
    accountRef: string;
    kycDocHash: string;
    card: { qrPayload: string; fallbackCode: string };
  }>("/v1/members", {
    fullName,
    nid: randomNid(),
    kyc: { mime: "image/png", dataBase64: btoa(String.fromCharCode(...png)) },
  });
  const p = await teller.sign("PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: member.accountRef, kycDocHash: member.kycDocHash },
  });
  await manager.sign("APPROVE", { proposalSeq: p });
  await teller.sign("EXECUTE", { proposalSeq: p });
  return {
    id: member.memberId,
    memberNo: member.memberNo,
    accountRef: member.accountRef,
    ...member.card,
  };
}
