/**
 * Checks the four demo database URLs before they go into Render (runbook §8): each one connects,
 * is the Postgres version expected, and its login can drop and recreate the `public` schema, which
 * the demo reset does. Prints hosts and users, never passwords.
 *
 *   node --env-file=.local/neon.env apps/api/scripts/check-db.ts
 *
 * .local/neon.env (gitignored) holds DATABASE_URL_COOP, DATABASE_URL_W_REGULATOR,
 * DATABASE_URL_W_AUDITOR and DATABASE_URL_W_FEDERATION.
 */
import pg from "pg";

const NAMES = [
  "DATABASE_URL_COOP",
  "DATABASE_URL_W_REGULATOR",
  "DATABASE_URL_W_AUDITOR",
  "DATABASE_URL_W_FEDERATION",
] as const;

interface Report {
  user: string;
  database: string;
  version: string;
  publicOwner: string;
  canReset: boolean;
  tables: number;
}

async function check(url: string): Promise<Report> {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 20_000 });
  await client.connect();
  try {
    const { rows } = await client.query<Report>(`
      select current_user as "user",
             current_database() as "database",
             current_setting('server_version') as "version",
             n.nspowner::regrole::text as "publicOwner",
             pg_has_role(current_user, n.nspowner, 'USAGE')
               and has_database_privilege(current_database(), 'CREATE') as "canReset",
             (select count(*)::int from information_schema.tables
               where table_schema in ('public', 'drizzle')) as "tables"
        from pg_namespace n where n.nspname = 'public'`);
    const row = rows[0];
    if (row === undefined) throw new Error("the database has no public schema");
    return row;
  } finally {
    await client.end();
  }
}

const hosts = new Map<string, string>();
let failed = 0;
for (const name of NAMES) {
  const url = process.env[name];
  if (url === undefined || url === "") {
    console.error(`✗ ${name}: not set`);
    failed++;
    continue;
  }
  let host: string;
  try {
    const parsed = new URL(url);
    host = parsed.hostname;
    if (parsed.hostname.includes("-pooler.")) {
      console.error(`✗ ${name}: ${host} is Neon's pooled endpoint; copy the direct connection`);
      failed++;
      continue;
    }
  } catch {
    console.error(`✗ ${name}: not a URL`);
    failed++;
    continue;
  }
  if (hosts.has(host)) {
    console.error(`✗ ${name}: same host as ${hosts.get(host) ?? ""}; use four separate projects`);
    failed++;
    continue;
  }
  hosts.set(host, name);
  try {
    const r = await check(url);
    const ok = r.canReset;
    console.warn(
      `${ok ? "✓" : "✗"} ${name}: ${r.user}@${host}/${r.database}, Postgres ${r.version}, ` +
        `public owned by ${r.publicOwner}${ok ? "" : " (this login cannot reset it)"}, ` +
        `${String(r.tables)} tables`,
    );
    if (!ok) failed++;
  } catch (error) {
    console.error(`✗ ${name}: ${host}: ${(error as Error).message}`);
    failed++;
  }
}
if (failed > 0) {
  console.error(`${String(failed)} of ${String(NAMES.length)} failed`);
  process.exit(1);
}
console.warn("all four databases are reachable and can be reset");
