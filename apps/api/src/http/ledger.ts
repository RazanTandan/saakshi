/**
 * Ledger reads for coop staff (Spec 05 "Ledger reads"). Staff see the pending state (committed
 * plus waiting entries); every item says whether it is committed yet.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  activeHolds,
  available,
  canApprove,
  directPaidToday,
  isExpired,
  isLive,
  isReady,
  type Proposal,
} from "@saakshi/rules";
import type { Entry } from "@saakshi/shared";
import { b64, signedCheckpointToJson } from "@saakshi/tlog";
import type { Sequencer, SequencerEvent } from "../sequencer.ts";
import type { StaffRole, StaffRow } from "../staff-store.ts";
import { toJson } from "./json.ts";
import { problem } from "./problem.ts";

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export interface LedgerRouteDeps {
  requireStaff: (roles?: StaffRole[]) => Guard;
  sequencer: Sequencer;
  clock: () => number;
  /** SSE keep-alive comment interval. */
  heartbeatMs?: number;
}

const PROPOSAL_STATES = ["open", "ready", "executed", "vetoed", "cancelled", "expired"] as const;
type ProposalState = (typeof PROPOSAL_STATES)[number];

function int(value: unknown, fallback: number, min: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,15})$/.test(value)) return null;
  const n = Number(value);
  return n < min || n > max ? null : n;
}

export function registerLedgerRoutes(app: FastifyInstance, deps: LedgerRouteDeps): void {
  const seq = deps.sequencer;
  const staffOnly = deps.requireStaff();

  const status = (s: number): "committed" | "pending" =>
    s < seq.committed ? "committed" : "pending";

  function entryView(e: Entry) {
    return { seq: e.seq, status: status(e.seq), entry: e };
  }

  function proposalState(p: Proposal, nowMs: number): ProposalState {
    if (p.status !== "OPEN") return p.status.toLowerCase() as ProposalState;
    if (isExpired(p, nowMs)) return "expired";
    return isReady(p, nowMs) ? "ready" : "open";
  }

  /** The signer the caller would be: their ACTIVE on-log key (03_ARCHITECTURE §12). */
  function signerOf(staff: StaffRow) {
    const keyId = seq.state.activeKeyByPerson.get(staff.personId);
    const key = keyId === undefined ? undefined : seq.state.registry.get(keyId);
    return key === undefined ? null : { personId: key.personId, role: key.role, orgId: key.orgId };
  }

  function proposalView(p: Proposal, staff: StaffRow, nowMs: number) {
    const signer = signerOf(staff);
    const filled = p.required.map((req, i) => ({
      role: req.role,
      count: req.count,
      approved: p.approvals.filter((a) => a.slot === i).length,
    }));
    return {
      ...(toJson(p) as Record<string, unknown>),
      state: proposalState(p, nowMs),
      requirements: filled,
      canApprove: signer !== null && canApprove(p, signer, nowMs),
      committed: p.seq < seq.committed,
    };
  }

  /** How much the caller has paid out directly today, and their daily limit (ADR-0020). */
  app.get("/v1/withdrawals/today", { preHandler: staffOnly }, async (req) => {
    const personId = req.auth?.staff.personId ?? "";
    return toJson({
      limitPaisa: seq.state.policy?.dailyDirectLimitPaisa ?? null,
      paidPaisa: directPaidToday(seq.state, personId, deps.clock()),
    });
  });

  app.get("/v1/accounts/:accountRef", { preHandler: staffOnly }, async (req, reply) => {
    const { accountRef } = req.params as { accountRef: string };
    const s = seq.state;
    const account = s.accounts.get(accountRef);
    if (account === undefined) return problem(reply, 404, "not-found");
    const nowMs = deps.clock();
    const holds = [...(s.holdsByAccount.get(accountRef) ?? [])]
      .map((ps) => s.proposals.get(ps))
      .filter(
        (p): p is Proposal => p !== undefined && isLive(p, nowMs) && p.action.type === "WITHDRAWAL",
      )
      .map((p) => ({
        proposalSeq: p.seq,
        amountPaisa: p.action.type === "WITHDRAWAL" ? p.action.amountPaisa.toString() : "0",
        expiresAt: new Date(p.expiresAt).toISOString(),
      }));
    const loans = [...s.loans]
      .filter(([, l]) => l.borrower === accountRef)
      .map(([loanId, l]) => ({ loanId, ...(toJson(l) as Record<string, unknown>) }));
    const recent = seq
      .accountSeqs(accountRef)
      .slice(-20)
      .reverse()
      .map((n) => seq.entry(n))
      .filter((e): e is Entry => e !== undefined)
      .map(entryView);
    return {
      accountRef,
      status: account.status,
      balancePaisa: account.balance.toString(),
      availablePaisa: available(s, accountRef, nowMs).toString(),
      heldPaisa: activeHolds(s, accountRef, nowMs).toString(),
      holds,
      loans,
      recentEntries: recent,
    };
  });

  app.get("/v1/proposals", { preHandler: staffOnly }, async (req, reply) => {
    const staff = req.auth?.staff;
    if (staff === undefined) return problem(reply, 401, "unauthenticated");
    const q = req.query as Record<string, unknown>;
    const want = q["status"];
    if (want !== undefined && !PROPOSAL_STATES.includes(want as ProposalState)) {
      return problem(
        reply,
        400,
        "validation",
        `status must be one of ${PROPOSAL_STATES.join(", ")}`,
      );
    }
    const limit = int(q["limit"], 50, 1, 100);
    const cursor = int(q["cursor"], Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER);
    if (limit === null || cursor === null)
      return problem(reply, 400, "validation", "bad limit or cursor");
    const nowMs = deps.clock();
    const items = [...seq.state.proposals.values()]
      .filter(
        (p) =>
          p.seq < cursor &&
          (want === undefined || proposalState(p, nowMs) === want) &&
          (q["action"] === undefined || p.action.type === q["action"]) &&
          (q["flag"] === undefined || p.flags.includes(q["flag"] as Proposal["flags"][number])),
      )
      .sort((a, b) => b.seq - a.seq);
    const page = items.slice(0, limit);
    return {
      items: page.map((p) => proposalView(p, staff, nowMs)),
      nextCursor: items.length > limit ? String(page.at(-1)?.seq ?? 0) : null,
    };
  });

  app.get("/v1/proposals/:seq", { preHandler: staffOnly }, async (req, reply) => {
    const staff = req.auth?.staff;
    if (staff === undefined) return problem(reply, 401, "unauthenticated");
    const n = int((req.params as { seq: string }).seq, -1, 0, Number.MAX_SAFE_INTEGER);
    const p = n === null ? undefined : seq.state.proposals.get(n);
    if (p === undefined) return problem(reply, 404, "not-found");
    return proposalView(p, staff, deps.clock());
  });

  app.get(
    "/v1/entries",
    { preHandler: deps.requireStaff(["MANAGER", "BOARD"]) },
    async (req, reply) => {
      const q = req.query as Record<string, unknown>;
      const from = int(q["from"], 0, 0, Number.MAX_SAFE_INTEGER);
      const limit = int(q["limit"], 50, 1, 100);
      if (from === null || limit === null)
        return problem(reply, 400, "validation", "bad from or limit");
      const items = seq.entryRange(from, limit).map(entryView);
      const next = from + items.length;
      return { items, nextCursor: next < seq.size ? String(next) : null };
    },
  );

  app.get("/v1/entries/:seq", { preHandler: staffOnly }, async (req, reply) => {
    const n = int((req.params as { seq: string }).seq, -1, 0, Number.MAX_SAFE_INTEGER);
    const e = n === null ? undefined : seq.entry(n);
    if (e === undefined) return problem(reply, 404, "not-found");
    const cp = seq.latestCommitted();
    if (cp === null || e.seq >= cp.treeSize) return entryView(e);
    return {
      ...entryView(e),
      committedCheckpoint: signedCheckpointToJson(cp),
      inclusionProof: (seq.inclusionProof(e.seq, cp.treeSize) ?? []).map((h) => b64.encode(h)),
    };
  });

  // Public, like the witnesses' own: checkpoints and proofs carry no private data.
  app.get("/v1/checkpoint", async (_req, reply) => {
    const cp = seq.latestCommitted();
    return cp === null ? problem(reply, 404, "not-found") : signedCheckpointToJson(cp);
  });

  app.get("/v1/proofs/consistency", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const first = int(q["first"], -1, 1, Number.MAX_SAFE_INTEGER);
    const second = int(q["second"], -1, 1, Number.MAX_SAFE_INTEGER);
    const proof = first === null || second === null ? null : seq.consistencyProof(first, second);
    if (proof === null)
      return problem(reply, 400, "validation", "need 1 <= first <= second <= committed size");
    return { first, second, proof: proof.map((h) => b64.encode(h)) };
  });

  app.get(
    "/v1/dashboard/summary",
    { preHandler: deps.requireStaff(["MANAGER", "BOARD"]) },
    async () => {
      const s = seq.state;
      const nowMs = deps.clock();
      let balances = 0n;
      for (const a of s.accounts.values()) balances += a.balance;
      let outstanding = 0n;
      for (const l of s.loans.values()) outstanding += l.outstanding;
      const proposals = [...s.proposals.values()];
      return toJson({
        size: seq.size,
        committedSize: seq.committed,
        pending: seq.size - seq.committed,
        accounts: s.accounts.size,
        totalBalancesPaisa: balances,
        loansOutstandingPaisa: outstanding,
        openProposals: proposals.filter((p) => isLive(p, nowMs)).length,
        readyProposals: proposals.filter((p) => isReady(p, nowMs)).length,
        flaggedOpenProposals: proposals.filter((p) => isLive(p, nowMs) && p.flags.length > 0)
          .length,
        vault: s.vault,
        cashVariances: s.cashVariances.filter((v) => v.expected !== v.counted),
        witnesses: seq.witnessStatus(),
        mode: seq.readOnly === null ? "normal" : "read-only",
      });
    },
  );

  // Server-sent events (Spec 05 §4). Open streams are ended before the server closes, or close()
  // would wait for them forever (a restart, or the demo reset, with a staff app open).
  const streams = new Set<{ end: () => void }>();
  app.addHook("preClose", (done) => {
    for (const r of streams) r.end();
    streams.clear();
    done();
  });
  app.get("/v1/events", { preHandler: staffOnly }, (req, reply) => {
    reply.hijack();
    const res = reply.raw;
    streams.add(res);
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-content-type-options": "nosniff",
    });
    res.write(": connected\n\n");
    const send = (e: SequencerEvent) =>
      res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    const off = seq.on(send);
    const beat = setInterval(() => res.write(": ping\n\n"), deps.heartbeatMs ?? 25_000);
    beat.unref();
    req.raw.on("close", () => {
      streams.delete(res);
      off();
      clearInterval(beat);
    });
  });
}
