import { describe, expect, it } from "vitest";
import { canApprove, isReady } from "../src/index.ts";
import { Ledger, npr } from "./harness.ts";

const who = (personId: string, role: string, orgId = "COOP") =>
  ({ personId, role, orgId }) as Parameters<typeof canApprove>[1];

describe("canApprove / isReady (approval inbox helpers)", () => {
  it("agree with the engine for roles, self-approval, duplicates, time-locks and expiry", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 400_000);
    const small = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(50_000),
    });
    const p = l.state.proposals.get(small);
    if (p === undefined) throw new Error("no proposal");
    expect(canApprove(p, who("manager1", "MANAGER"), l.nowMs)).toBe(true);
    expect(canApprove(p, who("teller2", "TELLER"), l.nowMs)).toBe(false); // role not required
    expect(canApprove(p, who("teller1", "MANAGER"), l.nowMs)).toBe(false); // proposer
    expect(isReady(p, l.nowMs)).toBe(false);
    l.approve("manager1", small);
    expect(canApprove(p, who("manager1", "MANAGER"), l.nowMs)).toBe(false); // already approved
    expect(canApprove(p, who("manager2", "MANAGER"), l.nowMs)).toBe(false); // slot full
    expect(isReady(p, l.nowMs)).toBe(true);

    const big = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(300_000),
    });
    const q = l.state.proposals.get(big);
    if (q === undefined) throw new Error("no proposal");
    l.approve("manager1", big);
    l.approve("board1", big);
    expect(isReady(q, l.nowMs)).toBe(false); // time-locked
    expect(isReady(q, q.eta)).toBe(true);
    expect(canApprove(q, who("board2", "BOARD"), q.expiresAt + 1)).toBe(false);
    expect(isReady(q, q.expiresAt + 1)).toBe(false);
  });
});
