/** Shapes of the API responses the app reads (apps/api/openapi.json). Money stays a string. */

export type StaffRole = "TELLER" | "MANAGER" | "BOARD";

export interface Staff {
  id: string;
  personId: string;
  displayName: string;
  role: StaffRole;
  orgId: string;
  branchId: string | null;
  keyId: string | null;
  keyStatus: "ACTIVE" | "PENDING" | "NONE";
  /** The on-log public key (ACTIVE) or the enrolled one (PENDING). */
  publicKey: string | null;
}

/** GET /v1/staff (MANAGER, BOARD). */
export interface StaffListItem extends Staff {
  username: string;
}

export interface TierPolicy {
  maxPaisa: string | null;
  require: { role: string; count: number }[];
  timelockSec?: number;
}

/** GET /v1/withdrawals/today: the caller's own direct withdrawals. */
export interface DirectToday {
  limitPaisa: string | null;
  paidPaisa: string;
}

export interface NetworkInfo {
  logId: string;
  quorum: number;
  witnesses: { id: string; url: string; publicKey: string }[];
  sequencerPublicKey: string;
  /** The full policy as JSON (money as strings); parse with `zPolicy` for the rules' helpers. */
  policy: { withdrawalTiers: TierPolicy[] } & Record<string, unknown>;
  demoMode: boolean;
}

export interface Health {
  db: boolean;
  mode: "normal" | "read-only";
  readOnlyReason: string | null;
  size: number;
  committedSize: number;
  pending: number;
  witnesses: { id: string; status: string; size: number | null }[];
}

export interface EntryView {
  seq: number;
  status: "committed" | "pending";
  entry: {
    seq: number;
    sig: string;
    signed: {
      kind: string;
      keyId: string;
      signedAt: string;
      intentId: string;
      body: Record<string, unknown>;
    };
  };
}

export interface LoanView {
  loanId: string;
  borrower: string;
  principal: string;
  outstanding: string;
  disbursedSeq: number;
}

export interface AccountView {
  accountRef: string;
  loans: LoanView[];
  status: "OPEN" | "CLOSED";
  balancePaisa: string;
  availablePaisa: string;
  heldPaisa: string;
  holds: { proposalSeq: number; amountPaisa: string; expiresAt: string }[];
  recentEntries: EntryView[];
}

export type ProposalState = "open" | "ready" | "executed" | "vetoed" | "cancelled" | "expired";

export interface ProposalView {
  seq: number;
  proposerKey: string;
  proposerPerson: string;
  approvals: { keyId: string; personId: string; role: string; orgId: string; slot: number }[];
  proposedAt: number;
  vetoBy: string[];
  action: { type: string; accountRef?: string; amountPaisa?: string } & Record<string, unknown>;
  flags: string[];
  eta: number;
  expiresAt: number;
  state: ProposalState;
  requirements: { role: string; count: number; approved: number }[];
  canApprove: boolean;
  committed: boolean;
}

export type MemberStatus = "PENDING" | "OPEN" | "CLOSED";

export interface MemberSummary {
  id: string;
  memberNo: string;
  fullName: string;
  fullNameNe?: string | null;
  accountRef: string;
  status: MemberStatus;
}

export interface MemberDetail extends MemberSummary {
  nidMasked: string;
  phone: string | null;
  address: string | null;
  dob: string | null;
  kycDocHash: string;
  createdAt: string;
  relatedParties: RelatedParty[];
}

export interface RelatedParty {
  insiderStaffId: string;
  relationship: string;
  declaredAt: string;
}

export interface NewMemberReply {
  id: string;
  memberNo: string;
  accountRef: string;
  kycDocHash: string;
  card: { qrPayload: string; fallbackCode: string };
}
