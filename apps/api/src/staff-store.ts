/** Staff accounts and sessions (Spec 04 §1, off-log). */
import { eq, lt } from "drizzle-orm";
import { schema, type Db } from "./db/index.ts";

export type StaffRole = "TELLER" | "MANAGER" | "BOARD";

export interface StaffRow {
  id: string;
  username: string;
  passwordHash: string;
  displayName: string;
  role: StaffRole;
  orgId: string;
  branchId: string | null;
  personId: string;
  pendingPublicKey: string | null;
  status: string;
}

export interface SessionRow {
  id: string;
  staffId: string;
  csrfToken: string;
  expiresAt: Date;
}

export interface StaffStore {
  createStaff(row: Omit<StaffRow, "status" | "pendingPublicKey">): Promise<void>;
  findByUsername(username: string): Promise<StaffRow | null>;
  getStaff(id: string): Promise<StaffRow | null>;
  listStaff(): Promise<StaffRow[]>;
  setPendingKey(staffId: string, publicKey: string): Promise<void>;
  createSession(row: SessionRow & { ip: string | null; userAgent: string | null }): Promise<void>;
  getSession(id: string): Promise<SessionRow | null>;
  touchSession(id: string, expiresAt: Date): Promise<void>;
  deleteSession(id: string): Promise<void>;
  deleteExpiredSessions(now: Date): Promise<void>;
}

function toStaff(r: typeof schema.staff.$inferSelect): StaffRow {
  return {
    id: r.id,
    username: r.username,
    passwordHash: r.passwordHash,
    displayName: r.displayName,
    role: r.role as StaffRole,
    orgId: r.orgId,
    branchId: r.branchId,
    personId: r.personId,
    pendingPublicKey: r.pendingPublicKey,
    status: r.status,
  };
}

export class DrizzleStaffStore implements StaffStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async createStaff(row: Omit<StaffRow, "status" | "pendingPublicKey">): Promise<void> {
    await this.db.insert(schema.staff).values(row);
  }

  async findByUsername(username: string): Promise<StaffRow | null> {
    const rows = await this.db
      .select()
      .from(schema.staff)
      .where(eq(schema.staff.username, username));
    return rows[0] === undefined ? null : toStaff(rows[0]);
  }

  async getStaff(id: string): Promise<StaffRow | null> {
    const rows = await this.db.select().from(schema.staff).where(eq(schema.staff.id, id));
    return rows[0] === undefined ? null : toStaff(rows[0]);
  }

  async listStaff(): Promise<StaffRow[]> {
    const rows = await this.db.select().from(schema.staff).orderBy(schema.staff.username);
    return rows.map(toStaff);
  }

  async setPendingKey(staffId: string, publicKey: string): Promise<void> {
    await this.db
      .update(schema.staff)
      .set({ pendingPublicKey: publicKey })
      .where(eq(schema.staff.id, staffId));
  }

  async createSession(
    row: SessionRow & { ip: string | null; userAgent: string | null },
  ): Promise<void> {
    await this.db.insert(schema.sessions).values(row);
  }

  async getSession(id: string): Promise<SessionRow | null> {
    const rows = await this.db.select().from(schema.sessions).where(eq(schema.sessions.id, id));
    const r = rows[0];
    return r === undefined
      ? null
      : { id: r.id, staffId: r.staffId, csrfToken: r.csrfToken, expiresAt: r.expiresAt };
  }

  async touchSession(id: string, expiresAt: Date): Promise<void> {
    await this.db.update(schema.sessions).set({ expiresAt }).where(eq(schema.sessions.id, id));
  }

  async deleteSession(id: string): Promise<void> {
    await this.db.delete(schema.sessions).where(eq(schema.sessions.id, id));
  }

  async deleteExpiredSessions(now: Date): Promise<void> {
    await this.db.delete(schema.sessions).where(lt(schema.sessions.expiresAt, now));
  }
}
