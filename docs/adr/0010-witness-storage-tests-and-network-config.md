# ADR-0010: Witness storage tests on PGlite; one network config file

## Status

Accepted

## Context

The witness keeps its state in Postgres (Neon in the hosted demo, ADR-0007). The plan was to test it against a real Postgres started by Testcontainers. Testcontainers needs Docker, and Docker is not installed on the development machine. Requiring it would also make CI and a first clone slower and heavier.

Every witness also needs the same facts about the network: the log id, the sequencer's public key, the witnesses (id, public key, URL), the quorum, and which GENESIS entry starts the log.

## Decision

1. **Tests use [PGlite](https://pglite.dev/)** (`@electric-sql/pglite`), a WASM build of Postgres that runs in-process. Each test opens a fresh in-memory database and applies the same Drizzle migrations (`apps/witness/drizzle/`) that production applies. Production code talks to Drizzle's `PgDatabase` interface, so the same `DrizzleStore` runs on PGlite in tests and on node-postgres in production.
2. **`connectPostgres()` is not covered by tests.** It is six lines of driver wiring, so it is excluded from coverage rather than mocked.
3. **Witness coverage gate:** 95% for lines, statements and functions, and 85% for branches. The uncovered branches are defensive fallbacks, for example malformed JSON in our own tables. The pure packages (tlog, shared, rules) keep 95% on every metric.
4. **Network config** (`packages/config`) is one strict JSON document, validated with zod: `logId`, `sequencerPublicKey`, `quorum`, `witnesses[]`, and `genesisHash` (SHA-256 of the GENESIS leaf data). Witness ids must be unique and the quorum cannot exceed the number of witnesses. A witness refuses to start if its own id is missing, if the stored GENESIS does not hash to `genesisHash`, or if the stored log fails replay.

## Consequences

- `pnpm install && pnpm test` works with no services running.
- PGlite is real Postgres compiled to WASM, so SQL, constraints, transactions and `bytea`/`jsonb` behave as in production. Connection pooling, network failures and Neon-specific behaviour are not exercised. The readiness test simulates an unreachable database with a failing `ping`.
- If Docker becomes available, a Testcontainers suite can be added next to the PGlite one without changing production code.
