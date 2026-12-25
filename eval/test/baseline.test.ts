/** The baseline is a fair one: its application rules and auditor checks work as claimed. */
import { afterEach, describe, expect, it } from "vitest";
import { ConventionalLedger, tierFor } from "../src/baseline.ts";
import { attempt } from "../src/attacks/kit.ts";

let db: ConventionalLedger | undefined;
afterEach(async () => {
  await db?.close();
  db = undefined;
});
const RS = (n: number) => BigInt(n) * 100n;

describe("conventional baseline", () => {
  it("uses Saakshi's default withdrawal tiers", () => {
    expect(tierFor(RS(25_000)).require).toEqual([]);
    expect(tierFor(RS(25_001)).require).toEqual([{ role: "MANAGER", count: 1 }]);
    expect(tierFor(RS(200_001)).require.map((r) => r.role)).toEqual(["MANAGER", "BOARD"]);
  });

  it("enforces roles, tiers, distinct approvers and idempotency in the application", async () => {
    const l = (db = await ConventionalLedger.open());
    expect(await attempt(() => l.openAccount("teller1", 10))).toBe("forbidden");
    const ref = await db.openAccount("manager1", 500_000);
    expect(await attempt(() => l.withdraw("teller1", ref, RS(30_000)))).toBe("needs-approval");
    await db.withdraw("teller1", ref, RS(1_000), "k1");
    expect(await attempt(() => l.withdraw("teller1", ref, RS(1_000), "k1"))).toBe(
      "duplicate-request",
    );
    expect(await attempt(() => l.withdraw("teller1", ref, RS(10_000_000)))).toBe("needs-approval");
    const req = await db.requestWithdrawal("manager1", ref, RS(300_000));
    expect(await attempt(() => l.approve("manager1", req))).toBe("self-approval");
    expect(await attempt(() => l.approve("teller1", req))).toBe("role-not-required");
    await db.approve("manager2", req);
    expect(await attempt(() => l.approve("manager2", req))).toBe("duplicate-approval");
    expect(await attempt(() => l.execute("teller1", req))).toBe("insufficient-approvals");
    await db.approve("board1", req);
    await db.execute("teller1", req);
    expect(await attempt(() => l.execute("teller1", req))).toBe("not-open");
    expect(await db.balance(ref)).toBe(RS(500_000 - 1_000 - 300_000));
    expect(await db.statement(ref)).toHaveLength(3);
    expect(await db.auditorFindings()).toEqual([]);
    expect(await attempt(() => l.deposit("ghost", ref, RS(1)))).toBe("unknown-user");
    expect(await attempt(() => l.deposit("teller1", "nope", RS(1)))).toBe("unknown-account");
    expect(await attempt(() => l.withdraw("teller1", ref, RS(25_000)))).toBeNull();
  });

  it("its auditor catches a careless admin: each check finds its own kind of edit", async () => {
    db = await ConventionalLedger.open();
    const ref = await db.openAccount("manager1", 1_000);
    await db.pg.query("update accounts set balance_paisa = balance_paisa + 100 where ref = $1", [
      ref,
    ]);
    expect(await db.reconcile()).toEqual([ref]);
    await db.pg.query("update transactions set amount_paisa = amount_paisa + 100");
    expect(await db.reconcile()).toEqual([]);
    expect(await db.auditMismatches()).toHaveLength(1);
    await db.pg.query(
      "insert into transactions (account_ref, kind, amount_paisa, actor, created_at) values ($1, 'WITHDRAWAL', 3000000, 'teller1', now())",
      [ref],
    );
    expect(await db.unapprovedWithdrawals()).toHaveLength(1);
    expect((await db.auditorFindings()).length).toBeGreaterThanOrEqual(3);
  });
});
