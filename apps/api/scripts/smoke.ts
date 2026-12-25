/**
 * End-to-end check against a running server (pnpm start): signs entries with the local staff
 * keys, submits them, waits for commit and verifies everything a client should verify.
 *   node apps/api/scripts/smoke.ts [baseUrl] [members] [witnessUrls]
 * witnessUrls: where the witnesses are read, as id=url pairs separated by commas. Defaults to
 * the co-hosted paths (baseUrl/w/<id>); the docker compose stack publishes each witness on its
 * own port: regulator=http://127.0.0.1:4101,auditor=http://127.0.0.1:4102
 */
import { readFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { loadNetworkConfig, witnessKeys } from "@saakshi/config";
import { entryLeafData, signEntry, type SignedJson } from "@saakshi/shared";
import {
  b64,
  isCommitted,
  leafHash,
  signedCheckpointFromJson,
  verifyInclusion,
} from "@saakshi/tlog";
import { ulid } from "../src/ids.ts";

const base = (process.argv[2] ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const members = Number(process.argv[3] ?? 3);
const witnessUrls = new Map(
  (process.argv[4] ?? "")
    .split(",")
    .filter((pair) => pair.includes("="))
    .map((pair) => pair.split("=", 2) as [string, string]),
);
const witnessUrl = (id: string) => (witnessUrls.get(id) ?? `${base}/w/${id}`).replace(/\/$/, "");
const network = loadNetworkConfig("config/network.json");
const keyOf = (person: string) =>
  JSON.parse(readFileSync(`.local/keys/${person}.json`, "utf8")) as {
    keyId: string;
    secretKey: string;
  };

async function post(
  path: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown>; retryAfter: string | null }> {
  const res = await fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
    retryAfter: res.headers.get("retry-after"),
  };
}

async function get(path: string): Promise<Record<string, unknown>> {
  const res = await fetch(path.startsWith("http") ? path : `${base}${path}`);
  return (await res.json()) as Record<string, unknown>;
}

async function submit(
  person: string,
  kind: SignedJson["kind"],
  body: unknown,
): Promise<{ intentId: string; seq: number }> {
  const k = keyOf(person);
  const signed: SignedJson = {
    v: 1,
    logId: network.logId,
    intentId: ulid(),
    kind,
    keyId: k.keyId,
    signedAt: new Date().toISOString(),
    body: body as never,
  };
  const e = signEntry(0, signed, base64urlnopad.decode(k.secretKey));
  let r = await post("/v1/intents", { signed: e.signed, sig: e.sig });
  // A well-behaved client waits out 429s (the same intentId makes the retry idempotent).
  while (r.status === 429) {
    await new Promise((res) => setTimeout(res, Number(r.retryAfter ?? 1) * 1000));
    r = await post("/v1/intents", { signed: e.signed, sig: e.sig });
  }
  if (r.status !== 202)
    throw new Error(`${kind} by ${person}: ${String(r.status)} ${JSON.stringify(r.json)}`);
  return { intentId: signed.intentId, seq: r.json["seq"] as number };
}

const started = Date.now();
const refs: string[] = [];
let last = { intentId: "", seq: 0 };
for (let i = 0; i < members; i++) {
  const accountRef = base64urlnopad.encode(sha256(randomBytes(16)));
  refs.push(accountRef);
  const p = await submit("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef, kycDocHash: "ab".repeat(32) },
  });
  await submit("manager1", "APPROVE", { proposalSeq: p.seq });
  await submit("teller1", "EXECUTE", { proposalSeq: p.seq });
  last = await submit("teller1", "DEPOSIT", {
    accountRef,
    amountPaisa: "500000",
    channel: "COUNTER",
  });
}
console.warn(`submitted ${String(members * 4)} entries in ${String(Date.now() - started)} ms`);

let status: Record<string, unknown> = {};
for (let tries = 0; tries < 100; tries++) {
  status = await get(`/v1/intents/${last.intentId}`);
  if (status["status"] === "committed") break;
  await new Promise((r) => setTimeout(r, 200));
}
if (status["status"] !== "committed") throw new Error(`not committed: ${JSON.stringify(status)}`);
console.warn(`committed after ${String(Date.now() - started)} ms (seq ${String(status["seq"])})`);

const cp = signedCheckpointFromJson(status["committedCheckpoint"]);
const trust = {
  logId: network.logId,
  sequencerPublicKey: base64urlnopad.decode(network.sequencerPublicKey),
  witnessKeys: witnessKeys(network),
  quorum: network.quorum,
};
if (!isCommitted(cp, trust)) throw new Error("checkpoint lacks a valid quorum of cosignatures");
const entry = (await get(`${witnessUrl("regulator")}/v1/entries?from=${String(last.seq)}&limit=1`))[
  "entries"
] as unknown[];
const leaf = leafHash(entryLeafData(entry[0] as never));
const proof = (status["inclusionProof"] as string[]).map((p) => b64.decode(p));
if (!verifyInclusion(leaf, last.seq, cp.treeSize, proof, cp.rootHash))
  throw new Error("inclusion proof failed");
console.warn(
  `verified: ${String(cp.cosignatures.length)} cosignatures, inclusion proof OK at size ${String(cp.treeSize)}`,
);

const view = await get(`${witnessUrl("auditor")}/v1/accounts/${refs[0] ?? ""}`);
console.warn(
  `witness account view: ${String((view["entries"] as unknown[]).length)} entries for the first member`,
);
console.warn("SMOKE OK");
