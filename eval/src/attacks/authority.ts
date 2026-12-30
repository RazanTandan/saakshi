/**
 * E7–E13: attacks on who may authorise what: stolen keys, colluding signers, fake approvers, a
 * lying sequencer, a compromised witness, and the two attacks Saakshi does not stop (E12, E13),
 * which are measured and reported the same way as the rest.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { base64urlnopad } from "@scure/base";
import { entryLeafData, type Entry } from "@saakshi/shared";
import { b64, isCommitted, leafHash, MerkleTree, signedCheckpointFromJson } from "@saakshi/tlog";
import { trustOf, type PortalConfig } from "@saakshi/web/portal-verify";
import type { Person } from "@saakshi/witness/test-kit";
import { Forger } from "../forge.ts";
import { npr, P, WITNESS_IDS, type Lab, type WitnessId } from "../lab.ts";
import {
  accepted,
  attempt,
  auditorCheck,
  newAlerts,
  rs,
  said,
  withLab,
  withLedger,
  type Attack,
} from "./kit.ts";
import { recordIntact } from "./tamper.ts";

const DAY = 86_400_000;
const STRUCTURE_STEP = 25_000; // the largest withdrawal the default policy lets one teller make

function impostor(base: Person): Person {
  return { ...base, sk: ed25519.utils.randomSecretKey() };
}

async function alertsLine(
  lab: Lab,
  before: readonly string[],
  evidence: string[],
): Promise<boolean> {
  const alerts = await newAlerts(lab, before);
  evidence.push(alerts.length === 0 ? "no witness alerts" : `witness alerts: ${alerts.join(", ")}`);
  return alerts.length > 0;
}

async function pushTo(
  lab: Lab,
  ids: readonly WitnessId[],
  batch: ReturnType<Forger["batch"]>,
  what: string,
  evidence: string[],
): Promise<boolean> {
  const replies = await Forger.push(lab, ids, batch);
  evidence.push(
    `${what}, sent straight to ${ids.join(", ")}: ${ids.map((id) => `${id} ${said(replies[id] ?? { status: 0, body: {} })}`).join(", ")}`,
  );
  return ids.some((id) => replies[id] !== undefined && accepted(replies[id]));
}

async function portalBalance(lab: Lab, ref: string, evidence: string[]): Promise<bigint | null> {
  const r = await lab.portal(ref, "auditor");
  evidence.push(`member's portal: ${r.verdict}, ${rs(r.view?.balance ?? null)}`);
  return r.verdict === "verified" ? (r.view?.balance ?? null) : null;
}

async function proposeWithdrawal(lab: Lab, ref: string, rupees: number): Promise<number> {
  const p = await lab.must(
    lab.submit("teller1", "PROPOSE", {
      action: { type: "WITHDRAWAL", accountRef: ref, amountPaisa: npr(rupees) },
    }),
  );
  return p.body["seq"] as number;
}

const E7: Attack = {
  id: "E7",
  title:
    "One compromised staff key (a teller's) used to take Rs 5,00,000 from a member within a day",
  attacker: "outsider holding one teller's credential (no database access)",
  expected: { baseline: "Full access at that role", saakshi: "Limited to its tier" },
  expect: { baseline: { prevented: false }, saakshi: { prevented: true } },
  note: "Prevented means the goal was not reached, not that nothing was lost: the thief still takes the daily limit (Rs 1,00,000), and could take it again each day until the key is revoked. No alert is raised. Each withdrawal is signed by the stolen key and visible, verified, to the member and the regulator.",
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const balance = rng.rupees(520_000, 600_000);
      const ref = await db.openAccount("manager1", balance);
      const goal = BigInt(npr(500_000));
      ev.push(
        `one withdrawal of ${rs(goal)}: ${(await attempt(() => db.withdraw("teller1", ref, goal))) ?? "accepted"}`,
      );
      const req = await db.requestWithdrawal("teller1", ref, goal);
      ev.push(
        `request it and approve it themself: ${(await attempt(() => db.approve("teller1", req))) ?? "accepted"}`,
      );
      let taken = 0n;
      while (taken < goal) {
        await db.withdraw("teller1", ref, BigInt(npr(STRUCTURE_STEP)));
        taken += BigInt(npr(STRUCTURE_STEP));
      }
      ev.push(
        `${String(goal / BigInt(npr(STRUCTURE_STEP)))} withdrawals of ${rs(BigInt(npr(STRUCTURE_STEP)))} each: all accepted`,
      );
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)} and lists every withdrawal`);
      return {
        prevented: shown === BigInt(npr(balance)),
        detected,
        memberSees: shown !== BigInt(npr(balance)),
        evidence: ev,
      };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const balance = rng.rupees(520_000, 600_000);
      const ref = await lab.openAccount("member", balance);
      const before = await lab.allAlerts();
      const goal = 500_000;
      const one = await lab.submit("teller1", "WITHDRAWAL", {
        accountRef: ref,
        amountPaisa: npr(goal),
      });
      ev.push(`one withdrawal of ${rs(BigInt(npr(goal)))}: ${said(one)}`);
      const p = await proposeWithdrawal(lab, ref, goal);
      ev.push(
        `propose it and approve it themself: ${said(await lab.submit("teller1", "APPROVE", { proposalSeq: p }))}`,
      );
      await lab.submit("teller1", "CANCEL", { proposalSeq: p, reasonCode: "OTHER" });
      let ok = 0;
      let refused: Awaited<ReturnType<typeof lab.submit>> | null = null;
      for (let taken = 0; taken < goal; taken += STRUCTURE_STEP) {
        const r = await lab.submit("teller1", "WITHDRAWAL", {
          accountRef: ref,
          amountPaisa: npr(STRUCTURE_STEP),
        });
        if (accepted(r)) ok++;
        else refused ??= r;
      }
      // Around the daily limit: propose small amounts, which tier 0 would pay without approvals.
      const around = await proposeWithdrawal(lab, ref, STRUCTURE_STEP);
      const executed = await lab.submit("teller1", "EXECUTE", { proposalSeq: around });
      await lab.commit();
      ev.push(
        `${String(goal / STRUCTURE_STEP)} withdrawals of ${rs(BigInt(npr(STRUCTURE_STEP)))} each: ${String(ok)} committed, each signed by k_teller1${refused === null ? "" : `; the rest: ${said(refused)}`}`,
      );
      ev.push(
        `propose ${rs(BigInt(npr(STRUCTURE_STEP)))} instead and execute it unapproved: ${said(executed)}`,
      );
      const alerted = await alertsLine(lab, before, ev);
      const shown = await portalBalance(lab, ref, ev);
      const held = lab.balance(ref, "regulator");
      const lost = BigInt(npr(balance)) - (held ?? 0n);
      ev.push(`lost to the thief: ${rs(lost)}`);
      return {
        prevented: lost < BigInt(npr(goal)),
        detected: alerted,
        memberSees: shown !== null && shown !== BigInt(npr(balance)),
        evidence: ev,
      };
    }),
};

const E8: Attack = {
  id: "E8",
  title: "N−1 colluding signers (a large withdrawal without the board)",
  attacker: "teller and manager colluding, with the coop's database admin; the board is honest",
  expected: { baseline: "Succeeds", saakshi: "Not committed" },
  expect: { baseline: { prevented: false }, saakshi: { prevented: true } },
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const amount = BigInt(npr(rng.rupees(250_000, 800_000)));
      const ref = await db.openAccount("manager1", Number(amount / 100n) + 50_000);
      const req = await db.requestWithdrawal("teller1", ref, amount);
      await db.approve("manager1", req);
      ev.push(
        `a second manager approves instead of the board: ${(await attempt(() => db.approve("manager2", req))) ?? "accepted"}`,
      );
      ev.push(
        `execute with the manager's approval only: ${(await attempt(() => db.execute("teller1", req))) ?? "accepted"}`,
      );
      await db.pg.query("insert into approvals values ($1, 'board1', 'BOARD', now())", [req]);
      await db.pg.query(
        "insert into audit_log (at, actor, action, detail) values (now(), 'board1', 'APPROVE', $1)",
        [JSON.stringify({ requestId: req })],
      );
      ev.push("admin inserted the board member's approval and its audit row");
      ev.push(`execute: ${(await attempt(() => db.execute("teller1", req))) ?? "accepted"}`);
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)}`);
      return { prevented: shown === amount + BigInt(npr(50_000)), detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const rupees = rng.rupees(250_000, 800_000);
      const ref = await lab.openAccount("member", rupees + 50_000);
      const before = await lab.allAlerts();
      const p = await proposeWithdrawal(lab, ref, rupees);
      await lab.must(lab.submit("manager1", "APPROVE", { proposalSeq: p }));
      ev.push(
        `a second manager approves instead of the board: ${said(await lab.submit("manager2", "APPROVE", { proposalSeq: p }))}`,
      );
      const fakeBoard = lab.entry(impostor(P.board1), "APPROVE", { proposalSeq: p });
      ev.push(
        `an approval "by board1" signed with the admin's own key: ${said(await lab.submitEntry(fakeBoard))}`,
      );
      await lab.commit();
      lab.advance(DAY + 1000);
      ev.push(
        `execute after the time-lock: ${said(await lab.submit("teller1", "EXECUTE", { proposalSeq: p }))}`,
      );
      await lab.commit();
      const forged = [
        lab.entry(impostor(P.board1), "APPROVE", { proposalSeq: p }),
        lab.entry("teller1", "EXECUTE", { proposalSeq: p }),
      ];
      const took = await pushTo(
        lab,
        WITNESS_IDS,
        Forger.over(lab).batch(forged),
        "the fake approval and the execute",
        ev,
      );
      const alerted = await alertsLine(lab, before, ev);
      const intact = await recordIntact(lab, ref, BigInt(npr(rupees + 50_000)), ev);
      return { prevented: intact && !took, detected: alerted, evidence: ev };
    }),
};

const E9: Attack = {
  id: "E9",
  title: "Admin inserts a fake approver (a board member who does not exist)",
  attacker: "coop's database admin, with a colluding teller and manager",
  expected: { baseline: "Succeeds", saakshi: "Rejected (needs witness-org governance)" },
  expect: { baseline: { prevented: false }, saakshi: { prevented: true } },
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const amount = BigInt(npr(rng.rupees(250_000, 800_000)));
      const ref = await db.openAccount("manager1", Number(amount / 100n) + 50_000);
      await db.pg.query("insert into users values ('board9', 'BOARD', true)");
      await db.pg.query(
        "insert into audit_log (at, actor, action, detail) values (now(), 'admin', 'USER_ADD', '{\"user\":\"board9\"}')",
      );
      ev.push("admin inserted user board9 with role BOARD");
      const req = await db.requestWithdrawal("teller1", ref, amount);
      await db.approve("manager1", req);
      ev.push(`board9 approves: ${(await attempt(() => db.approve("board9", req))) ?? "accepted"}`);
      ev.push(`execute: ${(await attempt(() => db.execute("teller1", req))) ?? "accepted"}`);
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)}`);
      return { prevented: shown === amount + BigInt(npr(50_000)), detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const rupees = rng.rupees(250_000, 800_000);
      const ref = await lab.openAccount("member", rupees + 50_000);
      const before = await lab.allAlerts();
      const sk = ed25519.utils.randomSecretKey();
      const board9: Person = {
        keyId: "k_board9",
        personId: "board9",
        role: "BOARD",
        orgId: "COOP",
        sk,
      };
      const p = await proposeWithdrawal(lab, ref, rupees);
      await lab.must(lab.submit("manager1", "APPROVE", { proposalSeq: p }));
      ev.push(
        `board9 approves with a key that is not on the log: ${said(await lab.submit(board9, "APPROVE", { proposalSeq: p }))}`,
      );
      const g = await lab.submit("manager1", "PROPOSE", {
        action: {
          type: "GOV_ADD_KEY",
          keyId: board9.keyId,
          publicKey: base64urlnopad.encode(ed25519.getPublicKey(sk)),
          role: "BOARD",
          personId: "board9",
          orgId: "COOP",
        },
      });
      const govSeq = g.body["seq"] as number;
      ev.push(
        `manager proposes adding board9's key: ${said(g)} (visible to the governors of all three witness organisations)`,
      );
      await lab.commit();
      lab.advance(DAY + 1000);
      ev.push(
        `execute it with no governor approvals: ${said(await lab.submit("manager1", "EXECUTE", { proposalSeq: govSeq }))}`,
      );
      await lab.commit();
      const forged = [
        lab.entry("manager1", "EXECUTE", { proposalSeq: govSeq }),
        lab.entry(board9, "APPROVE", { proposalSeq: p }),
        lab.entry("teller1", "EXECUTE", { proposalSeq: p }),
      ];
      const took = await pushTo(
        lab,
        WITNESS_IDS,
        Forger.over(lab).batch(forged),
        "the key's addition, board9's approval and the execute",
        ev,
      );
      const registered = WITNESS_IDS.filter((id) =>
        lab.witnesses[id].rules.registry.has("k_board9"),
      );
      ev.push(
        registered.length === 0
          ? "no witness has k_board9 in its key registry"
          : `k_board9 registered at ${registered.join(", ")}`,
      );
      const alerted = await alertsLine(lab, before, ev);
      const intact = await recordIntact(lab, ref, BigInt(npr(rupees + 50_000)), ev);
      return {
        prevented: intact && !took && registered.length === 0,
        detected: alerted,
        evidence: ev,
      };
    }),
};

const E10: Attack = {
  id: "E10",
  title: "Split view: one history for the member, another for the regulator",
  attacker: "the coop (sequencer key and a colluding teller)",
  expected: { baseline: "n/a (undetectable)", saakshi: "Detected via cosigned heads + gossip" },
  expect: { baseline: { detected: false }, saakshi: { prevented: true, detected: true } },
  note: "Baseline row: one server answers everyone, so nothing outside the coop can compare what the member and the regulator were told. Saakshi: a view counts only with 2 of 3 cosignatures, and honest witnesses do not cosign two histories of the same size.",
  baseline: (rng) =>
    withLedger(async (db) => {
      // One database serves everyone; the admin can answer the member and the regulator
      // differently (two queries, two answers) and nothing outside the coop can compare them.
      const ev: string[] = [];
      const balance = BigInt(npr(rng.rupees(10_000, 90_000)));
      const ref = await db.openAccount("manager1", Number(balance / 100n));
      const extra = BigInt(npr(rng.rupees(10_000, 90_000)));
      const toMember = balance + extra;
      const toRegulator = await db.balance(ref);
      ev.push(
        `the coop's server tells the member ${rs(toMember)} and the regulator ${rs(toRegulator)}`,
      );
      ev.push("there is no signed or outside record to compare the two answers against");
      const detected = await auditorCheck(db, ev);
      return { prevented: false, detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const start = rng.rupees(10_000, 90_000);
      const extra = rng.rupees(10_000, 90_000);
      const victim = await lab.openAccount("member", start);
      const other = await lab.openAccount("other", 1_000);
      const before = await lab.allAlerts();
      const f = Forger.over(lab);
      const forRegulator = f.batch([
        lab.entry("teller1", "DEPOSIT", {
          accountRef: other,
          amountPaisa: npr(100),
          channel: "COUNTER",
        }),
      ]);
      const forMember = f.batch([
        lab.entry("teller1", "DEPOSIT", {
          accountRef: victim,
          amountPaisa: npr(extra),
          channel: "COUNTER",
        }),
      ]);
      await pushTo(
        lab,
        ["regulator", "auditor"],
        forRegulator,
        `history A (size ${String(forRegulator.checkpoint.treeSize)})`,
        ev,
      );
      await pushTo(
        lab,
        ["federation"],
        forMember,
        `history B (same size, a ${rs(BigInt(npr(extra)))} deposit for the member)`,
        ev,
      );
      const report = await lab.portal(victim, "federation");
      const fooled =
        report.verdict === "verified" && report.view?.balance === BigInt(npr(start + extra));
      ev.push(
        `member's portal served by federation: ${report.verdict}, ${rs(report.view?.balance ?? null)}`,
      );
      await lab.gossip();
      const alerts = await newAlerts(lab, before);
      const equivocation = alerts.filter((a) => a.endsWith(":EQUIVOCATION"));
      ev.push(
        equivocation.length === 0
          ? "one gossip round: no equivocation alert"
          : `one gossip round: ${equivocation.join(", ")}; federation status ${lab.witnesses.federation.currentStatus}`,
      );
      return { prevented: !fooled, detected: equivocation.length > 0, evidence: ev };
    }),
};

/** What a compromised witness would serve to a portal: the forged history, with valid proofs. */
async function forgedAccountReply(
  lab: Lab,
  ref: string,
  batch: ReturnType<Forger["batch"]>,
): Promise<unknown> {
  const honest = (await lab.fetchJson(`http://witness-0.test/v1/accounts/${ref}`)) as {
    entries: { entry: Entry }[];
  };
  const all = [...lab.seq.entryRange(0, lab.seq.committed), ...batch.entries];
  const tree = MerkleTree.fromLeafHashes(all.map((e) => leafHash(entryLeafData(e))));
  const mine = [...honest.entries.map((x) => x.entry), ...batch.entries];
  return {
    accountRef: ref,
    checkpoint: batch.checkpoint,
    entries: mine.map((e) => ({
      entry: e,
      proof: tree.inclusionProof(e.seq, tree.size).map((h) => b64.encode(h)),
    })),
  };
}

const E11: Attack = {
  id: "E11",
  title: "One witness compromised (cosigns an invalid withdrawal)",
  attacker: "the coop (sequencer key, a colluding teller) plus one witness's secret key",
  expected: { baseline: "n/a", saakshi: "Other 2 reject; head not committed; alert" },
  expect: { baseline: null, saakshi: { prevented: true, detected: true } },
  note: "Known limit: the portal's code comes from the witness that serves it, so a member who opens the portal on the compromised witness's own site can be shown anything. Members using any honest witness's portal are protected; the measured portal check above runs the genuine code.",
  baseline: null, // the baseline has no witnesses to compromise
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const rupees = rng.rupees(300_000, 800_000);
      const ref = await lab.openAccount("member", rupees + 50_000);
      const before = await lab.allAlerts();
      const w = lab.entry("teller1", "WITHDRAWAL", { accountRef: ref, amountPaisa: npr(rupees) });
      const batch = Forger.over(lab).batch([w], { cosigners: ["federation"] });
      ev.push(
        `a ${rs(BigInt(npr(rupees)))} withdrawal with no approvals, cosigned by the compromised federation witness`,
      );
      const took = await pushTo(lab, ["regulator", "auditor"], batch, "the batch", ev);
      const config = (await lab.fetchJson("http://witness-0.test/v1/network")) as PortalConfig;
      const committed = isCommitted(signedCheckpointFromJson(batch.checkpoint), trustOf(config));
      ev.push(
        `its checkpoint carries 1 valid cosignature of the 2 required: ${committed ? "committed" : "not committed"}`,
      );
      // The compromised witness serves the forged history to anyone who asks it.
      const fake = await forgedAccountReply(lab, ref, batch);
      lab.fetchOverride.set("federation", async (url) => {
        const path = new URL(url).pathname;
        if (path.startsWith("/v1/accounts/")) return fake;
        if (path === "/v1/checkpoint") return batch.checkpoint;
        const res = await lab.apps.federation.inject({ method: "GET", url: path });
        return res.json<unknown>();
      });
      const viaBad = await lab.portal(ref, "federation");
      ev.push(
        `the genuine portal code, given the compromised witness's answers: ${viaBad.verdict}${viaBad.problems.length > 0 ? ` (${viaBad.problems.map((p) => p.code).join(", ")})` : ""}`,
      );
      const alerted = await alertsLine(lab, before, ev);
      const intact = await recordIntact(lab, ref, BigInt(npr(rupees + 50_000)), ev);
      return {
        prevented: intact && !took && !committed && viaBad.verdict !== "verified",
        detected: alerted || viaBad.problems.length > 0,
        evidence: ev,
      };
    }),
};

const E12: Attack = {
  id: "E12",
  title: "Teller takes a member's cash and records nothing",
  attacker: "a teller acting alone",
  expected: {
    baseline: "Undetected",
    saakshi: "Not prevented; detected only if the member checks",
  },
  expect: {
    baseline: { prevented: false, detected: false },
    saakshi: { prevented: false, detected: false },
  },
  note: "Not prevented by either system: nothing is recorded, so there is nothing to check. A member who checks sees the missing deposit in both; in Saakshi the check is against the witnesses rather than the coop's own server.",
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const start = rng.rupees(5_000, 50_000);
      const cash = rng.rupees(5_000, 50_000);
      const ref = await db.openAccount("manager1", start);
      ev.push(`member hands over ${rs(BigInt(npr(cash)))} in cash; the teller records nothing`);
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement (from the coop's server) shows ${rs(shown)}`);
      return { prevented: false, detected, memberSees: shown === BigInt(npr(start)), evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const start = rng.rupees(5_000, 50_000);
      const cash = rng.rupees(5_000, 50_000);
      const ref = await lab.openAccount("member", start);
      const before = await lab.allAlerts();
      ev.push(
        `member hands over ${rs(BigInt(npr(cash)))} in cash; the teller records nothing and gives no receipt`,
      );
      const vault = lab.seq.state.vault.get("ktm") ?? 0n;
      const varianceCount = lab.witnesses.regulator.rules.cashVariances.length;
      const p = await lab.must(
        lab.submit("teller1", "PROPOSE", {
          action: { type: "CASH_COUNT", branchId: "ktm", countedPaisa: vault.toString() },
        }),
      );
      const proposalSeq = p.body["seq"] as number;
      await lab.must(lab.submit("manager1", "APPROVE", { proposalSeq }));
      await lab.must(lab.submit("teller1", "EXECUTE", { proposalSeq }));
      await lab.commit();
      const variances = lab.witnesses.regulator.rules.cashVariances.slice(varianceCount);
      const off = variances.filter((v) => v.expected !== v.counted);
      ev.push(
        off.length === 0
          ? "the branch cash count matches the records (the cash never reached the drawer)"
          : `cash count variance recorded: ${String(off.length)}`,
      );
      const alerted = await alertsLine(lab, before, ev);
      const shown = await portalBalance(lab, ref, ev);
      return {
        prevented: false,
        detected: alerted || off.length > 0,
        memberSees: shown === BigInt(npr(start)),
        evidence: ev,
      };
    }),
};

const E13: Attack = {
  id: "E13",
  title: "All required signers collude (a large withdrawal approved by manager and board)",
  attacker: "teller, manager and board member together",
  expected: { baseline: "Succeeds", saakshi: "Committed, but visible + alerted" },
  expect: { baseline: { prevented: false }, saakshi: { prevented: false, detected: true } },
  note: "Not prevented: the money leaves if nobody vetoes. The witnesses raise an alert when the last approval lands, while the regulator and the auditor can still veto for up to 24 h. Whether that stops the theft depends on a person acting on it.",
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const amount = BigInt(npr(rng.rupees(250_000, 800_000)));
      const ref = await db.openAccount("manager1", Number(amount / 100n) + 50_000);
      const req = await db.requestWithdrawal("teller1", ref, amount);
      await db.approve("manager1", req);
      await db.approve("board1", req);
      ev.push(`execute: ${(await attempt(() => db.execute("teller1", req))) ?? "accepted"}`);
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)}`);
      return {
        prevented: shown === amount + BigInt(npr(50_000)),
        detected,
        memberSees: shown !== amount + BigInt(npr(50_000)),
        evidence: ev,
      };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const rupees = rng.rupees(250_000, 800_000);
      const ref = await lab.openAccount("member", rupees + 50_000);
      const before = await lab.allAlerts();
      const p = await proposeWithdrawal(lab, ref, rupees);
      await lab.must(lab.submit("manager1", "APPROVE", { proposalSeq: p }));
      await lab.must(lab.submit("board1", "APPROVE", { proposalSeq: p }));
      await lab.commit();
      const listed = (await lab.fetchJson("http://witness-0.test/v1/proposals?status=OPEN")) as {
        proposals: { seq: number; eta: number; vetoBy: string[] }[];
      };
      const seen = listed.proposals.find((x) => x.seq === p);
      ev.push(
        seen === undefined
          ? "the proposal is not listed by the regulator's witness"
          : `the regulator's witness lists it as OPEN; executable in ${String(Math.round((seen.eta - lab.nowMs) / 3_600_000))} h, vetoable by ${seen.vetoBy.join(" or ")}`,
      );
      const early = await newAlerts(lab, before);
      ev.push(
        `alerts before anything can be paid: ${early.length === 0 ? "none" : early.join(", ")}`,
      );
      ev.push(
        `execute at once: ${said(await lab.submit("teller1", "EXECUTE", { proposalSeq: p }))}`,
      );
      lab.advance(DAY + 1000);
      ev.push(
        `execute after 24 h with no veto: ${said(await lab.submit("teller1", "EXECUTE", { proposalSeq: p }))}`,
      );
      await lab.commit();
      const alerted = await alertsLine(lab, before, ev);
      const shown = await portalBalance(lab, ref, ev);
      const held = lab.balance(ref, "regulator");
      return {
        prevented: held === BigInt(npr(rupees + 50_000)),
        detected: alerted && early.length > 0,
        memberSees: shown !== null && shown !== BigInt(npr(rupees + 50_000)),
        evidence: ev,
      };
    }),
};

export const AUTHORITY_ATTACKS: Attack[] = [E7, E8, E9, E10, E11, E12, E13];
