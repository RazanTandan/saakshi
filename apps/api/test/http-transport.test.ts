import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { buildWitnessApp, type Witness } from "@saakshi/witness";
import { genesisEntry, now, openWitness, SEQUENCER_SK } from "@saakshi/witness/test-kit";
import { Sequencer } from "../src/sequencer.ts";
import { DrizzleSequencerStore } from "../src/store.ts";
import { httpWitnessClient } from "../src/witness-client.ts";
import { clock, network, openSeqDb, resetClock } from "./kit.ts";

const servers: FastifyInstance[] = [];

beforeEach(resetClock);
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.close()));
});

async function serve(app: FastifyInstance): Promise<string> {
  servers.push(app);
  return app.listen({ port: 0, host: "127.0.0.1" });
}

describe("witness transport over HTTP (step 4.3)", () => {
  it("commits through three witnesses on real sockets, including POST /v1/committed", async () => {
    const ws: Witness[] = [];
    const clients = [];
    for (const id of ["regulator", "auditor", "federation"] as const) {
      const w = (await openWitness(id)).witness;
      ws.push(w);
      clients.push(httpWitnessClient(id, await serve(await buildWitnessApp(w))));
    }
    const db = await openSeqDb();
    const seq = await Sequencer.open({
      network: network(),
      secretKey: SEQUENCER_SK,
      store: new DrizzleSequencerStore(db.db),
      witnesses: clients,
      genesis: genesisEntry(),
      clock: now,
    });
    expect(seq.readOnly).toBeNull();
    await seq.tick();
    expect(seq.committed).toBe(1);
    for (const w of ws) expect(w.latestCheckpoint()?.committed).toBe(true);
  });

  it("times out, survives non-JSON replies and reports HTTP errors", async () => {
    const slow = Fastify();
    slow.get("/v1/state", async () => new Promise(() => undefined)); // never answers
    slow.post("/v1/checkpoints", async (_req, reply) => reply.type("text/plain").send("oops"));
    const url = await serve(slow);
    const client = httpWitnessClient("regulator", `${url}/`, { timeoutMs: 200 });
    await expect(client.state()).rejects.toThrow();
    expect(await client.submit({})).toEqual({ status: 200, body: {} });

    const missing = httpWitnessClient("auditor", url);
    expect((await missing.committed({})).status).toBe(404);

    const broken = Fastify();
    broken.get("/v1/state", async (_req, reply) => reply.code(500).send({ error: "x" }));
    const b = httpWitnessClient("federation", await serve(broken));
    await expect(b.state()).rejects.toThrow("HTTP 500");
  });

  it("starts with unreachable witnesses (not read-only) and commits once they come up", async () => {
    const db = await openSeqDb();
    const w = {
      regulator: (await openWitness("regulator")).witness,
      auditor: (await openWitness("auditor")).witness,
    };
    // The regulator is not listening yet and the federation address has nothing behind it.
    const dead = httpWitnessClient("federation", "http://127.0.0.1:9", { timeoutMs: 200 });
    let regUrl: string | null = null;
    const lateReg = {
      id: "regulator",
      submit: (b: unknown) =>
        regUrl === null
          ? Promise.reject(new Error("down"))
          : httpWitnessClient("regulator", regUrl).submit(b),
      committed: (c: unknown) =>
        regUrl === null
          ? Promise.reject(new Error("down"))
          : httpWitnessClient("regulator", regUrl).committed(c),
      state: () =>
        regUrl === null
          ? Promise.reject(new Error("down"))
          : httpWitnessClient("regulator", regUrl).state(),
    };
    const seq = await Sequencer.open({
      network: network(),
      secretKey: SEQUENCER_SK,
      store: new DrizzleSequencerStore(db.db),
      witnesses: [
        lateReg,
        httpWitnessClient("auditor", await serve(await buildWitnessApp(w.auditor))),
        dead,
      ],
      genesis: genesisEntry(),
      clock: now,
    });
    expect(seq.readOnly).toBeNull();
    expect(seq.witnessStatus().map((s) => s.status)).toEqual(["UNREACHABLE", "OK", "UNREACHABLE"]);
    await seq.tick();
    expect(seq.committed).toBe(0);
    regUrl = await serve(await buildWitnessApp(w.regulator));
    clock.ms += 60_000;
    await seq.tick();
    expect(seq.committed).toBe(1);
  });
});
