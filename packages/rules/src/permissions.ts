/** Who may sign what (Spec 01 §2) and which roles an org may hold (Spec 01 §1). */
import type { Action, EntryKind, OrgId, Role } from "@saakshi/shared";
import type { State } from "./state.ts";

const ALL: readonly Role[] = ["TELLER", "MANAGER", "BOARD", "AUDITOR", "REGULATOR", "GOVERNOR"];

/**
 * Envelope check 7: kind-level permission. APPROVE, CANCEL and EXECUTE are open to every keyed
 * role here and narrowed by their handlers (role-not-required / forbidden-role).
 */
const KIND_ROLES: Record<EntryKind, readonly Role[]> = {
  GENESIS: ["GOVERNOR"],
  DEPOSIT: ["TELLER", "MANAGER"],
  WITHDRAWAL: ["TELLER", "MANAGER"],
  LOAN_REPAYMENT: ["TELLER", "MANAGER"],
  PROPOSE: ["TELLER", "MANAGER", "BOARD", "GOVERNOR"],
  APPROVE: ALL,
  VETO: ["AUDITOR", "REGULATOR"],
  CANCEL: ALL,
  EXECUTE: ALL,
};

export function mayUseKind(role: Role, kind: EntryKind): boolean {
  return KIND_ROLES[kind].includes(role);
}

const COOP_ROLES: readonly Role[] = ["TELLER", "MANAGER", "BOARD"];

export function isCoopRole(role: Role): boolean {
  return COOP_ROLES.includes(role);
}

/**
 * Action-level permission to PROPOSE (and therefore to EXECUTE) an action.
 * MANAGERs may propose key changes only for cooperative staff keys.
 */
export function mayPropose(role: Role, action: Action, state: State): boolean {
  switch (action.type) {
    case "WITHDRAWAL":
    case "REVERSAL":
    case "ACCOUNT_OPEN":
      return role === "TELLER" || role === "MANAGER";
    case "LOAN_DISBURSE":
      return role === "MANAGER" || role === "BOARD";
    case "ACCOUNT_REKEY":
      return role === "MANAGER";
    case "CASH_COUNT":
      return role === "TELLER";
    case "GOV_ADD_KEY":
      return role === "GOVERNOR" || (role === "MANAGER" && isCoopRole(action.role));
    case "GOV_REVOKE_KEY": {
      if (role === "GOVERNOR") return true;
      const target = state.registry.get(action.keyId);
      return role === "MANAGER" && target !== undefined && isCoopRole(target.role);
    }
    case "GOV_SET_POLICY":
      return role === "GOVERNOR";
  }
}

const ORG_ROLES: Record<OrgId, readonly Role[]> = {
  COOP: COOP_ROLES,
  AUDITOR: ["AUDITOR", "GOVERNOR"],
  REGULATOR: ["REGULATOR", "GOVERNOR"],
  FEDERATION: ["GOVERNOR"],
};

/**
 * A key's role must be allowed for its org. TELLER and MANAGER keys need a branch (cash moves
 * through a branch vault); keys outside the cooperative never carry one.
 */
export function isValidRoleOrg(role: Role, orgId: OrgId, branchId: string | undefined): boolean {
  if (!ORG_ROLES[orgId].includes(role)) return false;
  if ((role === "TELLER" || role === "MANAGER") && branchId === undefined) return false;
  if (orgId !== "COOP" && branchId !== undefined) return false;
  return true;
}
