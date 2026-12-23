# ADR-0012: API details and the local runtime

## Status

Accepted

## Context

Spec 04 defines the API's routes and security model, and Spec 06 the test strategy. Building milestone 4 needed several smaller decisions the specs leave open. They are recorded here so they are not changed by accident.

## Decision

1. **Who a staff member is on the log comes from the log.** The API never stores which signing key belongs to a login. `GET /v1/auth/me`, the approval inbox and `canApprove` look up the person's active key in the rules state (`activeKeyByPerson`), which changes only through GENESIS and executed `GOV_ADD_KEY` / `GOV_REVOKE_KEY` proposals. `POST /v1/staff/me/key` only records a _pending_ public key, which still has to be added on the log by such a proposal. It is refused if the person already has an active key.
2. **CSRF: synchronizer token.** Each session has its own random token, returned at login. Every non-GET staff request must send it in `X-CSRF-Token`, compared in constant time. This is on top of `SameSite=Strict` cookies. Signed ledger writes (`POST /v1/intents`) need no session and no CSRF token; the Ed25519 signature authenticates them.
3. **KYC documents are JSON with base64**, not multipart. Uploads are at most 2 MB, so the 33% overhead is acceptable. One JSON body keeps validation in zod and the contract in OpenAPI simple. The type is checked by magic bytes, not by the declared MIME type.
4. **Problem details use a relative `type`** (`/problems/<code>`), resolved against the API's own origin (RFC 9457 allows this). There are no problem pages yet; `code` repeats the last path segment for clients.
5. **`GET /v1/intents/:id` is public.** Intent ids are random ULIDs known only to whoever submitted the entry, and the reply holds only log data that becomes public anyway once committed (the entry, the checkpoint and its inclusion proof). This lets witness-served UIs and member devices poll without a staff session.
6. **Rate limits are in memory**, with fixed windows: logins 5/min per IP and 20/hour per username; staff sessions 120/min; intents 120/min per signing key and 300/min per IP. One process serves the API (ADR-0007), so no shared store is needed. A `429` carries `Retry-After` (RFC 9110). The per-key intent limit can be raised with `INTENT_LIMIT_PER_KEY`, which is meant only for load tests.
7. **Local runs need no services.** `DATABASE_URL_*` accepts `pglite:<dir>` (embedded Postgres on disk) and `pglite:memory` as well as `postgres://`. `pnpm setup:local` writes a fresh network (keys, GENESIS, `config/network.json`, staff logins) into gitignored files. One image and one entry point run every mode (`MODE=cohosted | sequencer | witness`).
8. **If startup fails, everything opened so far is closed** before the error is reported. A witness is treated as behind when its reported size is below the head, even if its cosignature on that head is stored. A witness whose database was reset, or an in-memory one after a restart, is therefore caught up again (`test/runtime.test.ts`).
9. **API coverage gate:** lines, statements and functions ≥ 90%, branches ≥ 80%. This is just under the measured values (lines 94.8%, statements 92.2%, functions 92.8%, branches 83.3% when the gate was set), so it acts as a ratchet. Spec 06 asks apps for ≥ 70%. `src/main.ts` (listen and signal handling) and `src/db/index.ts` (Postgres-only, ADR-0010) are excluded.

## Consequences

- Restarting the API resets the rate-limit windows. That is acceptable for a demo; a multi-instance deployment would need a shared store.
- With `pglite:` the co-hosted process holds four embedded databases, about 250 MB each (measured, see `docs/runbook.md` §6). It is fine on a laptop but too much for a 512 MB free instance, so the hosted demo uses Postgres (Neon).
- The `Dockerfile` and `docker-compose.yml` follow these decisions but have not been run: Docker was not available on the development machine.
