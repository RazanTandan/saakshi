/**
 * Staff actions straight through the sequencer's HTTP API, for e2e setup data that is not what
 * the spec is about (the screens being proven are driven in the browser).
 */
import { Api } from "../src/lib/api.ts";
import { submitIntent, trackIntent } from "../src/lib/intents.ts";
import { parseKeyFile } from "../src/lib/keystore.ts";
import { signIntent, type Signer } from "../src/lib/signer.ts";
import type { SignedJson } from "@saakshi/shared";

/** A fetch with one cookie, like one browser. */
function cookieFetch(): typeof fetch {
  let cookie: string | null = null;
  return async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookie !== null) headers.set("cookie", cookie);
    const res = await fetch(input, { ...init, headers });
    const set = res.headers.get("set-cookie");
    if (set !== null) cookie = set.split(";")[0] ?? null;
    return res;
  };
}

export class LedgerClient {
  readonly api: Api;
  private readonly signer: Signer;

  private constructor(api: Api, signer: Signer) {
    this.api = api;
    this.signer = signer;
  }

  /** With a coop login when `password` is given; key-only (governors) otherwise. */
  static async open(base: string, keyFile: string, username?: string, password?: string) {
    const api = new Api({ base, fetch: cookieFetch() });
    if (username !== undefined && password !== undefined) {
      const me = await api.post<{ csrfToken: string }>("/v1/auth/login", { username, password });
      api.setCsrf(me.csrfToken);
    }
    const { logId } = await api.get<{ logId: string }>("/v1/config");
    const key = parseKeyFile(keyFile);
    return new LedgerClient(api, { logId, keyId: key.keyId, secretKey: key.secretKey });
  }

  /** Signs, submits and waits for 2 of 3 witnesses. Returns the committed seq. */
  async sign(kind: SignedJson["kind"], body: Record<string, unknown>): Promise<number> {
    const accepted = await submitIntent(this.api, signIntent(this.signer, kind, body));
    const outcome = await trackIntent(this.api, accepted, { pollMs: 100, timeoutMs: 20_000 });
    if (outcome.status !== "committed")
      throw new Error(`not committed: ${JSON.stringify(outcome)}`);
    return outcome.seq;
  }

  /** Registers a member and opens the account (this client proposes, `approver` approves). */
  async openMember(approver: LedgerClient, fullName: string) {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
    const m = await this.api.post<{
      memberId: string;
      memberNo: string;
      accountRef: string;
      kycDocHash: string;
    }>("/v1/members", {
      fullName,
      nid: `NID-${String(Math.floor(Math.random() * 1e9))}`,
      kyc: { mime: "image/png", dataBase64: Buffer.from(png).toString("base64") },
    });
    const p = await this.sign("PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: m.accountRef, kycDocHash: m.kycDocHash },
    });
    await approver.sign("APPROVE", { proposalSeq: p });
    await this.sign("EXECUTE", { proposalSeq: p });
    return m;
  }
}
