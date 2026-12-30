import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { b64, signedCheckpointFromJson, verifyConsistency } from "@saakshi/tlog";
import { acct, clock, HASH, npr, openNet, resetClock, withApi, type Api, type Net } from "./kit.ts";

beforeEach(resetClock);

const ALICE = acct("alice");
const BOB = acct("bob");

async function openAccount(net: Net, ref: string, rupees: number): Promise<void> {
  const p = await net.submit("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH },
  });
  await net.submit("manager1", "APPROVE", { proposalSeq: p.body["seq"] });
  await net.submit("teller1", "EXECUTE", { proposalSeq: p.body["seq"] });
  await net.submit("teller1", "DEPOSIT", {
    accountRef: ref,
    amountPaisa: npr(rupees),
    channel: "COUNTER",
  });
}

/** Alice: 1,00,000 in, 1,000 out, a 50,000 withdrawal proposal holding funds. Bob: 100. */
async function scenario(): Promise<{ net: Net; api: Api; proposalSeq: number }> {
  const net = await openNet();
  await openAccount(net, ALICE, 100_000); // 1-4
  await net.submit("teller1", "WITHDRAWAL", { accountRef: ALICE, amountPaisa: npr(1_000) }); // 5
  await openAccount(net, BOB, 100); // 6-9
  const p = await net.submit("teller1", "PROPOSE", {
    action: { type: "WITHDRAWAL", accountRef: ALICE, amountPaisa: npr(50_000) },
  }); // 10
  return { net, api: await withApi(net), proposalSeq: p.body["seq"] as number };
}

describe("daily withdrawal limit (ADR-0020)", () => {
  it("tells each person what they paid out today; the server enforces the limit", async () => {
    const { net, api } = await scenario();
    const today = async (who: "teller" | "manager") =>
      (await api.get(who, "/v1/withdrawals/today")).json<unknown>();
    expect(await today("teller")).toEqual({ limitPaisa: npr(100_000), paidPaisa: npr(1_000) });
    expect(await today("manager")).toEqual({ limitPaisa: npr(100_000), paidPaisa: npr(0) });
    const cara = acct("cara");
    await openAccount(net, cara, 200_000);
    const pay = (rupees: number) =>
      net.submit("teller1", "WITHDRAWAL", { accountRef: cara, amountPaisa: npr(rupees) });
    for (let i = 0; i < 3; i++) expect((await pay(25_000)).status).toBe(202);
    expect(await pay(24_001)).toMatchObject({ status: 422, body: { code: "over-daily-limit" } });
    expect((await pay(24_000)).status).toBe(202);
    expect(await today("teller")).toEqual({ limitPaisa: npr(100_000), paidPaisa: npr(100_000) });
  });
});

describe("account view (step 4.6)", () => {
  it("shows balance, holds and the account's own entries, pending then committed", async () => {
    const { net, api } = await scenario();
    const view = await api.get("teller", `/v1/accounts/${ALICE}`);
    expect(view.status).toBe(200);
    const body = view.json<{ recentEntries: { seq: number; status: string }[] }>();
    expect(body).toMatchObject({
      status: "OPEN",
      balancePaisa: npr(99_000),
      heldPaisa: npr(50_000),
      availablePaisa: npr(49_000),
      holds: [{ proposalSeq: 10, amountPaisa: npr(50_000) }],
      loans: [],
    });
    expect(body.recentEntries.map((e) => e.seq)).toEqual([10, 5, 4, 3, 2, 1]);
    expect(new Set(body.recentEntries.map((e) => e.status))).toEqual(new Set(["pending"]));
    await net.seq.tick();
    const after = (await api.get("teller", `/v1/accounts/${ALICE}`)).json<{
      recentEntries: { status: string }[];
    }>();
    expect(new Set(after.recentEntries.map((e) => e.status))).toEqual(new Set(["committed"]));
    expect((await api.get("teller", `/v1/accounts/${acct("nobody")}`)).status).toBe(404);
    expect((await api.app.inject({ url: `/v1/accounts/${ALICE}` })).statusCode).toBe(401);
  });

  it("keeps the account index right when entries are renumbered and after a restart", async () => {
    const net = await openNet();
    await net.seq.tick();
    for (const c of Object.values(net.clients)) c.down = true;
    await net.submit("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
    }); // 1, will go stale
    clock.ms += 601_000;
    await net.submit("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: BOB, kycDocHash: HASH },
    }); // 2 -> 1
    await net.seq.tick();
    expect(net.seq.accountSeqs(ALICE)).toEqual([]);
    expect(net.seq.accountSeqs(BOB)).toEqual([1]);
    const again = await net.reopen();
    expect(again.accountSeqs(BOB)).toEqual([1]);
  });
});

describe("approval inbox (step 4.6)", () => {
  it("marks proposals the caller can approve, and moves them to ready", async () => {
    const { net, api, proposalSeq } = await scenario();
    const inbox = async (user: string, query = "status=open") =>
      (await api.get(user, `/v1/proposals?${query}`)).json<{
        items: { seq: number; canApprove: boolean; state: string }[];
        nextCursor: string | null;
      }>();
    expect((await inbox("manager")).items).toMatchObject([
      { seq: proposalSeq, canApprove: true, state: "open" },
    ]);
    expect((await inbox("teller")).items[0]?.canApprove).toBe(false); // proposer
    expect((await inbox("board")).items[0]?.canApprove).toBe(false); // role not required
    expect((await inbox("newbie")).items[0]?.canApprove).toBe(false); // no key on the log

    await net.submit("manager1", "APPROVE", { proposalSeq });
    expect((await inbox("manager")).items).toEqual([]);
    expect((await inbox("manager2", "status=ready")).items).toMatchObject([
      { seq: proposalSeq, canApprove: false, state: "ready" },
    ]);
    const executed = await inbox("manager", "status=executed");
    expect(executed.items.map((p) => p.seq)).toEqual([6, 1]); // the two ACCOUNT_OPENs
    const page = await inbox("manager", "status=executed&limit=1");
    expect(page.nextCursor).toBe("6");
    expect(
      (await inbox("manager", "status=executed&limit=1&cursor=6")).items.map((p) => p.seq),
    ).toEqual([1]);
    expect((await inbox("manager", "action=WITHDRAWAL")).items.map((p) => p.seq)).toEqual([
      proposalSeq,
    ]);
    expect((await inbox("manager", "flag=LARGE")).items).toEqual([]);
    expect((await api.get("manager", "/v1/proposals?status=weird")).status).toBe(400);
    expect((await api.get("manager", "/v1/proposals?limit=1000")).status).toBe(400);

    const one = await api.get("manager", `/v1/proposals/${String(proposalSeq)}`);
    expect(one.json()).toMatchObject({
      seq: proposalSeq,
      state: "ready",
      requirements: [{ role: "MANAGER", count: 1, approved: 1 }],
    });
    expect((await api.get("manager", "/v1/proposals/999")).status).toBe(404);
    expect((await api.get("manager", "/v1/proposals/x")).status).toBe(404);
  });

  it("reports expired proposals", async () => {
    const { api } = await scenario();
    clock.ms += 8 * 86_400_000;
    const r = await api.get("manager", "/v1/proposals?status=expired");
    expect(r.json<{ items: { state: string }[] }>().items.map((p) => p.state)).toEqual(["expired"]);
  });
});

describe("entries, checkpoint, proofs, dashboard (step 4.6)", () => {
  it("lists entries for managers only and serves single entries with proofs once committed", async () => {
    const { net, api } = await scenario();
    expect((await api.get("teller", "/v1/entries")).status).toBe(403);
    const list = (await api.get("manager", "/v1/entries?from=8&limit=2")).json<{
      items: { seq: number }[];
      nextCursor: string | null;
    }>();
    expect(list.items.map((e) => e.seq)).toEqual([8, 9]);
    expect(list.nextCursor).toBe("10");
    expect((await api.get("manager", "/v1/entries?from=10")).json()).toMatchObject({
      nextCursor: null,
    });
    expect((await api.get("manager", "/v1/entries?limit=0")).status).toBe(400);

    expect((await api.get("teller", "/v1/entries/5")).json()).toMatchObject({
      seq: 5,
      status: "pending",
    });
    await net.seq.tick();
    const one = (await api.get("teller", "/v1/entries/5")).json<{
      status: string;
      inclusionProof: string[];
    }>();
    expect(one.status).toBe("committed");
    expect(one.inclusionProof.length).toBeGreaterThan(0);
    expect((await api.get("teller", "/v1/entries/99")).status).toBe(404);
  });

  it("serves the committed checkpoint and consistency proofs publicly", async () => {
    const net = await openNet();
    const api = await withApi(net);
    expect((await api.app.inject({ url: "/v1/checkpoint" })).statusCode).toBe(404);
    await net.seq.tick();
    const first = signedCheckpointFromJson(
      (await api.app.inject({ url: "/v1/checkpoint" })).json(),
    );
    clock.ms += 1000;
    await openAccount(net, ALICE, 10);
    await net.seq.tick();
    const second = signedCheckpointFromJson(
      (await api.app.inject({ url: "/v1/checkpoint" })).json(),
    );
    expect(second.cosignatures).toHaveLength(3);
    const res = await api.app.inject({
      url: `/v1/proofs/consistency?first=1&second=${String(second.treeSize)}`,
    });
    const proof = res.json<{ proof: string[] }>().proof.map((p) => b64.decode(p));
    expect(verifyConsistency(1, second.treeSize, proof, first.rootHash, second.rootHash)).toBe(
      true,
    );
    expect(
      (await api.app.inject({ url: "/v1/proofs/consistency?first=0&second=1" })).statusCode,
    ).toBe(400);
    expect(
      (await api.app.inject({ url: "/v1/proofs/consistency?first=1&second=99" })).statusCode,
    ).toBe(400);
  });

  it("summarizes the coop for managers and board", async () => {
    const { api } = await scenario();
    expect((await api.get("teller", "/v1/dashboard/summary")).status).toBe(403);
    expect((await api.get("board", "/v1/dashboard/summary")).json()).toMatchObject({
      size: 11,
      committedSize: 0,
      pending: 11,
      accounts: 2,
      totalBalancesPaisa: npr(99_100),
      loansOutstandingPaisa: "0",
      openProposals: 1,
      readyProposals: 0,
      vault: { ktm: npr(99_100) },
      mode: "normal",
    });
  });
});

describe("server-sent events (step 4.6)", () => {
  let close: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await close?.();
    close = null;
  });

  it("streams proposal and commit events to signed-in staff", async () => {
    const net = await openNet();
    const api = await withApi(net, { heartbeatMs: 20 });
    const url = await api.app.listen({ port: 0, host: "127.0.0.1" });
    close = () => api.app.close();
    expect((await fetch(`${url}/v1/events`)).status).toBe(401);
    const { cookie } = await api.as("teller");
    const ctrl = new AbortController();
    const res = await fetch(`${url}/v1/events`, { headers: { cookie }, signal: ctrl.signal });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    let text = "";
    const readUntil = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
    };
    await readUntil(": connected");
    await net.submit("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
    });
    await net.seq.tick();
    await readUntil("event: intent.committed");
    await readUntil(": ping");
    expect(text).toContain("event: proposal.updated");
    expect(text).toContain('"type":"intent.committed"');
    ctrl.abort();
  });

  it("ends open streams when the server closes, so a restart never waits on a browser", async () => {
    const net = await openNet();
    const api = await withApi(net);
    const url = await api.app.listen({ port: 0, host: "127.0.0.1" });
    const { cookie } = await api.as("teller");
    const res = await fetch(`${url}/v1/events`, { headers: { cookie } });
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    await reader.read(); // ": connected"
    const closed = api.app.close().then(() => "closed");
    const timeout = new Promise((r) => {
      setTimeout(() => {
        r("still waiting");
      }, 5_000);
    });
    expect(await Promise.race([closed, timeout])).toBe("closed");
    expect((await reader.read()).done).toBe(true);
  });
});
