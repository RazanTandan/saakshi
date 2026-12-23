/** Sequencer test kit: three real witnesses (each on its own PGlite) plus a sequencer. */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Entry, EntryKind } from "@saakshi/shared";
import { MIGRATIONS_DIR, schema, type Db } from "../src/db/index.ts";
import { Sequencer, type SequencerOptions } from "../src/sequencer.ts";
import { DrizzleSequencerStore, type SequencerStore } from "../src/store.ts";
import {
  localWitnessClient,
  type WitnessClient,
  type WitnessReply,
} from "../src/witness-client.ts";
import {
  clock,
  genesisEntry,
  network,
  now,
  openWitness,
  P,
  SEQUENCER_SK,
  signedEntry,
  T0,
  type Person,
  type PersonName,
  type WitnessId,
} from "@saakshi/witness/test-kit";
import type { Witness } from "@saakshi/witness";

export { acct, clock, HASH, network, npr, P, T0, WITNESS_IDS } from "@saakshi/witness/test-kit";

export interface SeqDb {
  db: Db;
  pg: PGlite;
}

export async function openSeqDb(): Promise<SeqDb> {
  const pg = new PGlite();
  const db = drizzle({ client: pg, schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return { db: db as unknown as Db, pg };
}

/** A witness client that can be switched off, or made to answer with a canned reply. */
export interface Switchable extends WitnessClient {
  down: boolean;
  override: ((batch: unknown) => WitnessReply | null) | null;
  calls: number;
}

export function switchable(inner: WitnessClient): Switchable {
  const c: Switchable = {
    id: inner.id,
    down: false,
    override: null,
    calls: 0,
    submit: async (batch) => {
      c.calls++;
      if (c.down) throw new Error(`${inner.id} unreachable`);
      const canned = c.override?.(batch) ?? null;
      return canned ?? inner.submit(batch);
    },
    committed: async (cp) => {
      if (c.down) throw new Error(`${inner.id} unreachable`);
      return inner.committed(cp);
    },
    state: async () => {
      if (c.down) throw new Error(`${inner.id} unreachable`);
      return inner.state();
    },
  };
  return c;
}

export interface Net {
  seq: Sequencer;
  db: SeqDb;
  store: SequencerStore;
  witnesses: Record<WitnessId, Witness>;
  clients: Record<WitnessId, Switchable>;
  /** Signs an entry as `who` and submits it. */
  submit(
    who: PersonName | Person,
    kind: EntryKind,
    body: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }>;
  entry(who: PersonName | Person, kind: EntryKind, body: unknown): Entry;
  reopen(): Promise<Sequencer>;
}

let intentCounter = 10_000;

export async function openNet(
  opts: {
    db?: SeqDb;
    witnesses?: Record<WitnessId, Witness>;
    seq?: Partial<SequencerOptions>;
  } = {},
): Promise<Net> {
  const db = opts.db ?? (await openSeqDb());
  const witnesses = opts.witnesses ?? {
    regulator: (await openWitness("regulator")).witness,
    auditor: (await openWitness("auditor")).witness,
    federation: (await openWitness("federation")).witness,
  };
  const clients = {
    regulator: switchable(localWitnessClient(witnesses.regulator)),
    auditor: switchable(localWitnessClient(witnesses.auditor)),
    federation: switchable(localWitnessClient(witnesses.federation)),
  };
  const store = new DrizzleSequencerStore(db.db);
  const open = () =>
    Sequencer.open({
      network: network(),
      secretKey: SEQUENCER_SK,
      store,
      witnesses: [clients.regulator, clients.auditor, clients.federation],
      genesis: genesisEntry(),
      clock: now,
      ...opts.seq,
    });
  const net: Net = {
    seq: await open(),
    db,
    store,
    witnesses,
    clients,
    entry(who, kind, body) {
      const p = typeof who === "string" ? P[who] : who;
      return signedEntry(0, p, kind, body, intentCounter++);
    },
    submit(who, kind, body) {
      const e = net.entry(who, kind, body);
      return net.seq.submit({ signed: e.signed, sig: e.sig });
    },
    async reopen() {
      net.seq.stop();
      net.seq = await open();
      return net.seq;
    },
  };
  return net;
}

export function resetClock(): void {
  clock.ms = T0;
}

// ---------------------------------------------------------------------------
// HTTP API on top of a Net

import type { FastifyInstance } from "fastify";
import { hashPassword } from "../src/auth/password.ts";
import { buildApi, type ApiOptions } from "../src/http/app.ts";
import { DrizzleStaffStore, type StaffRole } from "../src/staff-store.ts";

export interface Api {
  app: FastifyInstance;
  staff: DrizzleStaffStore;
  /** Logs in once per user and reuses the session. */
  as(user: string): Promise<{ cookie: string; csrf: string }>;
  get(
    user: string,
    url: string,
  ): Promise<{ status: number; json: <T = Record<string, unknown>>() => T }>;
}

/** Staff usernames map to the kit's people (same personId, so their on-log keys apply). */
export const STAFF: [string, StaffRole, string][] = [
  ["teller", "TELLER", "teller1"],
  ["manager", "MANAGER", "manager1"],
  ["manager2", "MANAGER", "manager2"],
  ["board", "BOARD", "board1"],
  ["newbie", "TELLER", "newbie"],
];

export async function withApi(net: Net, extra: Partial<ApiOptions> = {}): Promise<Api> {
  const staff = new DrizzleStaffStore(net.db.db);
  for (const [id, role, personId] of STAFF) {
    await staff.createStaff({
      id,
      username: id,
      passwordHash: hashPassword(`pw-${id}`, { m: 256, t: 1, p: 1 }),
      displayName: id,
      role,
      orgId: "COOP",
      branchId: "ktm",
      personId,
    });
  }
  const app = await buildApi({
    sequencer: net.seq,
    staff,
    network: network(),
    clock: now,
    ...extra,
  });
  const sessions = new Map<string, { cookie: string; csrf: string }>();
  const api: Api = {
    app,
    staff,
    async as(user) {
      const known = sessions.get(user);
      if (known !== undefined) return known;
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: { username: user, password: `pw-${user}` },
        remoteAddress: `10.9.0.${String(sessions.size)}`,
      });
      const s = {
        cookie: String(res.headers["set-cookie"]).split(";")[0] ?? "",
        csrf: res.json<{ csrfToken: string }>().csrfToken,
      };
      sessions.set(user, s);
      return s;
    },
    async get(user, url) {
      const { cookie } = await api.as(user);
      const res = await app.inject({ url, headers: { cookie } });
      return { status: res.statusCode, json: <T>() => res.json<T>() };
    },
  };
  return api;
}
