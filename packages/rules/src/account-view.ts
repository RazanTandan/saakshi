/**
 * Account-scoped replay (Spec 03 §10 step 7): what one member account looks like, computed
 * from ONLY the entries that touch it (the witness account index, `account-index.ts`) plus the
 * PROPOSE entries they reference. The member portal runs this in the browser on entries whose
 * inclusion it has verified.
 *
 * It does not re-check signatures, roles or approvals. Every committed entry was accepted by
 * the full rules engine on at least 2 witnesses before they cosigned it, and the portal checks
 * those cosignatures. Here we only compute effects, so the fold needs no keys, no policy beyond
 * the proposal lifetime, and no entries about other accounts.
 *
 * What it cannot know from these entries alone, it reports instead of guessing:
 * - `missingSeqs`: a referenced entry (a proposal, a reversal target) that was not supplied;
 * - `predecessors`: accounts whose balance moved into this one by a card replacement
 *   (ACCOUNT_REKEY); the caller fetches their entries too and calls again with all of them.
 */
import { BODY_SCHEMAS, parseInstant, zEntry, type Action } from "@saakshi/shared";
import { must } from "./state.ts";

export type AccountViewStatus = "NONE" | "PENDING" | "OPEN" | "CLOSED";
export type ViewProposalStatus = "OPEN" | "EXECUTED" | "CANCELLED" | "VETOED" | "EXPIRED";

export interface ViewProposal {
  seq: number;
  action: Action;
  status: ViewProposalStatus;
  approvals: number;
  /** When the proposal was made: the inclusion time if known, else the signing time. */
  proposedAt: number;
  /** proposedAt + proposal lifetime. An estimate when only signing times are known. */
  expiresAt: number;
  closedSeq?: number;
}

export interface ViewLoan {
  loanId: string;
  principal: bigint;
  outstanding: bigint;
  disbursedSeq: number;
}

export interface HistoryRow {
  seq: number;
  kind: string;
  keyId: string;
  signedAt: string;
  /** Change to this account's balance caused by this entry (0 for approvals etc.). */
  delta: bigint;
  /** The proposal this entry belongs to (APPROVE / EXECUTE / ... or the PROPOSE itself). */
  proposalSeq?: number;
  /** Set on entries later undone by an executed REVERSAL: the EXECUTE seq that undid it. */
  reversedBy?: number;
}

export interface AccountView {
  accountRef: string;
  status: AccountViewStatus;
  balance: bigint;
  /** Amounts held by live (open, not expired) withdrawal proposals. */
  holds: bigint;
  available: bigint;
  openedSeq?: number;
  /** The account that replaced this one (card replacement), if any. */
  successor?: string;
  loans: ViewLoan[];
  proposals: ViewProposal[];
  history: HistoryRow[];
  missingSeqs: number[];
  predecessors: string[];
}

export interface AccountViewInput {
  accountRef: string;
  /** Wire entries (as served by a witness), in any order; duplicates are ignored. */
  entries: readonly unknown[];
  /** "Now" for expiry, in ms (the portal uses the verified checkpoint's timestamp). */
  nowMs: number;
  proposalTtlSec: number;
  /** Inclusion time per seq, when known (tests, witnesses). Otherwise the signing time. */
  includedAt?: ReadonlyMap<number, number>;
}

type Effect =
  | { type: "DEPOSIT" | "WITHDRAWAL"; accountRef: string; amount: bigint }
  | { type: "REPAYMENT"; loanId: string; amount: bigint; source: "CASH" | "ACCOUNT" };

interface Parsed {
  seq: number;
  kind: string;
  keyId: string;
  signedAt: string;
  body: Record<string, unknown>;
}

function parse(entry: unknown): Parsed | null {
  const e = zEntry.safeParse(entry);
  if (!e.success) return null;
  const { kind, keyId, signedAt } = e.data.signed;
  const body = BODY_SCHEMAS[kind].safeParse(e.data.signed.body);
  if (!body.success) return null;
  return { seq: e.data.seq, kind, keyId, signedAt, body: body.data };
}

/** Throws only on an entry that does not parse (it cannot have been committed). */
export function accountView(input: AccountViewInput): AccountView {
  const { accountRef, nowMs, proposalTtlSec, includedAt } = input;
  const bySeq = new Map<number, Parsed>();
  for (const raw of input.entries) {
    const p = parse(raw);
    if (p === null) throw new TypeError("accountView: entry does not parse");
    bySeq.set(p.seq, p);
  }
  const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);

  const balances = new Map<string, bigint>();
  const status = new Map<string, "OPEN" | "CLOSED">();
  const opened = new Map<string, number>();
  const successor = new Map<string, string>();
  const loans = new Map<string, ViewLoan & { borrower: string }>();
  const proposals = new Map<number, ViewProposal>();
  const effects = new Map<number, Effect>();
  const missing = new Set<number>();
  const predecessors = new Set<string>();
  const history: HistoryRow[] = [];
  const reversedBy = new Map<number, number>();
  /** The account a REVERSAL proposal concerns, from its target effect when it was proposed. */
  const reversalAccount = new Map<number, string | null>();

  const add = (ref: string, d: bigint) => balances.set(ref, (balances.get(ref) ?? 0n) + d);
  // signedAt was validated by zEntry, so it always parses.
  const timeOf = (p: Parsed) =>
    includedAt?.get(p.seq) ?? must(parseInstant(p.signedAt), "signing time");

  function inverse(effect: Effect): void {
    switch (effect.type) {
      case "DEPOSIT":
        add(effect.accountRef, -effect.amount);
        return;
      case "WITHDRAWAL":
        add(effect.accountRef, effect.amount);
        return;
      case "REPAYMENT": {
        const loan = loans.get(effect.loanId);
        if (loan === undefined) return;
        loan.outstanding += effect.amount;
        if (effect.source === "ACCOUNT") add(loan.borrower, effect.amount);
        return;
      }
    }
  }

  function execute(seq: number, action: Action): void {
    switch (action.type) {
      case "WITHDRAWAL":
        add(action.accountRef, -action.amountPaisa);
        effects.set(seq, {
          type: "WITHDRAWAL",
          accountRef: action.accountRef,
          amount: action.amountPaisa,
        });
        return;
      case "LOAN_DISBURSE":
        loans.set(action.loanId, {
          loanId: action.loanId,
          borrower: action.borrowerAccountRef,
          principal: action.amountPaisa,
          outstanding: action.amountPaisa,
          disbursedSeq: seq,
        });
        add(action.borrowerAccountRef, action.amountPaisa);
        return;
      case "REVERSAL": {
        const effect = effects.get(action.targetSeq);
        if (effect === undefined) missing.add(action.targetSeq);
        else inverse(effect);
        reversedBy.set(action.targetSeq, seq);
        return;
      }
      case "ACCOUNT_OPEN":
        status.set(action.accountRef, "OPEN");
        opened.set(action.accountRef, seq);
        balances.set(action.accountRef, 0n);
        return;
      case "ACCOUNT_REKEY": {
        const from = action.oldAccountRef;
        const to = action.newAccountRef;
        if (!status.has(from)) predecessors.add(from);
        balances.set(to, balances.get(from) ?? 0n);
        balances.set(from, 0n);
        status.set(to, "OPEN");
        opened.set(to, seq);
        status.set(from, "CLOSED");
        successor.set(from, to);
        for (const loan of loans.values()) if (loan.borrower === from) loan.borrower = to;
        return;
      }
      default:
        return; // CASH_COUNT and governance do not touch member accounts
    }
  }

  for (const p of ordered) {
    const before = balances.get(accountRef) ?? 0n;
    const b = p.body;
    let proposalSeq: number | undefined;
    switch (p.kind) {
      case "DEPOSIT":
      case "WITHDRAWAL": {
        const ref = b["accountRef"] as string;
        const amount = b["amountPaisa"] as bigint;
        add(ref, p.kind === "DEPOSIT" ? amount : -amount);
        effects.set(p.seq, { type: p.kind, accountRef: ref, amount });
        break;
      }
      case "LOAN_REPAYMENT": {
        const loanId = b["loanId"] as string;
        const amount = b["amountPaisa"] as bigint;
        const source = b["source"] as "CASH" | "ACCOUNT";
        const loan = loans.get(loanId);
        if (loan === undefined) break;
        loan.outstanding -= amount;
        if (source === "ACCOUNT") add(loan.borrower, -amount);
        effects.set(p.seq, { type: "REPAYMENT", loanId, amount, source });
        break;
      }
      case "PROPOSE": {
        const proposedAt = timeOf(p);
        proposals.set(p.seq, {
          seq: p.seq,
          action: b["action"] as Action,
          status: "OPEN",
          approvals: 0,
          proposedAt,
          expiresAt: proposedAt + proposalTtlSec * 1000,
        });
        proposalSeq = p.seq;
        const action = b["action"] as Action;
        if (action.type === "REVERSAL") {
          const effect = effects.get(action.targetSeq);
          if (effect === undefined) missing.add(action.targetSeq);
          reversalAccount.set(
            p.seq,
            effect === undefined
              ? null
              : effect.type === "REPAYMENT"
                ? (loans.get(effect.loanId)?.borrower ?? null)
                : effect.accountRef,
          );
        }
        break;
      }
      case "APPROVE":
      case "VETO":
      case "CANCEL":
      case "EXECUTE": {
        proposalSeq = b["proposalSeq"] as number;
        const proposal = proposals.get(proposalSeq);
        if (proposal === undefined) {
          missing.add(proposalSeq);
          break;
        }
        if (p.kind === "APPROVE") {
          proposal.approvals += 1;
          break;
        }
        proposal.status =
          p.kind === "EXECUTE" ? "EXECUTED" : p.kind === "VETO" ? "VETOED" : "CANCELLED";
        proposal.closedSeq = p.seq;
        if (p.kind === "EXECUTE") execute(p.seq, proposal.action);
        break;
      }
      default:
        break; // GENESIS
    }
    const row: HistoryRow = {
      seq: p.seq,
      kind: p.kind,
      keyId: p.keyId,
      signedAt: p.signedAt,
      delta: (balances.get(accountRef) ?? 0n) - before,
    };
    if (proposalSeq !== undefined) row.proposalSeq = proposalSeq;
    history.push(row);
  }
  for (const row of history) {
    const by = reversedBy.get(row.seq);
    if (by !== undefined) row.reversedBy = by;
  }

  const live = (p: ViewProposal) => p.status === "OPEN" && nowMs <= p.expiresAt;
  const touching = [...proposals.values()].filter((p) =>
    p.action.type === "REVERSAL"
      ? // Unknown target (missing entry): keep it visible rather than hide it.
        (reversalAccount.get(p.seq) ?? accountRef) === accountRef
      : actionTouches(p.action, accountRef),
  );
  for (const p of touching) if (p.status === "OPEN" && !live(p)) p.status = "EXPIRED";
  const holds = touching
    .filter((p) => p.status === "OPEN" && p.action.type === "WITHDRAWAL")
    .reduce((sum, p) => sum + (p.action as { amountPaisa: bigint }).amountPaisa, 0n);

  const own = status.get(accountRef);
  const pendingOpen = touching.some((p) => p.action.type === "ACCOUNT_OPEN" && p.status === "OPEN");
  const balance = balances.get(accountRef) ?? 0n;
  const view: AccountView = {
    accountRef,
    status: own ?? (pendingOpen ? "PENDING" : "NONE"),
    balance,
    holds,
    available: balance - holds,
    loans: [...loans.values()]
      .filter((l) => l.borrower === accountRef)
      .map((l) => ({
        loanId: l.loanId,
        principal: l.principal,
        outstanding: l.outstanding,
        disbursedSeq: l.disbursedSeq,
      })),
    proposals: touching,
    history,
    // Entries are folded in seq order and only refer back, so anything missing is absent.
    missingSeqs: [...missing].sort((a, b) => a - b),
    predecessors: [...predecessors].sort(),
  };
  const openedSeq = opened.get(accountRef);
  if (openedSeq !== undefined) view.openedSeq = openedSeq;
  const next = successor.get(accountRef);
  if (next !== undefined) view.successor = next;
  return view;
}

/** Whether a (non-reversal) proposal's action concerns this account. */
function actionTouches(action: Action, ref: string): boolean {
  switch (action.type) {
    case "WITHDRAWAL":
    case "ACCOUNT_OPEN":
      return action.accountRef === ref;
    case "LOAN_DISBURSE":
      return action.borrowerAccountRef === ref;
    case "ACCOUNT_REKEY":
      return action.oldAccountRef === ref || action.newAccountRef === ref;
    default:
      return false;
  }
}
