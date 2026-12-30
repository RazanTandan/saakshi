/** ADR-0021: a warning when a withdrawal large enough to be vetoed gets its last approval. */
import { beforeEach, describe, expect, it } from "vitest";
import { acct, clock, HASH, npr, openWitness, P, T0, type TestDb, TestSequencer } from "./kit.ts";

const ALICE = acct("alice");

beforeEach(() => {
  clock.ms = T0;
});

async function alertsIn(db: TestDb) {
  return (
    await db.pg.query<{ type: string; severity: string; evidence: Record<string, unknown> }>(
      "select type, severity, evidence from alerts order by id",
    )
  ).rows;
}

async function setup() {
  const { witness, db } = await openWitness("regulator");
  const s = new TestSequencer();
  const p = s.add("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
  });
  s.add("manager1", "APPROVE", { proposalSeq: p.seq });
  s.add("teller1", "EXECUTE", { proposalSeq: p.seq });
  s.add("teller1", "DEPOSIT", { accountRef: ALICE, amountPaisa: npr(900_000), channel: "COUNTER" });
  const withdraw = (rupees: number) =>
    s.add("teller1", "PROPOSE", {
      action: { type: "WITHDRAWAL", accountRef: ALICE, amountPaisa: npr(rupees) },
    }).seq;
  const submit = async () => {
    const r = await witness.submit(s.checkpoint());
    expect(r.status).toBe(200);
  };
  return { witness, db, s, withdraw, submit };
}

describe("large withdrawal alert (ADR-0021)", () => {
  it("is raised by the last approval, not before, with who agreed and until when to veto", async () => {
    const { db, s, withdraw, submit } = await setup();
    const proposedAt = clock.ms;
    const seq = withdraw(400_000);
    s.add("manager1", "APPROVE", { proposalSeq: seq });
    await submit();
    expect(await alertsIn(db)).toEqual([]);

    clock.ms += 10_000;
    s.add("board1", "APPROVE", { proposalSeq: seq });
    await submit();
    const rows = await alertsIn(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "LARGE_WITHDRAWAL_APPROVED",
      severity: "warning",
      evidence: {
        proposalSeq: seq,
        accountRef: ALICE,
        amountPaisa: npr(400_000),
        proposedBy: P.teller1.keyId,
        approvedBy: [P.manager1.keyId, P.board1.keyId],
      },
    });
    const until = Date.parse(String(rows[0]?.evidence["vetoUntil"]));
    expect(until).toBeGreaterThan(clock.ms); // there is still time to act
    expect(until).toBeGreaterThanOrEqual(proposedAt + 86_400_000 - 60_000);
  });

  it("is not raised for withdrawals nobody can veto", async () => {
    const { db, s, withdraw, submit } = await setup();
    const medium = withdraw(50_000);
    s.add("manager1", "APPROVE", { proposalSeq: medium });
    s.add("teller1", "WITHDRAWAL", { accountRef: ALICE, amountPaisa: npr(2_000) });
    await submit();
    expect(await alertsIn(db)).toEqual([]);
  });

  it("is raised once: not again on a resubmitted batch, a restart or the payout", async () => {
    const { witness, db, s, withdraw, submit } = await setup();
    const seq = withdraw(400_000);
    s.add("manager1", "APPROVE", { proposalSeq: seq });
    s.add("board1", "APPROVE", { proposalSeq: seq });
    const batch = s.checkpoint();
    expect((await witness.submit(batch)).status).toBe(200);
    expect((await witness.submit(batch)).status).toBe(200);
    const again = (await openWitness("regulator", { db })).witness;
    expect(again.size).toBe(witness.size);
    clock.ms += 86_400_000 + 60_000;
    s.add("teller1", "EXECUTE", { proposalSeq: seq });
    await submit();
    expect(await alertsIn(db)).toHaveLength(1);
  });

  it("known limit: approvers who wait out the window leave no time to veto", async () => {
    const { db, s, withdraw, submit } = await setup();
    const seq = withdraw(400_000);
    s.add("manager1", "APPROVE", { proposalSeq: seq });
    await submit();
    clock.ms += 86_400_000 + 60_000;
    s.add("board1", "APPROVE", { proposalSeq: seq });
    await submit();
    const rows = await alertsIn(db);
    expect(rows).toHaveLength(1);
    expect(Date.parse(String(rows[0]?.evidence["vetoUntil"]))).toBeLessThan(clock.ms);
  });

  it("is not saved when the batch that carries the approval is refused", async () => {
    const { witness, db, s, withdraw, submit } = await setup();
    const seq = withdraw(400_000);
    s.add("manager1", "APPROVE", { proposalSeq: seq });
    await submit();
    clock.ms += 10_000;
    s.add("board1", "APPROVE", { proposalSeq: seq });
    s.add("teller1", "EXECUTE", { proposalSeq: seq }); // the time-lock is still running
    const refused = await witness.submit(s.checkpoint({ check: false }));
    expect(refused).toMatchObject({ status: 422, body: { code: "timelock-active" } });
    expect((await alertsIn(db)).map((a) => a.type)).not.toContain("LARGE_WITHDRAWAL_APPROVED");
  });
});
