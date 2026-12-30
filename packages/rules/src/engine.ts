/**
 * The ledger rules engine (Spec 02). Pure and deterministic: no I/O, clocks or randomness.
 *
 * `applyEntry` either applies an entry to `state` (mutating it) or returns a rejection code and
 * leaves `state` untouched. Every handler runs ALL of its checks before returning a `commit`
 * closure, and closures never fail, so a rejection can never leave a half-applied state.
 */
import { base64urlnopad } from "@scure/base";
import {
  BODY_SCHEMAS,
  parseInstant,
  verifyEntrySignature,
  zEntry,
  zPolicy,
  type DepositBody,
  type EntryKind,
  type GenesisBody,
  type LoanRepaymentBody,
  type SignedJson,
  type WithdrawalBody,
} from "@saakshi/shared";
import { accept, reject, type Outcome, type RejectionCode } from "./codes.ts";
import { isValidRoleOrg, mayUseKind } from "./permissions.ts";
import {
  handleApprove,
  handleCancel,
  handleExecute,
  handlePropose,
  handleVeto,
} from "./proposals.ts";
import {
  addTo,
  available,
  directPaidToday,
  ledgerDay,
  must,
  type KeyRecord,
  type State,
} from "./state.ts";

export interface ApplyContext {
  /** Timestamp of the checkpoint that first includes the entry (Spec 03 §3). */
  readonly now: string;
  /**
   * Set ONLY when replaying stored entries whose hashes were just checked against a checkpoint
   * root that was signed after these signatures were verified (ADR-0019). Skips the Ed25519
   * check and nothing else. Never set it for an entry received from outside.
   */
  readonly signatureAlreadyVerified?: boolean;
}

export type ApplyResult =
  { readonly ok: true } | { readonly ok: false; readonly code: RejectionCode };

export interface Signer extends KeyRecord {
  keyId: string;
}

/** Everything a kind handler needs. */
export interface HandlerContext {
  state: State;
  seq: number;
  signer: Signer;
  nowMs: number;
}

/** Applies one entry. Throws only on programmer error (invalid `ctx.now`). */
export function applyEntry(state: State, entry: unknown, ctx: ApplyContext): ApplyResult {
  const nowMs = parseInstant(ctx.now);
  if (nowMs === null) throw new RangeError(`ctx.now is not a valid instant: ${ctx.now}`);

  const parsed = zEntry.safeParse(entry);
  if (!parsed.success) return reject("bad-body");
  const { seq, signed, sig } = parsed.data;
  // Verify the signature over the exact wire form (amounts as strings), not the parsed form.
  const wireSigned = (entry as { signed: SignedJson }).signed;

  const verified = ctx.signatureAlreadyVerified === true;
  const outcome =
    signed.kind === "GENESIS" || state.nextSeq === 0
      ? checkGenesis(state, seq, signed.kind, wireSigned, sig, nowMs, verified)
      : checkEntry(state, seq, wireSigned, sig, nowMs, verified);
  if (!outcome.ok) return outcome;

  outcome.commit();
  state.usedIntents.add(signed.intentId);
  state.nextSeq = seq + 1;
  return { ok: true };
}

function checkTime(state: State, signedAt: string, nowMs: number): boolean {
  const policy = must(state.policy, "policy");
  const at = parseInstant(signedAt);
  if (at === null) return false;
  return nowMs - policy.maxSignLagSec * 1000 <= at && at <= nowMs + policy.maxClockSkewSec * 1000;
}

function checkEntry(
  state: State,
  seq: number,
  signed: SignedJson,
  sig: string,
  nowMs: number,
  verified: boolean,
): Outcome {
  // Envelope checks 1-8 (Spec 02 §2), in order.
  if (signed.logId !== state.logId) return reject("wrong-log");
  if (seq !== state.nextSeq) return reject("bad-seq");
  if (state.usedIntents.has(signed.intentId)) return reject("replay");
  const key = state.registry.get(signed.keyId);
  if (key === undefined) return reject("unknown-key");
  if (key.status !== "ACTIVE") return reject("revoked-key");
  if (!verified && !verifyEntrySignature(signed, sig, key.publicKey))
    return reject("bad-signature");
  if (!checkTime(state, signed.signedAt, nowMs)) return reject("stale-or-future");
  if (!mayUseKind(key.role, signed.kind)) return reject("forbidden-role");

  const ctx: HandlerContext = { state, seq, signer: { ...key, keyId: signed.keyId }, nowMs };
  const body = signed.body;
  switch (signed.kind) {
    case "DEPOSIT":
      return withBody(BODY_SCHEMAS.DEPOSIT, body, (b) => deposit(ctx, b));
    case "WITHDRAWAL":
      return withBody(BODY_SCHEMAS.WITHDRAWAL, body, (b) => withdrawal(ctx, b));
    case "LOAN_REPAYMENT":
      return withBody(BODY_SCHEMAS.LOAN_REPAYMENT, body, (b) => loanRepayment(ctx, b));
    case "PROPOSE":
      return withBody(BODY_SCHEMAS.PROPOSE, body, (b) => handlePropose(ctx, b.action));
    case "APPROVE":
      return withBody(BODY_SCHEMAS.APPROVE, body, (b) => handleApprove(ctx, b.proposalSeq));
    case "VETO":
      return withBody(BODY_SCHEMAS.VETO, body, (b) => handleVeto(ctx, b.proposalSeq));
    case "CANCEL":
      return withBody(BODY_SCHEMAS.CANCEL, body, (b) => handleCancel(ctx, b.proposalSeq));
    case "EXECUTE":
      return withBody(BODY_SCHEMAS.EXECUTE, body, (b) => handleExecute(ctx, b.proposalSeq));
    case "GENESIS":
      return reject("bad-seq"); // unreachable: GENESIS is routed to checkGenesis
  }
}

interface SafeParser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

/** Envelope check 8: strict body schema. */
function withBody<T>(schema: SafeParser<T>, body: unknown, handler: (b: T) => Outcome): Outcome {
  const r = schema.safeParse(body);
  return r.success ? handler(r.data) : reject("bad-body");
}

// ---------------------------------------------------------------------------
// GENESIS (seq 0 only)

function checkGenesis(
  state: State,
  seq: number,
  kind: EntryKind,
  signed: SignedJson,
  sig: string,
  nowMs: number,
  verified: boolean,
): Outcome {
  if (signed.logId !== state.logId) return reject("wrong-log");
  if (seq !== 0 || state.nextSeq !== 0 || kind !== "GENESIS") return reject("bad-seq");
  const r = BODY_SCHEMAS.GENESIS.safeParse(signed.body);
  if (!r.success) return reject("bad-body");
  const body: GenesisBody = r.data;

  const signerSpec = body.initialKeys.find((k) => k.keyId === signed.keyId);
  if (signerSpec === undefined) return reject("unknown-key");
  const publicKey = base64urlnopad.decode(signerSpec.publicKey);
  if (!verified && !verifyEntrySignature(signed, sig, publicKey)) return reject("bad-signature");
  if (signerSpec.role !== "GOVERNOR") return reject("forbidden-role");
  if (body.logId !== state.logId) return reject("genesis-mismatch");

  const policy = zPolicy.safeParse(body.policy);
  if (!policy.success) return reject("invalid-policy");
  // Time check uses the genesis policy itself.
  const p = policy.data;
  const at = parseInstant(signed.signedAt);
  if (at === null || nowMs - p.maxSignLagSec * 1000 > at || at > nowMs + p.maxClockSkewSec * 1000) {
    return reject("stale-or-future");
  }

  const keyIds = new Set<string>();
  const persons = new Set<string>();
  for (const k of body.initialKeys) {
    if (keyIds.has(k.keyId)) return reject("key-exists");
    if (persons.has(k.personId)) return reject("person-has-key");
    if (!isValidRoleOrg(k.role, k.orgId, k.branchId)) return reject("role-org-mismatch");
    keyIds.add(k.keyId);
    persons.add(k.personId);
  }
  const witnessIds = new Set(body.witnesses.map((w) => w.id));
  if (witnessIds.size !== body.witnesses.length) return reject("bad-body");

  return accept(() => {
    state.policy = p;
    for (const w of body.witnesses) state.witnesses.set(w.id, base64urlnopad.decode(w.publicKey));
    for (const k of body.initialKeys) {
      const record: KeyRecord = {
        publicKey: base64urlnopad.decode(k.publicKey),
        role: k.role,
        personId: k.personId,
        orgId: k.orgId,
        status: "ACTIVE",
        addedSeq: 0,
      };
      if (k.branchId !== undefined) record.branchId = k.branchId;
      state.registry.set(k.keyId, record);
      state.activeKeyByPerson.set(k.personId, k.keyId);
    }
  });
}

// ---------------------------------------------------------------------------
// Direct kinds

/** TELLER and MANAGER keys always carry a branch (enforced by isValidRoleOrg). */
function branchOf(signer: Signer): string {
  return must(signer.branchId, "branch of cash-handling key");
}

function deposit(ctx: HandlerContext, b: DepositBody): Outcome {
  const { state, seq, signer } = ctx;
  const account = state.accounts.get(b.accountRef);
  if (account?.status !== "OPEN") return reject("account-not-open");
  const branchId = branchOf(signer);
  return accept(() => {
    account.balance += b.amountPaisa;
    addTo(state.vault, branchId, b.amountPaisa);
    state.effects.set(seq, {
      type: "DEPOSIT",
      accountRef: b.accountRef,
      amount: b.amountPaisa,
      branchId,
    });
  });
}

function withdrawal(ctx: HandlerContext, b: WithdrawalBody): Outcome {
  const { state, seq, signer, nowMs } = ctx;
  const account = state.accounts.get(b.accountRef);
  if (account?.status !== "OPEN") return reject("account-not-open");
  const policy = must(state.policy, "policy");
  const tier0 = must(policy.withdrawalTiers[0], "tier 0").maxPaisa ?? 0n;
  if (b.amountPaisa > tier0) return reject("over-tier");
  // Per person, not per key, so a replaced key does not start a fresh allowance (ADR-0020).
  const dailyLimit = policy.dailyDirectLimitPaisa;
  const paidToday = directPaidToday(state, signer.personId, nowMs) + b.amountPaisa;
  if (dailyLimit !== undefined && paidToday > dailyLimit) return reject("over-daily-limit");
  if (available(state, b.accountRef, nowMs) < b.amountPaisa) return reject("insufficient-funds");
  const branchId = branchOf(signer);
  return accept(() => {
    account.balance -= b.amountPaisa;
    addTo(state.vault, branchId, -b.amountPaisa);
    if (dailyLimit !== undefined)
      state.directPaid.set(signer.personId, { day: ledgerDay(nowMs), total: paidToday });
    state.effects.set(seq, {
      type: "WITHDRAWAL",
      accountRef: b.accountRef,
      amount: b.amountPaisa,
      branchId,
    });
  });
}

function loanRepayment(ctx: HandlerContext, b: LoanRepaymentBody): Outcome {
  const { state, seq, signer, nowMs } = ctx;
  const loan = state.loans.get(b.loanId);
  if (loan === undefined) return reject("unknown-loan");
  if (b.amountPaisa > loan.outstanding) return reject("over-repayment");
  const borrower = state.accounts.get(loan.borrower);
  if (b.source === "ACCOUNT") {
    if (borrower?.status !== "OPEN") return reject("account-not-open");
    if (available(state, loan.borrower, nowMs) < b.amountPaisa) return reject("insufficient-funds");
  }
  const branchId = branchOf(signer);
  return accept(() => {
    if (b.source === "ACCOUNT" && borrower !== undefined) borrower.balance -= b.amountPaisa;
    else addTo(state.vault, branchId, b.amountPaisa);
    loan.outstanding -= b.amountPaisa;
    addTo(state.outstandingByBorrower, loan.borrower, -b.amountPaisa);
    state.effects.set(seq, {
      type: "REPAYMENT",
      loanId: b.loanId,
      amount: b.amountPaisa,
      source: b.source,
      branchId,
    });
  });
}
