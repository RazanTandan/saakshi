import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_DIR, schema } from "../src/db/index.ts";

async function fresh(): Promise<PGlite> {
  const pg = new PGlite();
  await migrate(drizzle({ client: pg, schema }), { migrationsFolder: MIGRATIONS_DIR });
  await pg.exec(`
    insert into log_meta (id, log_id, committed_size) values (1, 'saakshi-test', 0);
    insert into log_entries (seq, entry_jcs, leaf_hash, kind, intent_id, key_id)
      select g, '{}', '\\x00', 'DEPOSIT', 'i' || g, 'k' from generate_series(0, 4) g;
    insert into checkpoints (tree_size, root_hash, timestamp, sequencer_sig)
      values (3, '\\x01', now(), 's3'), (5, '\\x02', now(), 's5');
  `);
  return pg;
}

describe("sequencer schema (step 4.1)", () => {
  it("applies every migration and creates the Spec 04 tables", async () => {
    const pg = await fresh();
    const r = await pg.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by 1",
    );
    expect(r.rows.map((x) => x.table_name)).toEqual([
      "checkpoints",
      "intents",
      "kyc_files",
      "log_entries",
      "log_meta",
      "members",
      "pii_access_log",
      "related_parties",
      "sessions",
      "staff",
      "witness_status",
    ]);
  });

  it("refuses every UPDATE of a log entry, committed or not", async () => {
    const pg = await fresh();
    await expect(pg.exec("update log_entries set kind = 'X' where seq = 4")).rejects.toThrow(
      /append-only/,
    );
  });

  it("allows deleting the uncommitted tail but never committed entries", async () => {
    const pg = await fresh();
    await pg.exec("update log_meta set committed_size = 3");
    await expect(pg.exec("delete from log_entries where seq = 2")).rejects.toThrow(/committed/);
    await pg.exec("delete from log_entries where seq >= 3");
    const left = await pg.query("select seq from log_entries");
    expect(left.rows).toHaveLength(3);
  });

  it("never lets committed_size shrink or the log id change", async () => {
    const pg = await fresh();
    await pg.exec("update log_meta set committed_size = 3");
    await expect(pg.exec("update log_meta set committed_size = 2")).rejects.toThrow(/only grow/);
    await expect(pg.exec("update log_meta set log_id = 'other'")).rejects.toThrow(/only grow/);
    await expect(pg.exec("delete from log_meta")).rejects.toThrow(/cannot be deleted/);
  });

  it("protects signed checkpoints: fields immutable, committed ones permanent", async () => {
    const pg = await fresh();
    await expect(
      pg.exec("update checkpoints set root_hash = '\\x09' where tree_size = 3"),
    ).rejects.toThrow(/cannot be changed/);
    await pg.exec(
      "update checkpoints set cosignatures = '[1]', committed = true where tree_size = 3",
    );
    await expect(
      pg.exec("update checkpoints set committed = false where tree_size = 3"),
    ).rejects.toThrow(/uncommitted/);
    await expect(pg.exec("delete from checkpoints where tree_size = 3")).rejects.toThrow(
      /committed/,
    );
    await pg.exec("delete from checkpoints where tree_size = 5"); // uncommitted: truncation allowed
  });

  it("enforces staff roles and one member per NID", async () => {
    const pg = await fresh();
    await expect(
      pg.exec(
        "insert into staff (id, username, password_hash, display_name, role, person_id) values ('s1','u','h','d','REGULATOR','p')",
      ),
    ).rejects.toThrow(/staff_role/);
    await pg.exec(
      "insert into staff (id, username, password_hash, display_name, role, person_id) values ('s1','u','h','d','TELLER','p')",
    );
    const member = (id: string, ref: string) =>
      `insert into members (id, member_no, full_name, nid_enc, nid_hmac, kyc_doc_hash, account_ref, created_by)
       values ('${id}', '${id}', 'n', '\\x00', '\\xaa', 'h', '${ref}', 's1')`;
    await pg.exec(member("m1", "r1"));
    await expect(pg.exec(member("m2", "r2"))).rejects.toThrow(/nid_hmac/);
  });
});
