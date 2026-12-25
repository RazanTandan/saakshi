/**
 * Step 6.2: portal verification against an in-memory log (test/portal-net.ts), one lie at a
 * time. The happy path against the real witnesses is in test/portal.test.tsx.
 */
import { describe, expect, it } from "vitest";
import { signedCheckpointToJson } from "@saakshi/tlog";
import { reportText, verifyAccount } from "../src/portal/verify.ts";
import { BASE, config, PortalNet, serve } from "./portal-net.ts";

function ledger() {
  const net = new PortalNet();
  const other = net.open("other member");
  const sita = net.open("sita");
  const dep = net.deposit(sita, 5_000_000n);
  net.deposit(other, 100n);
  net.deposit(sita, 250_000n);
  return { net, sita, other, dep };
}

describe("member portal verification (step 6.2)", () => {
  it("verifies balance and history from two consistent witnesses", async () => {
    const { net, sita } = ledger();
    const { fetchJson, calls } = serve(net);
    const r = await verifyAccount(config(), sita, fetchJson, BASE);
    expect(r.problems).toEqual([]);
    expect(r.verdict).toBe("verified");
    expect(r.view).toMatchObject({ status: "OPEN", balance: 5_250_000n, available: 5_250_000n });
    expect(r.primary).toMatchObject({ witnessId: "regulator", treeSize: net.tree.size });
    expect(r.primary?.cosignedBy).toEqual(["auditor", "federation", "regulator"]);
    expect(r.secondary?.witnessId).toBe("auditor");
    // Relative witness URLs resolve against the page; the coop API is never called.
    expect(calls.every((c) => c.startsWith("http://portal.test/w/"))).toBe(true);
  });

  it("checks consistency whichever witness is ahead", async () => {
    const { net, sita } = ledger();
    const behind = net.tree.size;
    net.deposit(sita, 1n);
    for (const sizes of [{ regulator: behind }, { auditor: behind }]) {
      const { fetchJson, calls } = serve(net, { sizes });
      const r = await verifyAccount(config(), sita, fetchJson, BASE);
      expect(r.verdict).toBe("verified");
      const proof = calls.find((c) => c.includes("/v1/proofs/consistency"));
      // The proof comes from the witness holding the larger tree.
      expect(proof).toContain(sizes.regulator === undefined ? "/w/regulator/" : "/w/auditor/");
      expect(r.view?.balance).toBe(sizes.regulator === undefined ? 5_250_001n : 5_250_000n);
    }
  });

  it("refuses a checkpoint without enough valid cosignatures or a sequencer signature", async () => {
    const { net, sita } = ledger();
    const forged = net.account(sita);
    // One real cosignature, and the auditor's "cosignature" made with the regulator's key.
    const one = signedCheckpointToJson(net.checkpoint(net.tree.size, ["regulator"]));
    const fake = { ...(one.cosignatures[0] ?? { sig: "", cosignedAt: "" }), witnessId: "auditor" };
    forged.checkpoint = { ...one, cosignatures: [...one.cosignatures, fake] };
    let r = await verifyAccount(
      config(),
      sita,
      serve(net, {
        override: { regulator: (p) => (p.startsWith("/v1/accounts/") ? forged : undefined) },
      }).fetchJson,
      BASE,
    );
    expect(r.verdict).toBe("warning");
    expect(r.problems).toMatchObject([{ code: "bad-checkpoint", witnessId: "regulator" }]);
    expect(r.view).toBeUndefined();

    const resigned = net.account(sita);
    resigned.checkpoint = {
      ...resigned.checkpoint,
      sequencerSig: resigned.checkpoint.cosignatures[0]?.sig ?? "",
    };
    r = await verifyAccount(
      config(),
      sita,
      serve(net, {
        override: { regulator: (p) => (p.startsWith("/v1/accounts/") ? resigned : undefined) },
      }).fetchJson,
      BASE,
    );
    expect(r.problems[0]?.code).toBe("bad-checkpoint");
  });

  it("refuses an entry that was changed after it was logged", async () => {
    const { net, sita, dep } = ledger();
    const reply = net.account(sita);
    const item = reply.entries.find((e) => e.entry?.seq === dep);
    if (item?.entry === undefined) throw new Error("deposit missing");
    item.entry = {
      ...item.entry,
      signed: {
        ...item.entry.signed,
        body: { accountRef: sita, amountPaisa: "999999999", channel: "COUNTER" },
      },
    };
    const r = await verifyAccount(
      config(),
      sita,
      serve(net, {
        override: { regulator: (p) => (p.startsWith("/v1/accounts/") ? reply : undefined) },
      }).fetchJson,
      BASE,
    );
    expect(r.problems).toMatchObject([{ code: "bad-proof", witnessId: "regulator" }]);
  });

  it("catches a witness hiding an entry, and still counts the hidden entry", async () => {
    const { net, sita, dep } = ledger();
    const reply = net.account(sita);
    reply.entries = reply.entries.filter((e) => e.entry?.seq !== dep);
    const r = await verifyAccount(
      config(),
      sita,
      serve(net, {
        override: { regulator: (p) => (p.startsWith("/v1/accounts/") ? reply : undefined) },
      }).fetchJson,
      BASE,
    );
    expect(r.verdict).toBe("warning");
    expect(r.problems).toMatchObject([{ code: "incomplete", witnessId: "auditor" }]);
    // The auditor's entry is proven too, so the balance includes it.
    expect(r.view?.balance).toBe(5_250_000n);
  });

  it("detects a fork between witnesses", async () => {
    const { net, sita } = ledger();
    // A second history with the same prefix but a different last entry.
    const evil = new PortalNet();
    for (const e of net.entries.slice(0, -1)) evil.append(e.signed.kind, e.signed.body, []);
    evil.deposit(sita, 1n);
    const sameSize = serve(net, {
      override: {
        auditor: (p) =>
          p === "/v1/checkpoint" ? signedCheckpointToJson(evil.checkpoint()) : undefined,
      },
    });
    let r = await verifyAccount(config(), sita, sameSize.fetchJson, BASE);
    expect(r.problems).toMatchObject([{ code: "fork", witnessId: "auditor" }]);

    evil.deposit(sita, 2n); // now larger: the consistency proof from the auditor cannot work
    const larger = serve(net, {
      override: {
        auditor: (p) =>
          p === "/v1/checkpoint"
            ? signedCheckpointToJson(evil.checkpoint())
            : p.startsWith("/v1/proofs/consistency")
              ? { proof: [] }
              : undefined,
      },
    });
    r = await verifyAccount(config(), sita, larger.fetchJson, BASE);
    expect(r.problems[0]?.code).toBe("fork");
  });

  it("falls back to another witness when the second one is down", async () => {
    const { net, sita } = ledger();
    let r = await verifyAccount(config(), sita, serve(net, { down: ["auditor"] }).fetchJson, BASE);
    expect(r.verdict).toBe("verified");
    expect(r.secondary?.witnessId).toBe("federation");

    r = await verifyAccount(
      config(),
      sita,
      serve(net, { down: ["auditor", "federation"] }).fetchJson,
      BASE,
    );
    expect(r.verdict).toBe("warning");
    expect(r.problems).toMatchObject([{ code: "no-second-witness" }]);
    expect(r.view?.balance).toBe(5_250_000n);

    r = await verifyAccount(config(), sita, serve(net, { down: ["regulator"] }).fetchJson, BASE);
    expect(r).toEqual({ verdict: "unavailable", accountRef: sita, problems: [] });
  });

  it("rejects answers from another log or in the wrong shape", async () => {
    const { net, sita } = ledger();
    const wrongLog = net.account(sita);
    const first = wrongLog.entries[0];
    if (first?.entry === undefined) throw new Error("no entries");
    first.entry = { ...first.entry, signed: { ...first.entry.signed, logId: "another-log" } };
    let r = await verifyAccount(
      config(),
      sita,
      serve(net, {
        override: { regulator: (p) => (p.startsWith("/v1/accounts/") ? wrongLog : undefined) },
      }).fetchJson,
      BASE,
    );
    expect(r.problems[0]?.code).toBe("wrong-log");

    for (const bad of [
      { entries: "no" },
      { checkpoint: {}, entries: [] },
      { ...net.account(sita), entries: [{ entry: 1 }] },
    ]) {
      r = await verifyAccount(
        config(),
        sita,
        serve(net, {
          override: { regulator: (p) => (p.startsWith("/v1/accounts/") ? bad : undefined) },
        }).fetchJson,
        BASE,
      );
      expect(r.problems[0]?.code).toBe("bad-response");
    }
    r = await verifyAccount(
      config(),
      sita,
      serve(net, {
        override: { auditor: (p) => (p === "/v1/checkpoint" ? { treeSize: "x" } : undefined) },
      }).fetchJson,
      BASE,
    );
    expect(r.problems).toMatchObject([{ code: "bad-response", witnessId: "auditor" }]);
  });

  it("shows an unknown card as an account that does not exist, and writes a report", async () => {
    const { net } = ledger();
    const r = await verifyAccount(config(), "A".repeat(43), serve(net).fetchJson, BASE);
    expect(r.verdict).toBe("verified");
    expect(r.view).toMatchObject({ status: "NONE", balance: 0n, history: [] });

    const { sita, dep } = ledger();
    const reply = net.account(sita);
    reply.entries = reply.entries.filter((e) => e.entry?.seq !== dep);
    const w = await verifyAccount(
      config(),
      sita,
      serve(net, {
        override: { regulator: (p) => (p.startsWith("/v1/accounts/") ? reply : undefined) },
      }).fetchJson,
      BASE,
    );
    const text = reportText(w, "2026-12-24T10:00:00.000Z");
    expect(text).toContain(`Account: ${sita}`);
    expect(text).toContain("Verdict: warning");
    expect(text).toContain("Problem: incomplete (auditor)");
    expect(text).toContain("Checkpoint from regulator: size");
  });
});
