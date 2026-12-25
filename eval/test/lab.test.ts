import { afterEach, describe, expect, it } from "vitest";
import { Forger, rewriteLog, storedEntries } from "../src/forge.ts";
import { Lab, npr } from "../src/lab.ts";

let lab: Lab | undefined;
afterEach(async () => {
  await lab?.close();
  lab = undefined;
});

describe("the Saakshi lab", () => {
  it("runs the real flow: an account opens, commits, and a member's portal verifies it", async () => {
    lab = await Lab.open();
    const ref = await lab.openAccount("alice", 5000);
    expect(lab.seq.committed).toBe(lab.seq.size);
    for (const who of ["sequencer", "regulator", "auditor", "federation"] as const) {
      expect(lab.balance(ref, who)).toBe(BigInt(npr(5000)));
    }
    const report = await lab.portal(ref, "auditor");
    expect(report.verdict).toBe("verified");
    expect(report.view?.balance).toBe(BigInt(npr(5000)));
    expect(await lab.allAlerts()).toEqual([]);
  });

  it("a forged batch of valid entries, signed with the sequencer key, is accepted by witnesses", async () => {
    lab = await Lab.open();
    const ref = await lab.openAccount("bob", 1000);
    const dep = lab.entry("teller1", "DEPOSIT", {
      accountRef: ref,
      amountPaisa: npr(10),
      channel: "COUNTER",
    });
    const replies = await Forger.push(lab, ["regulator"], Forger.over(lab).batch([dep]));
    expect(replies["regulator"]?.status).toBe(200);
    expect(lab.balance(ref, "regulator")).toBe(BigInt(npr(1010)));
  });

  it("an untouched database restarts cleanly, and so does a faithful rewrite of it", async () => {
    lab = await Lab.open();
    await lab.openAccount("carol", 1000);
    expect(await lab.restartSequencer()).toEqual({ ok: true });
    await rewriteLog(lab, await storedEntries(lab));
    expect(await lab.restartSequencer()).toEqual({ ok: true });
  });
});
