/** Members, KYC files, related parties and the PII access log (Spec 04 §1). */
import { desc, eq, ilike, or, sql } from "drizzle-orm";
import { schema, type Db } from "./db/index.ts";

export interface NewMember {
  id: string;
  fullName: string;
  fullNameNe: string | null;
  nidEnc: Uint8Array;
  nidHmac: Uint8Array;
  phoneEnc: Uint8Array | null;
  address: string | null;
  dob: string | null;
  kycDocHash: string;
  accountRef: string;
  createdBy: string;
}

export interface MemberRow extends NewMember {
  memberNo: string;
  createdAt: Date;
}

export interface MembersStore {
  /** Inserts the member (allocating the next member number) and the KYC file. */
  createMember(
    member: NewMember,
    kyc: { id: string; sha256: string; mime: string; bytesEnc: Uint8Array },
  ): Promise<{ memberNo: string } | { conflict: "nid" | "account" }>;
  search(q: string, limit: number): Promise<MemberRow[]>;
  getMember(id: string): Promise<MemberRow | null>;
  addRelatedParty(row: {
    id: string;
    insiderStaffId: string;
    memberId: string;
    relationship: string;
    declaredBy: string;
  }): Promise<void>;
  listRelatedParties(
    memberId: string,
  ): Promise<{ insiderStaffId: string; relationship: string; declaredAt: Date }[]>;
  logAccess(staffId: string, memberIds: string[], action: string): Promise<void>;
}

function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as {
    code?: unknown;
    constraint?: unknown;
    cause?: { code?: unknown; constraint?: unknown };
  };
  const c = e.cause ?? e;
  return (
    c.code === "23505" && typeof c.constraint === "string" && c.constraint.includes(constraint)
  );
}

export class DrizzleMembersStore implements MembersStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async createMember(
    member: NewMember,
    kyc: { id: string; sha256: string; mime: string; bytesEnc: Uint8Array },
  ): Promise<{ memberNo: string } | { conflict: "nid" | "account" }> {
    try {
      return await this.db.transaction(async (tx) => {
        // Serialize number allocation; member creation is rare.
        await tx.execute(sql`lock table members in share row exclusive mode`);
        const last = await tx
          .select({ memberNo: schema.members.memberNo })
          .from(schema.members)
          .orderBy(desc(schema.members.memberNo))
          .limit(1);
        const n = last[0] === undefined ? 1 : Number(last[0].memberNo.slice(2)) + 1;
        const memberNo = `M-${String(n).padStart(6, "0")}`;
        await tx.insert(schema.members).values({ ...member, memberNo });
        await tx.insert(schema.kycFiles).values({ ...kyc, memberId: member.id });
        return { memberNo };
      });
    } catch (err) {
      if (isUniqueViolation(err, "nid_hmac")) return { conflict: "nid" };
      if (isUniqueViolation(err, "account_ref")) return { conflict: "account" };
      throw err;
    }
  }

  async search(q: string, limit: number): Promise<MemberRow[]> {
    const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db
      .select()
      .from(schema.members)
      .where(
        or(
          eq(schema.members.memberNo, q.toUpperCase()),
          ilike(schema.members.fullName, pattern),
          ilike(schema.members.fullNameNe, pattern),
        ),
      )
      .orderBy(schema.members.memberNo)
      .limit(limit);
  }

  async getMember(id: string): Promise<MemberRow | null> {
    const rows = await this.db.select().from(schema.members).where(eq(schema.members.id, id));
    return rows[0] ?? null;
  }

  async addRelatedParty(row: {
    id: string;
    insiderStaffId: string;
    memberId: string;
    relationship: string;
    declaredBy: string;
  }): Promise<void> {
    await this.db.insert(schema.relatedParties).values(row);
  }

  async listRelatedParties(
    memberId: string,
  ): Promise<{ insiderStaffId: string; relationship: string; declaredAt: Date }[]> {
    return this.db
      .select({
        insiderStaffId: schema.relatedParties.insiderStaffId,
        relationship: schema.relatedParties.relationship,
        declaredAt: schema.relatedParties.declaredAt,
      })
      .from(schema.relatedParties)
      .where(eq(schema.relatedParties.memberId, memberId));
  }

  async logAccess(staffId: string, memberIds: string[], action: string): Promise<void> {
    if (memberIds.length === 0) return;
    await this.db
      .insert(schema.piiAccessLog)
      .values(memberIds.map((memberId) => ({ staffId, memberId, action })));
  }
}
