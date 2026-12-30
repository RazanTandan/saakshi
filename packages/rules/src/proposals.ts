/** Multi-party actions as on-log proposals (Spec 02 §4-§6). */
import { base64urlnopad } from "@scure/base";
import { zPolicy, type Action, type Policy, type Role, type RoleReq } from "@saakshi/shared";
import { accept, reject, type Outcome } from "./codes.ts";
import type { HandlerContext } from "./engine.ts";
import { isValidRoleOrg, mayPropose } from "./permissions.ts";
import {
  activeHolds,
  addTo,
  available,
  isExpired,
  isLive,
  type Effect,
  type Flag,
  type KeyRecord,
  type Proposal,
  type ProposalStatus,
  must,
  type State,
} from "./state.ts";

interface Terms {
  flags: Flag[];
  required: RoleReq[];
  timelockSec: number;
  vetoBy: Role[];
}

function terms(
  required: RoleReq[],
  timelockSec = 0,
  vetoBy: Role[] = [],
  flags: Flag[] = [],
): Terms {
  return { flags, required, timelockSec, vetoBy };
}

function policyOf(state: State): Policy {
  return must(state.policy, "policy");
}

// ---------------------------------------------------------------------------
// Checks shared by PROPOSE and EXECUTE ("state may have changed", Spec 02 §6)

/** Returns a rejection, or null if the action is currently allowed. */
function recheck(
  state: State,
  action: Action,
  nowMs: number,
  atExecute: Proposal | null,
): Outcome | null {
  switch (action.type) {
    case "WITHDRAWAL": {
      if (state.accounts.get(action.accountRef)?.status !== "OPEN")
        return reject("account-not-open");
      // At execute time this proposal's own hold is already counted in `available`.
      const need = atExecute === null ? action.amountPaisa : 0n;
      if (available(state, action.accountRef, nowMs) < need) return reject("insufficient-funds");
      return null;
    }
    case "LOAN_DISBURSE":
      if (state.accounts.get(action.borrowerAccountRef)?.status !== "OPEN") {
        return reject("account-not-open");
      }
      if (state.loans.has(action.loanId)) return reject("loan-exists");
      if (atExecute !== null && !atExecute.flags.includes("EXPOSURE_LIMIT")) {
        const after =
          (state.outstandingByBorrower.get(action.borrowerAccountRef) ?? 0n) + action.amountPaisa;
        if (after > policyOf(state).exposureLimitPaisa) return reject("exposure-changed");
      }
      return null;
    case "REVERSAL": {
      const effect = state.effects.get(action.targetSeq);
      if (effect === undefined) return reject("not-reversible");
      if (state.reversed.has(action.targetSeq)) return reject("already-reversed");
      if (atExecute === null) {
        const pending = state.pendingReversal.get(action.targetSeq);
        const other = pending === undefined ? undefined : state.proposals.get(pending);
        if (other !== undefined && isLive(other, nowMs)) return reject("already-reversed");
        return null;
      }
      return checkInverse(state, effect, nowMs);
    }
    case "ACCOUNT_OPEN":
      return state.accounts.has(action.accountRef) ? reject("account-exists") : null;
    case "ACCOUNT_REKEY":
      if (state.accounts.get(action.oldAccountRef)?.status !== "OPEN")
        return reject("account-not-open");
      if (activeHolds(state, action.oldAccountRef, nowMs) > 0n) return reject("account-has-holds");
      if (state.accounts.has(action.newAccountRef)) return reject("account-exists");
      return null;
    case "CASH_COUNT":
      return null;
    case "GOV_ADD_KEY":
      if (state.registry.has(action.keyId)) return reject("key-exists");
      if (state.activeKeyByPerson.has(action.personId)) return reject("person-has-key");
      if (!isValidRoleOrg(action.role, action.orgId, action.branchId))
        return reject("role-org-mismatch");
      return null;
    case "GOV_REVOKE_KEY": {
      const key = state.registry.get(action.keyId);
      if (key === undefined) return reject("unknown-key");
      if (key.status !== "ACTIVE") return reject("revoked-key");
      return null;
    }
    case "GOV_SET_POLICY":
      return zPolicy.safeParse(action.policy).success ? null : reject("invalid-policy");
  }
}

function checkInverse(state: State, effect: Effect, nowMs: number): Outcome | null {
  switch (effect.type) {
    case "DEPOSIT":
      if (state.accounts.get(effect.accountRef)?.status !== "OPEN")
        return reject("account-not-open");
      if (available(state, effect.accountRef, nowMs) < effect.amount) {
        return reject("reversal-insufficient-funds");
      }
      return null;
    case "WITHDRAWAL":
      return state.accounts.get(effect.accountRef)?.status === "OPEN"
        ? null
        : reject("account-not-open");
    case "REPAYMENT": {
      const loan = state.loans.get(effect.loanId);
      if (loan === undefined) return reject("unknown-loan");
      if (effect.source === "ACCOUNT" && state.accounts.get(loan.borrower)?.status !== "OPEN") {
        return reject("account-not-open");
      }
      return null;
    }
  }
}

function applyInverse(state: State, effect: Effect): void {
  switch (effect.type) {
    case "DEPOSIT": {
      const account = state.accounts.get(effect.accountRef);
      if (account !== undefined) account.balance -= effect.amount;
      addTo(state.vault, effect.branchId, -effect.amount);
      return;
    }
    case "WITHDRAWAL": {
      const account = state.accounts.get(effect.accountRef);
      if (account !== undefined) account.balance += effect.amount;
      addTo(state.vault, effect.branchId, effect.amount);
      return;
    }
    case "REPAYMENT": {
      const loan = state.loans.get(effect.loanId);
      if (loan === undefined) return;
      loan.outstanding += effect.amount;
      addTo(state.outstandingByBorrower, loan.borrower, effect.amount);
      const borrower = state.accounts.get(loan.borrower);
      if (effect.source === "ACCOUNT" && borrower !== undefined) borrower.balance += effect.amount;
      else addTo(state.vault, effect.branchId, -effect.amount);
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Approval requirements and timing (Spec 02 §5)

/**
 * The flags of a loan proposal (Spec 01 J6). Exported so a client can preview them with the same
 * code the sequencer and the witnesses apply: RELATED_PARTY as declared; LARGE above the tier-1
 * withdrawal limit; EXPOSURE_LIMIT when the borrower's outstanding plus this loan exceeds the limit.
 */
export function loanFlags(
  policy: Policy,
  loan: { amountPaisa: bigint; relatedParty: boolean },
  outstandingPaisa: bigint,
): Flag[] {
  const flags: Flag[] = [];
  if (loan.relatedParty) flags.push("RELATED_PARTY");
  const largeAbove = must(policy.withdrawalTiers[1], "tier 1").maxPaisa;
  if (largeAbove !== null && loan.amountPaisa > largeAbove) flags.push("LARGE");
  if (outstandingPaisa + loan.amountPaisa > policy.exposureLimitPaisa) flags.push("EXPOSURE_LIMIT");
  return flags;
}

function termsFor(state: State, action: Action): Terms {
  const policy = policyOf(state);
  switch (action.type) {
    case "WITHDRAWAL": {
      // The last tier is unbounded (policy schema), so a tier always matches.
      const i = policy.withdrawalTiers.findIndex(
        (t) => t.maxPaisa === null || action.amountPaisa <= t.maxPaisa,
      );
      // Tier 0 needs no approvals, so proposing a small amount would walk around the daily
      // limit. Under a limit, a proposed withdrawal needs at least tier 1's approvals.
      const lowest = policy.dailyDirectLimitPaisa === undefined ? 0 : 1;
      const tier = must(policy.withdrawalTiers[Math.max(i, lowest)], "withdrawal tier");
      return terms(tier.require, tier.timelockSec ?? 0, tier.vetoBy ?? []);
    }
    case "LOAN_DISBURSE": {
      const outstanding = state.outstandingByBorrower.get(action.borrowerAccountRef) ?? 0n;
      const flags = loanFlags(policy, action, outstanding);
      if (flags.length === 0) return terms(policy.loan.require);
      return terms(
        [...policy.loan.require, ...policy.loan.flaggedExtra],
        policy.loan.flaggedTimelockSec,
        policy.loan.vetoBy,
        flags,
      );
    }
    case "REVERSAL":
      return terms(policy.reversal);
    case "ACCOUNT_OPEN":
      return terms(policy.accountOpen);
    case "ACCOUNT_REKEY":
      return terms(policy.accountRekey);
    case "CASH_COUNT":
      return terms(policy.cashCount);
    case "GOV_ADD_KEY":
    case "GOV_SET_POLICY":
      return terms(policy.governance.require, policy.governance.timelockSec);
    case "GOV_REVOKE_KEY":
      return terms(policy.governance.require, policy.governance.revokeTimelockSec);
  }
}

// ---------------------------------------------------------------------------
// Handlers

export function handlePropose(ctx: HandlerContext, action: Action): Outcome {
  const { state, seq, signer, nowMs } = ctx;
  if (!mayPropose(signer.role, action, state)) return reject("forbidden-role");
  const failed = recheck(state, action, nowMs, null);
  if (failed !== null) return failed;
  const t = termsFor(state, action);
  const policy = policyOf(state);
  return accept(() => {
    const proposal: Proposal = {
      seq,
      proposerKey: signer.keyId,
      proposerPerson: signer.personId,
      action,
      flags: t.flags,
      required: t.required,
      approvals: [],
      proposedAt: nowMs,
      eta: nowMs + t.timelockSec * 1000,
      expiresAt: nowMs + policy.proposalTtlSec * 1000,
      vetoBy: t.timelockSec > 0 ? t.vetoBy : [],
      status: "OPEN",
    };
    state.proposals.set(seq, proposal);
    if (action.type === "WITHDRAWAL") {
      const set = state.holdsByAccount.get(action.accountRef) ?? new Set<number>();
      set.add(seq);
      state.holdsByAccount.set(action.accountRef, set);
    }
    if (action.type === "REVERSAL") state.pendingReversal.set(action.targetSeq, seq);
  });
}

/** Finds an unfilled requirement slot for the signer, or -1 (greedy, Spec 02 §5). */
function findSlot(p: Proposal, role: Role, orgId: string): number {
  return p.required.findIndex((req, i) => {
    if (req.role !== role) return false;
    const filled = p.approvals.filter((a) => a.slot === i);
    if (filled.length >= req.count) return false;
    return req.distinctOrgs !== true || !filled.some((a) => a.orgId === orgId);
  });
}

function openProposal(state: State, proposalSeq: number, nowMs: number): Proposal | Outcome {
  const p = state.proposals.get(proposalSeq);
  if (p?.status !== "OPEN") return reject("not-open");
  if (isExpired(p, nowMs)) return reject("expired");
  return p;
}

function isOutcome(value: Proposal | Outcome): value is Outcome {
  return "ok" in value;
}

/**
 * Whether this person could approve now (same checks as APPROVE, without a signed entry).
 * Used by approval inboxes; the engine stays the authority when the APPROVE arrives.
 */
export function canApprove(
  p: Proposal,
  signer: { personId: string; role: Role; orgId: string },
  nowMs: number,
): boolean {
  if (!isLive(p, nowMs)) return false;
  if (signer.personId === p.proposerPerson) return false;
  if (p.approvals.some((a) => a.personId === signer.personId)) return false;
  return findSlot(p, signer.role, signer.orgId) >= 0;
}

/** OPEN, fully approved and past its time-lock: EXECUTE would pass these checks. */
export function isReady(p: Proposal, nowMs: number): boolean {
  return isLive(p, nowMs) && isFullyApproved(p) && nowMs >= p.eta;
}

export function handleApprove(ctx: HandlerContext, proposalSeq: number): Outcome {
  const { state, signer, nowMs } = ctx;
  const p = openProposal(state, proposalSeq, nowMs);
  if (isOutcome(p)) return p;
  if (signer.personId === p.proposerPerson) return reject("self-approval");
  if (p.approvals.some((a) => a.personId === signer.personId)) return reject("duplicate-approval");
  const slot = findSlot(p, signer.role, signer.orgId);
  if (slot < 0) return reject("role-not-required");
  return accept(() => {
    p.approvals.push({
      keyId: signer.keyId,
      personId: signer.personId,
      role: signer.role,
      orgId: signer.orgId,
      slot,
    });
  });
}

function close(
  state: State,
  p: Proposal,
  status: ProposalStatus,
  seq: number,
  nowMs: number,
): void {
  p.status = status;
  p.closedSeq = seq;
  p.closedAt = nowMs;
  if (p.action.type === "WITHDRAWAL") {
    const set = state.holdsByAccount.get(p.action.accountRef);
    set?.delete(p.seq);
    if (set?.size === 0) state.holdsByAccount.delete(p.action.accountRef);
  }
  if (p.action.type === "REVERSAL" && state.pendingReversal.get(p.action.targetSeq) === p.seq) {
    state.pendingReversal.delete(p.action.targetSeq);
  }
}

export function handleVeto(ctx: HandlerContext, proposalSeq: number): Outcome {
  const { state, seq, signer, nowMs } = ctx;
  const p = openProposal(state, proposalSeq, nowMs);
  if (isOutcome(p)) return p;
  if (p.vetoBy.length === 0) return reject("not-vetoable");
  if (!p.vetoBy.includes(signer.role)) return reject("forbidden-role");
  if (nowMs >= p.eta) return reject("veto-window-closed");
  return accept(() => {
    close(state, p, "VETOED", seq, nowMs);
  });
}

export function handleCancel(ctx: HandlerContext, proposalSeq: number): Outcome {
  const { state, seq, signer, nowMs } = ctx;
  const p = state.proposals.get(proposalSeq);
  if (p?.status !== "OPEN") return reject("not-open");
  if (signer.personId !== p.proposerPerson && signer.role !== "MANAGER") {
    return reject("forbidden-role");
  }
  return accept(() => {
    close(state, p, "CANCELLED", seq, nowMs);
  });
}

/** Every required approval is in (the time-lock may still be running). */
export function isFullyApproved(p: Proposal): boolean {
  return p.required.every((req, i) => p.approvals.filter((a) => a.slot === i).length >= req.count);
}

export function handleExecute(ctx: HandlerContext, proposalSeq: number): Outcome {
  const { state, seq, signer, nowMs } = ctx;
  const p = openProposal(state, proposalSeq, nowMs);
  if (isOutcome(p)) return p;
  if (!isFullyApproved(p)) return reject("insufficient-approvals");
  if (nowMs < p.eta) return reject("timelock-active");
  if (!mayPropose(signer.role, p.action, state)) return reject("forbidden-role");
  const failed = recheck(state, p.action, nowMs, p);
  if (failed !== null) return failed;
  const action = p.action;
  return accept(() => {
    executeEffects(ctx, action);
    close(state, p, "EXECUTED", seq, nowMs);
  });
}

function executeEffects(ctx: HandlerContext, action: Action): void {
  const { state, seq, signer } = ctx;
  switch (action.type) {
    case "WITHDRAWAL": {
      const account = must(state.accounts.get(action.accountRef), "account");
      const branchId = must(signer.branchId, "executor branch");
      account.balance -= action.amountPaisa;
      addTo(state.vault, branchId, -action.amountPaisa);
      state.effects.set(seq, {
        type: "WITHDRAWAL",
        accountRef: action.accountRef,
        amount: action.amountPaisa,
        branchId,
      });
      return;
    }
    case "LOAN_DISBURSE": {
      const borrower = must(state.accounts.get(action.borrowerAccountRef), "borrower");
      state.loans.set(action.loanId, {
        borrower: action.borrowerAccountRef,
        principal: action.amountPaisa,
        outstanding: action.amountPaisa,
        disbursedSeq: seq,
      });
      borrower.balance += action.amountPaisa;
      addTo(state.outstandingByBorrower, action.borrowerAccountRef, action.amountPaisa);
      return;
    }
    case "REVERSAL": {
      applyInverse(state, must(state.effects.get(action.targetSeq), "reversal target"));
      state.reversed.add(action.targetSeq);
      return;
    }
    case "ACCOUNT_OPEN":
      state.accounts.set(action.accountRef, { status: "OPEN", balance: 0n, openedSeq: seq });
      return;
    case "ACCOUNT_REKEY": {
      const old = must(state.accounts.get(action.oldAccountRef), "old account");
      state.accounts.set(action.newAccountRef, {
        status: "OPEN",
        balance: old.balance,
        openedSeq: seq,
      });
      old.balance = 0n;
      old.status = "CLOSED";
      for (const loan of state.loans.values()) {
        if (loan.borrower === action.oldAccountRef) loan.borrower = action.newAccountRef;
      }
      const outstanding = state.outstandingByBorrower.get(action.oldAccountRef);
      if (outstanding !== undefined) {
        state.outstandingByBorrower.delete(action.oldAccountRef);
        state.outstandingByBorrower.set(action.newAccountRef, outstanding);
      }
      return;
    }
    case "CASH_COUNT":
      state.cashVariances.push({
        seq,
        branchId: action.branchId,
        expected: state.vault.get(action.branchId) ?? 0n,
        counted: action.countedPaisa,
      });
      return;
    case "GOV_ADD_KEY": {
      const record: KeyRecord = {
        publicKey: base64urlnopad.decode(action.publicKey),
        role: action.role,
        personId: action.personId,
        orgId: action.orgId,
        status: "ACTIVE",
        addedSeq: seq,
      };
      if (action.branchId !== undefined) record.branchId = action.branchId;
      state.registry.set(action.keyId, record);
      state.activeKeyByPerson.set(action.personId, action.keyId);
      return;
    }
    case "GOV_REVOKE_KEY": {
      const key = must(state.registry.get(action.keyId), "key");
      key.status = "REVOKED";
      state.activeKeyByPerson.delete(key.personId);
      return;
    }
    case "GOV_SET_POLICY":
      state.policy = zPolicy.parse(action.policy);
      return;
  }
}
