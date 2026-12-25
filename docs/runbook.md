# Runbook

How to run Saakshi locally and what to do when something goes wrong. Everything here uses synthetic data.

## 1. First run (co-hosted, no Docker)

```sh
pnpm install
pnpm setup:local            # keys, GENESIS, config/network.json, .local/ (all gitignored)
SECURE_COOKIES=false pnpm start
```

Then, in a second terminal:

```sh
curl http://127.0.0.1:3000/v1/health/ready
pnpm smoke                  # signs and submits entries, checks commit and inclusion proofs
```

- `pnpm setup:local` prints the staff usernames and their random passwords. They are also in `.local/staff.json`.
- **Start the server within 10 minutes of setup.** The GENESIS entry is signed at setup time, and every entry must be sealed within 10 minutes of its signature (Spec 02 §3). If you wait too long the server refuses to start with `stale-or-future`. Fix it with `pnpm setup:local --force` and delete `.local/db/`.
- The staff app is at `http://127.0.0.1:3000/` once it is built (`pnpm --filter @saakshi/web build`). Sign in with a username and password from `.local/staff.json`; the first time in a browser it asks for your key file, `.local/keys/<username>.json`, and stores it encrypted with your password.
- The member portal is served by the witnesses: `http://127.0.0.1:3000/w/regulator/portal/` in co-hosted mode (built by the same command). Type the backup code printed on a member card. The portal talks only to the witnesses, so it keeps working when the coop API is down; in co-hosted mode they share one process, so that is shown by the separated network in `apps/web/e2e/portal.spec.ts`.
- The oversight app for the regulator, auditor and governors is also served by the witnesses: `http://127.0.0.1:3000/w/regulator/oversight/` (or `/w/auditor/…`, `/w/federation/…`). Import the person's key file (`.local/keys/regulator1.json`, `auditor1.json`, `gov_reg.json`, `gov_aud.json`, `gov_fed.json`) and choose a password to keep it encrypted in that browser. It shows flagged proposals, cash-count differences and alerts, and lets the person approve or veto. Approve and veto entries go to the sequencer at the network config's `sequencerUrl`; vetoes also go to every witness.
- To try a key rotation: as `manager1`, open Staff keys and propose revoking `teller2`'s key. Two governors from different organisations approve it in the oversight app, and the manager executes it. `teller2` then signs in, creates a new key, and the manager proposes adding it. Adding waits 24 hours under the default policy before it can be executed.
- For work on the app itself, run `pnpm --filter @saakshi/web dev` next to `pnpm start`: Vite serves the app on port 5173 and passes `/v1` and `/w` to the API (`SAAKSHI_API` changes the target).
- The API docs are at `http://127.0.0.1:3000/docs`. The contract is `apps/api/openapi.json`.
- In co-hosted mode the witnesses are mounted at `/w/regulator`, `/w/auditor` and `/w/federation`.

## 2. Modes

One entry point (`apps/api/src/main.ts`) runs every role:

| `MODE`               | What runs                                      | Used for                      |
| -------------------- | ---------------------------------------------- | ----------------------------- |
| `cohosted` (default) | API, sequencer and 3 witnesses in one process  | The $0 public demo (ADR-0007) |
| `sequencer`          | API and sequencer; witnesses reached over HTTP | Separated stack               |
| `witness`            | One witness (`WITNESS_ID`)                     | Separated stack               |

Separated stack with Docker: `pnpm setup:local --mode compose --force`, copy `.env.example` to `.env` and set the passwords, then `docker compose up --build`. **This is unverified:** Docker was not installed on the development machine, so the `Dockerfile`, `docker-compose.yml` and `infra/postgres-init.sh` have never been run. The same code paths are tested in-process against PGlite.

## 3. Environment variables

| Variable                                          | Default                                     | Meaning                                                                                                                           |
| ------------------------------------------------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `MODE`                                            | `cohosted`                                  | See above                                                                                                                         |
| `PORT` / `HOST`                                   | `3000` (witness `4100`) / `127.0.0.1`       | Listen address. Containers set `HOST=0.0.0.0`                                                                                     |
| `NETWORK_CONFIG`                                  | `config/network.json`                       | Public network config: log id, keys, witness URLs, quorum, optional sequencer URL for browsers                                    |
| `SECRETS_FILE`                                    | `.local/secrets.json`                       | Signing and PII keys. Each key can be overridden by the variables below                                                           |
| `SEQUENCER_SECRET_KEY`, `WITNESS_SECRET_KEY_<ID>` | from `SECRETS_FILE`                         | Ed25519 secret keys (base64url)                                                                                                   |
| `PII_ENC_KEY`, `PII_HMAC_KEY`                     | from `SECRETS_FILE`                         | 32-byte keys for member PII encryption and NID lookup                                                                             |
| `DATABASE_URL_COOP`, `DATABASE_URL_W_<ID>`        | `pglite:.local/db/<name>`                   | `postgres://…`, `pglite:<dir>` or `pglite:memory`                                                                                 |
| `DATABASE_URL`                                    | as above                                    | The database of a `MODE=witness` process                                                                                          |
| `GENESIS_FILE` / `STAFF_FILE`                     | `.local/genesis.json` / `.local/staff.json` | Used only on an empty database                                                                                                    |
| `BATCH_INTERVAL_MS`                               | `2000`                                      | How often waiting entries are sealed and sent to the witnesses                                                                    |
| `GOSSIP_INTERVAL_MS`                              | `10000`                                     | How often witnesses compare checkpoints with each other                                                                           |
| `INTENT_LIMIT_PER_KEY`                            | `120`                                       | Intents per signing key per minute. Raise only for load tests                                                                     |
| `LOGIN_LIMIT_PER_IP`                              | `5`                                         | Login attempts per IP per minute. Raise only for tests on one machine                                                             |
| `WEB_ROOT`                                        | `apps/web/dist` if built                    | Folder of the built staff app served at `/`; `off` serves only the API                                                            |
| `PORTAL_ROOT`                                     | `apps/web/dist-portal` if built             | Folder of the built member portal and oversight app, served by every witness at `/portal/` and `/oversight/`; `off` disables both |
| `SECURE_COOKIES`                                  | `true`                                      | Set `false` only for plain-HTTP local runs                                                                                        |
| `LOG_LEVEL`                                       | `info`                                      | pino level, or `silent`. Cookies, auth and CSRF headers are always redacted                                                       |

## 4. Health

`GET /v1/health/ready` returns `db`, `mode` (`normal` or `read-only`), `readOnlyReason`, `size`, `committedSize`, `pending`, each witness's status and size, and `rssBytes`. `GET /v1/health/live` only says the process is up.

- `committedSize < size` for longer than a few batch intervals means fewer than 2 witnesses are cosigning. Check the witness statuses.
- A witness with `status: "UNREACHABLE"` is retried with backoff (1 s up to 30 s). Nothing needs doing once it comes back; it catches up in pieces of 500 entries.

## 5. When something goes wrong

**Read-only mode** (`mode: "read-only"`; writes get `503 read-only-mode`).

- `witness-config-mismatch` at startup: witnesses report keys other than those in `config/network.json`, so a quorum is impossible. Usually `network.json` and `.local/secrets.json` come from different `setup:local` runs. Re-run setup with `--force`, delete `.local/db/`, restart.
- `inconsistent-tree`: witnesses rejected the tree itself. This should never happen with honest code. Keep the databases for investigation, check the witness logs, and do not delete anything until the cause is known.

**Incident: an entry was dropped after acceptance.** If 2 or more witnesses reject an entry the sequencer had accepted with `202`, the sequencer drops it, re-sequences the uncommitted tail and reports `intent.rejected` with the witnesses' code (ADR-0011). Clients polling `GET /v1/intents/:id` see `rejected`. A `seq` is provisional until the intent is `committed`.

**A witness is `DIVERGED`.** It saw two different roots for the same tree size: either it cosigned history that was later dropped in an incident, or the sequencer signed two different histories (equivocation). The witness stores a critical alert with both checkpoints as evidence, keeps the status across restarts, and the sequencer stops counting it towards the quorum. Its own log still holds the old history, so it cannot accept the new one.

- After a dropped-tail incident (the sequencer logged one, section above): stop that witness, delete its database (`.local/db/w_<id>`, or drop and re-create it in Postgres) and restart it. It is sent the whole log again in pieces and re-checks every entry.
- Without such an incident: treat it as equivocation. Keep the witness database (the alert holds the evidence) and reset nothing until the cause is known.

**`stale-or-future` at startup:** see §1.

**Starting over:** stop the server, delete `.local/db/`, run `pnpm setup:local --force`, start again within 10 minutes.

## 6. Measured numbers (step 4.8)

Measured on a Windows 11 laptop, Node 24.12, co-hosted mode, all four databases in embedded PGlite (`pglite:.local/db/…`):

- `pnpm smoke` with 500 members: 2,000 entries submitted one at a time over HTTP in 32 s, the last one committed 0.7 s later with 3 of 3 cosignatures, and its inclusion proof verified.
- A restart with 35 sealed but uncommitted entries recovered and committed them.
- Memory: process RSS about 1.0 GB at boot and after the load test. **Almost all of it is the four embedded PGlite (WASM Postgres) instances.** Measured separately, Node alone is about 50 MB, and 1, 2, 3 and 4 PGlite instances take it to about 316, 542, 752 and 996 MB. Saakshi's own share was not measured directly.
- **Not measured:** the hosted configuration (co-hosted process with Neon Postgres and no embedded database), which has to fit Render's 512 MB free instance. That is checked when the demo is deployed (M9).

## 7. The evaluation harness (milestone 8)

`pnpm eval` (full, about an hour) and `pnpm eval --quick` (a few minutes) are described in [ADR-0016](adr/0016-evaluation-harness.md); results are in [eval/results.md](../eval/results.md). Its performance half runs the co-hosted server with the four databases in a separate process behind the Postgres protocol, as a stand-in for external Postgres, so the server's own memory can be measured. A quick run measured 334 MB at 2,906 entries; the first full run measured 2.75 GB at 154,301 entries. Its boot time grows with the log, about 5 ms per entry with three co-hosted witnesses (764 s at 154,301 entries). **For the demo, keep the nightly reset**, so the log stays small.

- Before the browser timing, build the portal (`pnpm --filter @saakshi/web build`); otherwise that row says "not measured".
- The harness uses Microsoft Edge locally, or Playwright's Chromium with `E2E_BROWSER=chromium`.
