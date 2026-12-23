/**
 * Which member accounts an entry touches, for the account index behind
 * `GET /v1/accounts/:ref` (Spec 03 §9). Computed against the rules state BEFORE the entry is
 * applied, so proposal-related entries resolve to their proposal's accounts.
 */
import type { Action } from "@saakshi/shared";
import type { State } from "@saakshi/rules";

function actionAccounts(state: State, action: Action): string[] {
  switch (action.type) {
    case "WITHDRAWAL":
    case "ACCOUNT_OPEN":
      return [action.accountRef];
    case "LOAN_DISBURSE":
      return [action.borrowerAccountRef];
    case "ACCOUNT_REKEY":
      return [action.oldAccountRef, action.newAccountRef];
    case "REVERSAL": {
      const effect = state.effects.get(action.targetSeq);
      if (effect === undefined) return [];
      if (effect.type === "REPAYMENT") {
        const borrower = state.loans.get(effect.loanId)?.borrower;
        return borrower === undefined ? [] : [borrower];
      }
      return [effect.accountRef];
    }
    default:
      return [];
  }
}

interface EntryLike {
  signed: { kind: string; body: unknown };
}

function field(body: unknown, key: string): unknown {
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)[key]
    : undefined;
}

/** Account refs the (already accepted) entry touches. Deduplicated. */
export function accountsTouched(entry: EntryLike, stateBefore: State): string[] {
  const { kind, body } = entry.signed;
  const out = new Set<string>();
  switch (kind) {
    case "DEPOSIT":
    case "WITHDRAWAL": {
      const ref = field(body, "accountRef");
      if (typeof ref === "string") out.add(ref);
      break;
    }
    case "LOAN_REPAYMENT": {
      const loanId = field(body, "loanId");
      const borrower =
        typeof loanId === "string" ? stateBefore.loans.get(loanId)?.borrower : undefined;
      if (borrower !== undefined) out.add(borrower);
      break;
    }
    case "PROPOSE": {
      // The rules engine accepted it, so the action parsed; re-read it from the proposal it made.
      break;
    }
    case "APPROVE":
    case "VETO":
    case "CANCEL":
    case "EXECUTE": {
      const seq = field(body, "proposalSeq");
      const proposal = typeof seq === "number" ? stateBefore.proposals.get(seq) : undefined;
      if (proposal !== undefined)
        for (const a of actionAccounts(stateBefore, proposal.action)) out.add(a);
      break;
    }
  }
  return [...out];
}

/** Accounts a freshly created proposal touches (looked up in the state AFTER the PROPOSE). */
export function proposalAccounts(
  stateAfter: State,
  proposalSeq: number,
  stateBefore: State,
): string[] {
  const proposal = stateAfter.proposals.get(proposalSeq);
  // REVERSAL targets resolve against the state the proposal was made in.
  return proposal === undefined ? [] : actionAccounts(stateBefore, proposal.action);
}
