/** Stable rejection codes (Spec 02 §9). */
export const REJECTION_CODES = [
  "wrong-log",
  "bad-seq",
  "replay",
  "unknown-key",
  "revoked-key",
  "bad-signature",
  "stale-or-future",
  "forbidden-role",
  "bad-body",
  "account-not-open",
  "account-exists",
  "account-has-holds",
  "insufficient-funds",
  "over-tier",
  "over-daily-limit",
  "not-open",
  "expired",
  "self-approval",
  "duplicate-approval",
  "role-not-required",
  "insufficient-approvals",
  "timelock-active",
  "not-vetoable",
  "veto-window-closed",
  "not-reversible",
  "already-reversed",
  "reversal-insufficient-funds",
  "loan-exists",
  "unknown-loan",
  "over-repayment",
  "exposure-changed",
  "key-exists",
  "person-has-key",
  "role-org-mismatch",
  "invalid-policy",
  "genesis-mismatch",
] as const;

export type RejectionCode = (typeof REJECTION_CODES)[number];

export interface Rejection {
  readonly ok: false;
  readonly code: RejectionCode;
}

/** A passed check: `commit` applies the effects and MUST NOT fail. */
export interface Accepted {
  readonly ok: true;
  readonly commit: () => void;
}

export type Outcome = Rejection | Accepted;

export function reject(code: RejectionCode): Rejection {
  return { ok: false, code };
}

export function accept(commit: () => void): Accepted {
  return { ok: true, commit };
}
