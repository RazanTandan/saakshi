import { beforeEach, describe, expect, it } from "vitest";
import { stateHash } from "@saakshi/rules";
import { acct, clock, HASH, npr, openNet, resetClock, type Net } from "./kit.ts";

beforeEach(resetClock);

const ALICE = acct("alice");
const BOB = acct("bob");

async function openAccount(net: Net, ref: string, rupees: number): Promise<number[]> {
  const seqs: number[] = [];
  const p = await net.submit("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH },
  });
  const proposalSeq = p.body["seq"] as number;
  seqs.push(proposalSeq);
  for (const [who, kind, body] of [
    ["manager1", "APPROVE", { proposalSeq }],
    ["teller1", "EXECUTE", { proposalSeq }],
    ["teller1", "DEPOSIT", { accountRef: ref, amountPaisa: npr(rupees), channel: "COUNTER" }],
  ] as const) {
    const r = await net.submit(who, kind, body);
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    seqs.push(r.body["seq"] as number);
  }
  return seqs;
}

async function count(net: Net, table: string): Promise<number> {
  const r = await net.db.pg.query<{ n: number }>(`select count(*)::int as n from ${table}`);
  return r.rows[0]?.n ?? -1;
}

async function intentStatuses(net: Net): Promise<string[]> {
  const r = await net.db.pg.query<{ status: string }>("select status from intents order by seq");
  return r.rows.map((x) => x.status);
}

describe("sequencer: intake and commit (step 4.2)", () => {
  it("starts a new log with GENESIS and commits it with all three witnesses", async () => {
    const net = await openNet();
    expect(net.seq.size).toBe(1);
    expect(net.seq.committed).toBe(0);
    await net.seq.tick();
    expect(net.seq.committed).toBe(1);
    for (const w of Object.values(net.witnesses)) {
      expect(w.size).toBe(1);
      expect(w.latestCheckpoint()?.committed).toBe(true); // via POST /v1/committed
    }
    expect(net.seq.latestCommitted()?.cosignatures.map((c) => c.witnessId)).toEqual([
      "auditor",
      "federation",
      "regulator",
    ]);
  });

  it("commits signed entries; every witness ends with the sequencer's state", async () => {
    const net = await openNet();
    expect(await openAccount(net, ALICE, 5000)).toEqual([1, 2, 3, 4]);
    expect(await intentStatuses(net)).toEqual([
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    await net.seq.tick();
    expect(net.seq.committed).toBe(5);
    expect(await intentStatuses(net)).toEqual(Array(5).fill("committed"));
    const hash = stateHash(net.seq.state);
    for (const w of Object.values(net.witnesses)) expect(w.getState()["stateHash"]).toBe(hash);
  });

  it("is idempotent per intent, rejects rule violations without persisting, supports dryRun", async () => {
    const net = await openNet();
    await net.seq.tick();
    const e = net.entry("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
    });
    const wire = { signed: e.signed, sig: e.sig };
    expect((await net.seq.submit(wire)).status).toBe(202);
    expect(await net.seq.submit(wire)).toEqual({
      status: 200,
      body: { intentId: e.signed.intentId, status: "pending", seq: 1 },
    });
    await net.seq.tick();
    expect((await net.seq.submit(wire)).body["status"]).toBe("committed");

    const before = await count(net, "log_entries");
    const overdraw = await net.submit("teller1", "WITHDRAWAL", {
      accountRef: BOB,
      amountPaisa: "100",
    });
    expect(overdraw).toMatchObject({ status: 422, body: { code: "account-not-open" } });
    const dry = net.entry("manager1", "APPROVE", { proposalSeq: 1 });
    expect(await net.seq.submit({ signed: dry.signed, sig: dry.sig }, { dryRun: true })).toEqual({
      status: 200,
      body: { intentId: dry.signed.intentId, status: "valid" },
    });
    const dryBad = net.entry("teller1", "APPROVE", { proposalSeq: 1 });
    expect(
      (await net.seq.submit({ signed: dryBad.signed, sig: dryBad.sig }, { dryRun: true })).status,
    ).toBe(422);
    expect(await count(net, "log_entries")).toBe(before);
    for (const bad of [null, "x", { signed: {} }, { signed: { intentId: "i" } }]) {
      expect((await net.seq.submit(bad)).status).toBe(400);
    }
  });
});

describe("sequencer: witness availability (step 4.2)", () => {
  it("commits with 2 of 3 witnesses; the third catches up when it returns", async () => {
    const net = await openNet();
    net.clients.federation.down = true;
    await openAccount(net, ALICE, 100);
    await net.seq.tick();
    expect(net.seq.committed).toBe(5);
    expect(net.witnesses.federation.size).toBe(0);
    net.clients.federation.down = false;
    clock.ms += 60_000; // past the backoff
    await net.seq.tick();
    expect(net.witnesses.federation.size).toBe(5);
    expect(net.seq.latestCommitted()?.cosignatures).toHaveLength(3);
  });

  it("keeps entries pending while 2 witnesses are down, then commits when they return", async () => {
    const net = await openNet();
    await net.seq.tick();
    net.clients.auditor.down = true;
    net.clients.federation.down = true;
    await openAccount(net, ALICE, 100);
    await net.seq.tick();
    clock.ms += 5_000;
    await net.seq.tick();
    expect(net.seq.committed).toBe(1);
    expect(await intentStatuses(net)).toEqual([
      "committed",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    // Down for 10 minutes: the waiting checkpoint is now old, and must still be accepted.
    clock.ms += 10 * 60_000;
    net.clients.auditor.down = false;
    net.clients.federation.down = false;
    await net.seq.tick();
    expect(net.seq.committed).toBe(5);
    expect(net.seq.witnessStatus().map((w) => w.status)).toEqual(["OK", "OK", "OK"]);
  });

  it("brings a witness through several missed checkpoints with history; states match", async () => {
    const net = await openNet();
    net.clients.federation.down = true;
    await net.seq.tick();
    await openAccount(net, ALICE, 100);
    await net.seq.tick();
    clock.ms += 15 * 60_000; // longer than an entry's signing window
    await openAccount(net, BOB, 100);
    await net.seq.tick();
    net.clients.federation.down = false;
    clock.ms += 60_000;
    await net.seq.tick();
    expect(net.witnesses.federation.size).toBe(9);
    expect(net.witnesses.federation.getState()["stateHash"]).toBe(stateHash(net.seq.state));
  });

  it("does nothing when idle: no witness calls once everyone has cosigned", async () => {
    const net = await openNet();
    await net.seq.tick();
    const calls = Object.values(net.clients).map((c) => c.calls);
    await net.seq.tick();
    await net.seq.tick();
    expect(Object.values(net.clients).map((c) => c.calls)).toEqual(calls);
  });

  it("splits a large catch-up into requests the witness accepts", async () => {
    const net = await openNet({ seq: { maxEntriesPerRequest: 4 } });
    net.clients.federation.down = true;
    await net.seq.tick();
    await openAccount(net, ALICE, 100);
    await net.seq.tick();
    await openAccount(net, BOB, 100);
    await net.seq.tick();
    net.clients.federation.down = false;
    clock.ms += 60_000;
    await net.seq.tick();
    expect(net.witnesses.federation.size).toBe(9);
  });
});

describe("sequencer: re-validation and incidents (step 4.2)", () => {
  it("drops an entry that went stale before its checkpoint and renumbers the rest", async () => {
    const net = await openNet();
    await net.seq.tick();
    net.clients.regulator.down = true;
    net.clients.auditor.down = true;
    net.clients.federation.down = true;
    const stale = net.entry("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
    });
    expect((await net.seq.submit({ signed: stale.signed, sig: stale.sig })).body["seq"]).toBe(1);
    clock.ms += 601_000;
    const fresh = net.entry("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: BOB, kycDocHash: HASH },
    });
    expect((await net.seq.submit({ signed: fresh.signed, sig: fresh.sig })).body["seq"]).toBe(2);
    const events: string[] = [];
    net.seq.on((e) => events.push(e.type));
    await net.seq.tick();
    expect(net.seq.size).toBe(2);
    expect(net.seq.seqOf(fresh.signed.intentId)).toBe(1);
    expect(await net.store.getIntent(stale.signed.intentId)).toMatchObject({
      status: "rejected",
      rejectCode: "stale-or-future",
    });
    expect(events).toContain("intent.rejected");
  });

  it("on a censored veto (2 witnesses refuse) drops the EXECUTE and re-sequences the rest", async () => {
    const net = await openNet();
    await openAccount(net, ALICE, 500_000);
    const p = await net.submit("teller1", "PROPOSE", {
      action: { type: "WITHDRAWAL", accountRef: ALICE, amountPaisa: npr(400_000) },
    });
    const proposalSeq = p.body["seq"] as number;
    await net.submit("manager1", "APPROVE", { proposalSeq });
    await net.submit("board1", "APPROVE", { proposalSeq });
    await net.seq.tick();
    const committedBefore = net.seq.committed;

    // The regulator vetoes via the witnesses; the coop never logs it.
    const veto = net.entry("regulator1", "VETO", { proposalSeq, reasonCode: "SUSPICIOUS" });
    for (const w of [net.witnesses.regulator, net.witnesses.auditor]) {
      expect((await w.submitVeto({ signed: veto.signed, sig: veto.sig })).status).toBe(202);
    }
    clock.ms += 86_400_000 + 1000; // time-lock over
    const exec = net.entry("teller1", "EXECUTE", { proposalSeq });
    expect((await net.seq.submit({ signed: exec.signed, sig: exec.sig })).status).toBe(202);
    const dep = await net.submit("teller1", "DEPOSIT", {
      accountRef: ALICE,
      amountPaisa: npr(10),
      channel: "COUNTER",
    });
    expect(dep.status).toBe(202);

    await net.seq.tick(); // regulator + auditor refuse; federation cosigns
    expect(await net.store.getIntent(exec.signed.intentId)).toMatchObject({
      status: "rejected",
      rejectCode: "censored-veto",
    });
    expect(net.seq.committed).toBe(committedBefore);
    expect(net.seq.size).toBe(committedBefore + 1); // only the deposit remains, renumbered

    clock.ms += 1000;
    await net.seq.tick();
    expect(net.seq.committed).toBe(committedBefore + 1);
    expect(net.seq.entry(committedBefore)?.signed.kind).toBe("DEPOSIT");
    // The federation cosigned the dropped history: it now sees a fork.
    expect(net.witnesses.federation.currentStatus).toBe("DIVERGED");
  });

  it("goes read-only if witnesses reject the tree itself", async () => {
    const net = await openNet();
    await net.seq.tick();
    for (const c of [net.clients.regulator, net.clients.auditor]) {
      c.override = () => ({ status: 409, body: { error: "inconsistent-tree" } });
    }
    await net.submit("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
    });
    await net.seq.tick();
    expect(net.seq.readOnly).toBe("witness-rejection:inconsistent-tree,inconsistent-tree");
    expect((await net.submit("teller1", "DEPOSIT", {})).status).toBe(503);
  });
});

describe("sequencer: startup (steps 4.2, 4.3)", () => {
  it("restarts with the same log, state and pending entries", async () => {
    const net = await openNet();
    await openAccount(net, ALICE, 100);
    await net.seq.tick();
    net.clients.auditor.down = true;
    net.clients.federation.down = true;
    await net.submit("teller1", "DEPOSIT", {
      accountRef: ALICE,
      amountPaisa: npr(1),
      channel: "COUNTER",
    });
    await net.seq.tick(); // sealed, not committed
    await net.submit("teller1", "DEPOSIT", {
      accountRef: ALICE,
      amountPaisa: npr(2),
      channel: "COUNTER",
    });
    const hash = stateHash(net.seq.state);

    const again = await net.reopen();
    expect(again.size).toBe(7);
    expect(again.committed).toBe(5);
    expect(stateHash(again.state)).toBe(hash);
    net.clients.auditor.down = false;
    net.clients.federation.down = false;
    clock.ms += 1000;
    await again.tick();
    expect(again.committed).toBe(7);
  });

  it("starts read-only when witness keys do not match the config", async () => {
    const net = await openNet();
    for (const c of [net.clients.auditor, net.clients.federation]) {
      c.state = async () => ({ witnessId: c.id, publicKey: "A".repeat(43), size: 0 });
    }
    const again = await net.reopen();
    expect(again.readOnly).toBe("witness-config-mismatch");
    const r = await net.submit("teller1", "DEPOSIT", {});
    expect(r).toEqual({
      status: 503,
      body: { code: "read-only-mode", detail: "witness-config-mismatch" },
    });
    expect((await again.health())["mode"]).toBe("read-only");
  });

  it("refuses a database of another log or with a tampered entry", async () => {
    const net = await openNet();
    await net.seq.tick();
    await net.db.pg.exec("alter table log_entries disable trigger log_entries_guard");
    await net.db.pg.exec("update log_entries set leaf_hash = decode(repeat('00', 32), 'hex')");
    await expect(net.reopen()).rejects.toMatchObject({ code: "corrupt-log" });
  });
});
