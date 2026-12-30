/**
 * The Saakshi side of the evaluation: a real sequencer and three real witnesses, each on its own
 * PGlite database, sharing a virtual clock. Nothing here is a mock of Saakshi: attacks drive the
 * same `Sequencer`, `Witness` and portal verification code that runs in production. Keys and the
 * genesis come from the witness test kit, so every lab is deterministic apart from the random
 * data an attack chooses.
 *
 * The attacker in this lab controls the coop's server: its database and the sequencer's secret
 * key. The witnesses belong to other organisations and are not the attacker's, unless an attack
 * says so (E11).
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { FastifyInstance } from "fastify";
import {
  DrizzleSequencerStore,
  localWitnessClient,
  MIGRATIONS_DIR,
  Sequencer,
  SequencerStartupError,
  sequencerSchema,
  type Db,
  type Reply,
} from "@saakshi/api";
import { buildWitnessApp, type Witness } from "@saakshi/witness";
import {
  acct,
  clock,
  genesisEntry,
  HASH,
  network,
  now,
  npr,
  openWitness,
  P,
  SEQUENCER_SK,
  signedEntry,
  T0,
  WITNESS_IDS,
  type Person,
  type PersonName,
  type WitnessId,
} from "@saakshi/witness/test-kit";
import type { Entry, EntryKind } from "@saakshi/shared";
import {
  verifyAccount,
  type FetchJson,
  type PortalConfig,
  type VerificationReport,
} from "@saakshi/web/portal-verify";

export { acct, HASH, npr, P, T0, WITNESS_IDS, type PersonName, type WitnessId };

export type StartResult = { ok: true } | { ok: false; code: string; message: string };

export interface AlertRow {
  type: string;
  severity: string;
}

/** Hosts in the test network config (`http://witness-0.test`, ...) mapped to witness ids. */
const HOSTS: Record<string, WitnessId> = Object.fromEntries(
  network().witnesses.map((w) => [new URL(w.url).host, w.id as WitnessId]),
);

let intentCounter = 500_000;

/** The attacks read a witness far more often than one visitor would. */
const LAB_READS = { readLimitPerIp: 1_000_000 };

export class Lab {
  seq: Sequencer;
  readonly seqDb: { db: Db; pg: PGlite };
  readonly witnesses: Record<WitnessId, Witness>;
  readonly apps: Record<WitnessId, FastifyInstance>;
  /** Witness reads by URL go through this; an attack may replace one host's answers (E11). */
  readonly fetchOverride = new Map<WitnessId, FetchJson>();
  private readonly store: DrizzleSequencerStore;

  private constructor(
    seq: Sequencer,
    seqDb: { db: Db; pg: PGlite },
    store: DrizzleSequencerStore,
    witnesses: Record<WitnessId, Witness>,
    apps: Record<WitnessId, FastifyInstance>,
  ) {
    this.seq = seq;
    this.seqDb = seqDb;
    this.store = store;
    this.witnesses = witnesses;
    this.apps = apps;
  }

  static async open(): Promise<Lab> {
    clock.ms = T0;
    const pg = new PGlite();
    const db = drizzle({ client: pg, schema: sequencerSchema });
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    const seqDb = { db: db as unknown as Db, pg };
    const witnesses = {
      regulator: (await openWitness("regulator")).witness,
      auditor: (await openWitness("auditor")).witness,
      federation: (await openWitness("federation")).witness,
    };
    const apps = {
      regulator: await buildWitnessApp(witnesses.regulator, false, LAB_READS),
      auditor: await buildWitnessApp(witnesses.auditor, false, LAB_READS),
      federation: await buildWitnessApp(witnesses.federation, false, LAB_READS),
    };
    const store = new DrizzleSequencerStore(seqDb.db);
    const seq = await Lab.startSequencer(store, witnesses);
    const lab = new Lab(seq, seqDb, store, witnesses, apps);
    await lab.commit();
    return lab;
  }

  private static startSequencer(
    store: DrizzleSequencerStore,
    witnesses: Record<WitnessId, Witness>,
  ): Promise<Sequencer> {
    return Sequencer.open({
      network: network(),
      secretKey: SEQUENCER_SK,
      store,
      witnesses: WITNESS_IDS.map((id) => localWitnessClient(witnesses[id])),
      genesis: genesisEntry(),
      clock: now,
    });
  }

  /** Signs an entry as `who` (seq 0: the sequencer assigns the real one). */
  entry(
    who: PersonName | Person,
    kind: EntryKind,
    body: unknown,
    opts: { seq?: number; signedAt?: string } = {},
  ): Entry {
    const p = typeof who === "string" ? P[who] : who;
    return signedEntry(opts.seq ?? 0, p, kind, body, intentCounter++, opts.signedAt);
  }

  submitEntry(e: Entry): Promise<Reply> {
    return this.seq.submit({ signed: e.signed, sig: e.sig });
  }

  submit(who: PersonName | Person, kind: EntryKind, body: unknown): Promise<Reply> {
    return this.submitEntry(this.entry(who, kind, body));
  }

  /** Seals and replicates what is waiting; resolves once the witnesses answered. */
  async commit(): Promise<void> {
    await this.seq.tick();
  }

  get nowMs(): number {
    return clock.ms;
  }

  advance(ms: number): void {
    clock.ms += ms;
  }

  /** Opens an account through the real flow (propose, approve, execute) and deposits into it. */
  async openAccount(name: string, rupees: number): Promise<string> {
    const ref = acct(`${name}-${String(intentCounter)}`);
    const p = await this.must(
      this.submit("teller1", "PROPOSE", {
        action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH },
      }),
    );
    const proposalSeq = p.body["seq"] as number;
    await this.must(this.submit("manager1", "APPROVE", { proposalSeq }));
    await this.must(this.submit("teller1", "EXECUTE", { proposalSeq }));
    if (rupees > 0) {
      await this.must(
        this.submit("teller1", "DEPOSIT", {
          accountRef: ref,
          amountPaisa: npr(rupees),
          channel: "COUNTER",
        }),
      );
    }
    await this.commit();
    return ref;
  }

  /** Submits and throws unless accepted: for the honest set-up steps of an attack. */
  async must(reply: Promise<Reply>): Promise<Reply> {
    const r = await reply;
    if (r.status !== 202) throw new Error(`set-up step rejected: ${JSON.stringify(r.body)}`);
    return r;
  }

  /** The balance as one party sees it (paisa); null if that party has no such account. */
  balance(ref: string, who: "sequencer" | WitnessId): bigint | null {
    const state = who === "sequencer" ? this.seq.state : this.witnesses[who].rules;
    return state.accounts.get(ref)?.balance ?? null;
  }

  async alerts(id: WitnessId): Promise<AlertRow[]> {
    const rows = await this.witnesses[id].store.listAlerts(500);
    return rows.map((r) => ({ type: r.type, severity: r.severity }));
  }

  /** Alert types raised by any witness, as `witness:TYPE`. */
  async allAlerts(): Promise<string[]> {
    const out: string[] = [];
    for (const id of WITNESS_IDS)
      for (const a of await this.alerts(id)) out.push(`${id}:${a.type}`);
    return out;
  }

  /** GET over the witnesses' real HTTP routes (in-process). */
  readonly fetchJson: FetchJson = async (url) => {
    const u = new URL(url);
    const id = HOSTS[u.host];
    if (id === undefined) throw new Error(`no such witness host ${u.host}`);
    const override = this.fetchOverride.get(id);
    if (override !== undefined) return override(url);
    const res = await this.apps[id].inject({ method: "GET", url: u.pathname + u.search });
    if (res.statusCode !== 200) throw new Error(`HTTP ${String(res.statusCode)} from ${url}`);
    return res.json<unknown>();
  };

  /** What a member's portal, served by witness `self`, reports for the account. */
  async portal(ref: string, self: WitnessId = "regulator"): Promise<VerificationReport> {
    const res = await this.apps[self].inject({ method: "GET", url: "/v1/network" });
    const config = res.json<PortalConfig>();
    const base = network().witnesses.find((w) => w.id === self)?.url ?? "";
    return verifyAccount(config, ref, this.fetchJson, `${base}/`);
  }

  /** One gossip round on every witness: each fetches its peers' latest checkpoints. */
  async gossip(): Promise<void> {
    for (const id of WITNESS_IDS) {
      await this.witnesses[id].gossipOnce((url) => this.fetchJson(`${url}/v1/checkpoint`));
    }
  }

  /** Restarts the sequencer from its database, as after a crash, deploy or nightly reboot. */
  async restartSequencer(): Promise<StartResult> {
    this.seq.stop();
    try {
      this.seq = await Lab.startSequencer(this.store, this.witnesses);
      return { ok: true };
    } catch (e) {
      if (e instanceof SequencerStartupError)
        return { ok: false, code: e.code, message: e.message };
      throw e;
    }
  }

  async close(): Promise<void> {
    this.seq.stop();
    for (const id of WITNESS_IDS) {
      this.witnesses[id].stopGossip();
      await this.apps[id].close();
    }
  }
}
