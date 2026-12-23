import { fileURLToPath } from "node:url";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import * as schema from "./schema.ts";

export { schema };

/** Any Drizzle Postgres database over the sequencer schema (node-postgres in prod, PGlite in tests). */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../drizzle", import.meta.url));

export interface Connection {
  db: Db;
  migrate(): Promise<void>;
  close(): Promise<void>;
}

/** Connects to a real Postgres (e.g. Neon) with a small pool. */
export function connectPostgres(url: string, maxConnections = 3): Connection {
  const pool = new pg.Pool({ connectionString: url, max: maxConnections });
  const db = drizzle({ client: pool, schema });
  return {
    db,
    migrate: () => migrate(db, { migrationsFolder: MIGRATIONS_DIR }),
    close: () => pool.end(),
  };
}
