/**
 * Wire schemas for ledger entries (Spec 02 §2, §4, §8). All objects are STRICT: unknown fields
 * are rejected, so a signed entry can never smuggle data the rules engine did not check.
 *
 * Money is a decimal string on the wire and a `bigint` (paisa) after parsing.
 */
import { z } from "zod";
import { base64urlnopad } from "@scure/base";
import { isInstant } from "./time.ts";

// ---------------------------------------------------------------------------
// Field formats (Spec 02 §2.1)

export const ROLES = ["TELLER", "MANAGER", "BOARD", "AUDITOR", "REGULATOR", "GOVERNOR"] as const;
export const ORGS = ["COOP", "REGULATOR", "AUDITOR", "FEDERATION"] as const;
export const ENTRY_KINDS = [
  "GENESIS",
  "DEPOSIT",
  "WITHDRAWAL",
  "LOAN_REPAYMENT",
  "PROPOSE",
  "APPROVE",
  "VETO",
  "CANCEL",
  "EXECUTE",
] as const;
export const ACTION_TYPES = [
  "WITHDRAWAL",
  "LOAN_DISBURSE",
  "REVERSAL",
  "ACCOUNT_OPEN",
  "ACCOUNT_REKEY",
  "CASH_COUNT",
  "GOV_ADD_KEY",
  "GOV_REVOKE_KEY",
  "GOV_SET_POLICY",
] as const;

export type Role = (typeof ROLES)[number];
export type OrgId = (typeof ORGS)[number];
export type EntryKind = (typeof ENTRY_KINDS)[number];
export type ActionType = (typeof ACTION_TYPES)[number];

/** Largest accepted amount: 18 digits (just under 10^18 paisa). */
const AMOUNT = /^[1-9][0-9]{0,17}$/;
const AMOUNT_OR_ZERO = /^(0|[1-9][0-9]{0,17})$/;

export const zRole = z.enum(ROLES);
export const zOrg = z.enum(ORGS);
export const zLogId = z.string().regex(/^[a-z0-9-]{3,64}$/);
/** ULID: 26 Crockford base32 characters. */
export const zUlid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
export const zKeyId = z.string().regex(/^[a-z0-9_-]{3,64}$/);
export const zLocalId = z.string().regex(/^[a-z0-9_-]{1,64}$/);
/** base64url (no padding) of a 32-byte SHA-256 (Spec 03 §6). */
export const zAccountRef = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const zSha256Hex = z.string().regex(/^[0-9a-f]{64}$/);
export const zCode = z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/);
export const zInstant = z.string().refine(isInstant, "invalid instant");
export const zSeq = z.int().min(0);
export const zAmount = z
  .string()
  .regex(AMOUNT)
  .transform((s) => BigInt(s));
export const zAmountOrZero = z
  .string()
  .regex(AMOUNT_OR_ZERO)
  .transform((s) => BigInt(s));

function isCanonicalB64url(text: string, bytes: number): boolean {
  try {
    const decoded = base64urlnopad.decode(text);
    return decoded.length === bytes && base64urlnopad.encode(decoded) === text;
  } catch {
    return false;
  }
}

export const zPublicKey = z.string().refine((s) => isCanonicalB64url(s, 32), "invalid public key");
export const zSignature = z.string().refine((s) => isCanonicalB64url(s, 64), "invalid signature");

// ---------------------------------------------------------------------------
// Envelope (Spec 02 §2). `body` is validated per kind AFTER the envelope checks.

export const zSigned = z.strictObject({
  v: z.literal(1),
  logId: zLogId,
  intentId: zUlid,
  kind: z.enum(ENTRY_KINDS),
  keyId: zKeyId,
  signedAt: zInstant,
  body: z.unknown(),
});

export const zEntry = z.strictObject({
  seq: zSeq,
  signed: zSigned,
  sig: zSignature,
});

// ---------------------------------------------------------------------------
// Policy (Spec 02 §8)

export const zRoleReq = z.strictObject({
  role: zRole,
  count: z.int().min(1).max(10),
  distinctOrgs: z.boolean().optional(),
});

const zTier = z.strictObject({
  maxPaisa: zAmount.nullable(),
  require: z.array(zRoleReq).max(10),
  timelockSec: z.int().min(0).optional(),
  vetoBy: z.array(zRole).optional(),
});

const zSeconds = z
  .int()
  .min(0)
  .max(365 * 86_400);

export const zPolicy = z
  .strictObject({
    withdrawalTiers: z.array(zTier).min(2).max(10),
    /**
     * The most one person may pay out in direct (tier 0) withdrawals per Nepal calendar day
     * (ADR-0020). Absent in logs that started before it existed: no daily limit there.
     */
    dailyDirectLimitPaisa: zAmount.optional(),
    loan: z.strictObject({
      require: z.array(zRoleReq).min(1),
      flaggedExtra: z.array(zRoleReq),
      flaggedTimelockSec: zSeconds,
      vetoBy: z.array(zRole),
    }),
    exposureLimitPaisa: zAmount,
    reversal: z.array(zRoleReq).min(1),
    accountOpen: z.array(zRoleReq).min(1),
    accountRekey: z.array(zRoleReq).min(1),
    cashCount: z.array(zRoleReq).min(1),
    governance: z.strictObject({
      require: z.array(zRoleReq).min(1),
      timelockSec: zSeconds,
      revokeTimelockSec: zSeconds,
    }),
    proposalTtlSec: z
      .int()
      .min(60)
      .max(365 * 86_400),
    maxSignLagSec: zSeconds,
    maxClockSkewSec: zSeconds,
  })
  .superRefine((p, ctx) => {
    const tiers = p.withdrawalTiers;
    const first = tiers[0];
    if (first !== undefined && first.require.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: "tier 0 is the direct tier and requires no approvals",
      });
    }
    let previous = 0n;
    tiers.forEach((tier, i) => {
      const isLast = i === tiers.length - 1;
      if (isLast !== (tier.maxPaisa === null)) {
        ctx.addIssue({
          code: "custom",
          message: "only the last tier is unbounded (maxPaisa null)",
        });
      }
      if (tier.maxPaisa !== null) {
        if (tier.maxPaisa <= previous) {
          ctx.addIssue({ code: "custom", message: "tier maxima must be strictly ascending" });
        }
        previous = tier.maxPaisa;
      }
      if (i > 0 && tier.require.length === 0) {
        ctx.addIssue({ code: "custom", message: "tiers above 0 must require approvals" });
      }
    });
    if (!p.governance.require.some((r) => r.role === "GOVERNOR" && r.distinctOrgs === true)) {
      ctx.addIssue({ code: "custom", message: "governance must require distinct-org GOVERNORs" });
    }
  });

export type PolicyJson = z.input<typeof zPolicy>;
export type Policy = z.output<typeof zPolicy>;
export type RoleReq = z.output<typeof zRoleReq>;

/** Spec 02 §8. Amounts are illustrative demo values, not regulatory figures. */
export const DEFAULT_POLICY: PolicyJson = {
  withdrawalTiers: [
    { maxPaisa: "2500000", require: [] },
    { maxPaisa: "20000000", require: [{ role: "MANAGER", count: 1 }] },
    {
      maxPaisa: null,
      require: [
        { role: "MANAGER", count: 1 },
        { role: "BOARD", count: 1 },
      ],
      timelockSec: 86_400,
      vetoBy: ["REGULATOR", "AUDITOR"],
    },
  ],
  dailyDirectLimitPaisa: "10000000",
  loan: {
    require: [{ role: "BOARD", count: 2 }],
    flaggedExtra: [{ role: "AUDITOR", count: 1 }],
    flaggedTimelockSec: 86_400,
    vetoBy: ["REGULATOR", "AUDITOR"],
  },
  exposureLimitPaisa: "150000000",
  reversal: [{ role: "MANAGER", count: 1 }],
  accountOpen: [{ role: "MANAGER", count: 1 }],
  accountRekey: [
    { role: "MANAGER", count: 1 },
    { role: "AUDITOR", count: 1 },
  ],
  cashCount: [{ role: "MANAGER", count: 1 }],
  governance: {
    require: [{ role: "GOVERNOR", count: 2, distinctOrgs: true }],
    timelockSec: 86_400,
    revokeTimelockSec: 0,
  },
  proposalTtlSec: 604_800,
  maxSignLagSec: 600,
  maxClockSkewSec: 120,
};

// ---------------------------------------------------------------------------
// Bodies (Spec 02 §4)

export const zKeySpec = z.strictObject({
  keyId: zKeyId,
  publicKey: zPublicKey,
  role: zRole,
  personId: zLocalId,
  orgId: zOrg,
  branchId: zLocalId.optional(),
});

export const zGenesisBody = z.strictObject({
  logId: zLogId,
  policy: z.unknown(), // validated separately -> `invalid-policy`
  initialKeys: z.array(zKeySpec).min(1).max(100),
  witnesses: z
    .array(z.strictObject({ id: zLogId, publicKey: zPublicKey }))
    .min(1)
    .max(10),
});

export const zDepositBody = z.strictObject({
  accountRef: zAccountRef,
  amountPaisa: zAmount,
  channel: z.enum(["COUNTER", "FIELD"]),
  docHash: zSha256Hex.optional(),
});

export const zWithdrawalBody = z.strictObject({
  accountRef: zAccountRef,
  amountPaisa: zAmount,
  docHash: zSha256Hex.optional(),
});

export const zLoanRepaymentBody = z.strictObject({
  loanId: zUlid,
  amountPaisa: zAmount,
  source: z.enum(["CASH", "ACCOUNT"]),
});

export const zProposalRefBody = z.strictObject({ proposalSeq: zSeq });
export const zProposalReasonBody = z.strictObject({ proposalSeq: zSeq, reasonCode: zCode });

export const zAction = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("WITHDRAWAL"),
    accountRef: zAccountRef,
    amountPaisa: zAmount,
    docHash: zSha256Hex.optional(),
  }),
  z.strictObject({
    type: z.literal("LOAN_DISBURSE"),
    loanId: zUlid,
    borrowerAccountRef: zAccountRef,
    amountPaisa: zAmount,
    relatedParty: z.boolean(),
    relatedPartyDeclHash: zSha256Hex.optional(),
    collateralDocHash: zSha256Hex,
    purposeCode: zCode,
  }),
  z.strictObject({
    type: z.literal("REVERSAL"),
    targetSeq: zSeq,
    reasonCode: zCode,
    memoHash: zSha256Hex,
  }),
  z.strictObject({
    type: z.literal("ACCOUNT_OPEN"),
    accountRef: zAccountRef,
    kycDocHash: zSha256Hex,
  }),
  z.strictObject({
    type: z.literal("ACCOUNT_REKEY"),
    oldAccountRef: zAccountRef,
    newAccountRef: zAccountRef,
    kycDocHash: zSha256Hex,
  }),
  z.strictObject({
    type: z.literal("CASH_COUNT"),
    branchId: zLocalId,
    countedPaisa: zAmountOrZero,
  }),
  z.strictObject({
    type: z.literal("GOV_ADD_KEY"),
    keyId: zKeyId,
    publicKey: zPublicKey,
    role: zRole,
    personId: zLocalId,
    orgId: zOrg,
    branchId: zLocalId.optional(),
  }),
  z.strictObject({ type: z.literal("GOV_REVOKE_KEY"), keyId: zKeyId, reasonCode: zCode }),
  z.strictObject({ type: z.literal("GOV_SET_POLICY"), policy: z.unknown() }),
]);

export const zProposeBody = z.strictObject({ action: zAction });

export type Signed = z.output<typeof zSigned>;
export type EntryJson = z.input<typeof zEntry>;
export type KeySpec = z.output<typeof zKeySpec>;
export type GenesisBody = z.output<typeof zGenesisBody>;
export type DepositBody = z.output<typeof zDepositBody>;
export type WithdrawalBody = z.output<typeof zWithdrawalBody>;
export type LoanRepaymentBody = z.output<typeof zLoanRepaymentBody>;
export type Action = z.output<typeof zAction>;
export type ProposeBody = z.output<typeof zProposeBody>;

/** Body schema per entry kind. */
export const BODY_SCHEMAS = {
  GENESIS: zGenesisBody,
  DEPOSIT: zDepositBody,
  WITHDRAWAL: zWithdrawalBody,
  LOAN_REPAYMENT: zLoanRepaymentBody,
  PROPOSE: zProposeBody,
  APPROVE: zProposalRefBody,
  VETO: zProposalReasonBody,
  CANCEL: zProposalReasonBody,
  EXECUTE: zProposalRefBody,
} as const satisfies Record<EntryKind, z.ZodType>;
