# ADR-0017: The public demo deployment

## Status

Accepted

## Context

Milestone 9 puts Saakshi online for $0, as planned in ADR-0007: one free Render web service running the API, the three witnesses and the web apps (`MODE=cohosted`), four free Neon Postgres projects, an uptime pinger and a nightly reset. Its readers are people looking at a portfolio, who should be able to try every role in a few minutes without being given passwords or key files.

The free tiers were checked against the providers' own pages on 2026-12-25. They change, so check them again before relying on them:

| Service            | What the free tier gives                                                                                                                                                                | Source                                                                                                                                                                                                                 |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Render web service | 512 MB RAM and **0.1 CPU**; spins down after 15 minutes without traffic and takes about a minute to wake; 750 free instance hours per workspace per month; may be restarted at any time | [compute plans](https://render.com/docs/compute-plans), [free instances](https://render.com/blog/free-tier), [free tiers compared](https://render.com/articles/platforms-with-a-real-free-tier-for-developers-in-2026) |
| Neon Postgres      | 100 projects; 100 CU-hours per project per month; 1 GB storage per project; scales to zero after 5 minutes without activity, which cannot be turned off on the free plan                | [plans](https://neon.com/docs/introduction/plans), [free plan FAQ](https://neon.com/faqs/free-plan-limits-and-quotas)                                                                                                  |
| UptimeRobot        | 50 monitors, checked every 5 minutes                                                                                                                                                    | [free plan](https://uptimerobot.com/free-uptime-monitoring/)                                                                                                                                                           |
| GitHub Actions     | free for public repositories; private repositories use a monthly included allowance. Scheduled workflows in a public repository are disabled after 60 days without repository activity  | [billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions), [events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)                      |
| Render Blueprint   | `runtime: docker`, `plan: free`, `healthCheckPath`, `autoDeployTrigger`, secrets with `sync: false`; Render sets `RENDER_EXTERNAL_URL`                                                  | [blueprint spec](https://render.com/docs/blueprint-spec), [environment variables](https://render.com/docs/environment-variables)                                                                                       |

Two of these facts shape the design. **0.1 CPU** makes every signature check about ten times slower than on the development machine, so the demo's log has to stay small. **Neon bills while it runs**, so a server with no visitors must send no queries at all, or the databases never scale to zero.

## Decision

1. **`DEMO_MODE=true` is a mode of the co-hosted runtime, and only of it.** Without it, the three demo routes answer `404 demo-only` (tested). The demo uses the production code paths: the same sequencer, witnesses, rules, HTTP API and web apps.
2. **Personas instead of passwords.** The demo's people are the eleven GENESIS people that `pnpm setup:local` creates. Their signing keys are derived from one secret, `DEMO_SEED`, with HKDF-SHA256, so the server can hand a persona its key file and recreate the same people after a restart or reset.
   - `POST /v1/demo/login {persona}` returns the key file. Coop staff also get a session, and they sign in from a persona picker that replaces the password form. Oversight staff open their own witness's oversight app, which signs them in from `?persona=`.
   - The browser keeps a demo key **in memory only**, never in IndexedDB. A reload offers the demo key again.
   - Demo staff rows have no usable password: the stored hash is not a valid PHC string, so `verifyPassword` always refuses it.
   - **The sequencer and witness keys are not derived.** They are separate secrets, as in production, so a visitor holding every persona key still cannot forge a checkpoint or a cosignature.
3. **The network config is derived from the log's own GENESIS.** It is built from the GENESIS witness keys, the sequencer's public key and the public origin (`RENDER_EXTERNAL_URL`, or `PUBLIC_ORIGIN`). No `config/network.json` is deployed, and a reset can start a new log.
   - Demo logs are named `saakshi-demo-YYYYMMDD-HHMMSS` in Nepal time, so every reset gets a new log id.
   - They use `DEFAULT_POLICY` with the 24-hour time-locks and veto windows shortened to **10 minutes**, so a visitor can watch one end. The banner says so.
4. **A fresh demo log is seeded through the real write path.** The seed has 49 entries, all signed by persona keys, validated by the sequencer and cosigned by the witnesses:
   - 8 synthetic members, with personal data encrypted off the log as usual;
   - counter deposits and withdrawals, and a manager-tier withdrawal;
   - a Rs 3,00,000 withdrawal approved by a manager and waiting for BOARD;
   - a related-party loan, proposed by `board1` for `board2`'s sibling, flagged on the oversight dashboard.

   Two demo member cards are derived from `DEMO_SEED`, so their backup codes are the same after every reset and can be printed on the sign-in page and in the portal.

5. **The reset happens in-process.** `POST /v1/demo/reset` needs `Authorization: Bearer <DEMO_RESET_TOKEN>`, compared in constant time over SHA-256 digests. It answers 202, then `serve()` closes the runtime, empties the four databases and starts again on the same port.
   - The databases are emptied with `DROP SCHEMA drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public`, which removes every table, trigger and the migrations journal. This needs the database owner, not a superuser.
   - A fresh coop database also empties the witness databases at start-up, so a reset interrupted at any point cannot leave a witness on an older log.
   - If the restart fails, the process exits and Render restarts it.
   - This is the one place where the demo deletes history on purpose. It is token-protected, exists only in `DEMO_MODE`, starts a new log id, and the nightly job archives the old log's last checkpoint first (8).
6. **Open event streams are ended before the server closes.** Building the reset exposed a bug: `app.close()` waited forever for an open `/v1/events` stream, so a restart, or the reset, hung while any staff app was open. The streams are now ended in a `preClose` hook, and a test that fails without the fix pins it.
7. **No queries while idle.** The uptime pinger uses `/v1/health/live`, which never touches the databases.
   - A test (`apps/api/test/idle.test.ts`) runs the demo against databases served over the real Postgres wire protocol and counts every query the `pg` driver sends. In over 2 seconds of idle batch and gossip rounds (at 100× and 200× the production frequency), with 40 uptime pings, it counted **none**. `/v1/health/ready` does query, so the pinger must not use it.
   - `pg` closes idle pooled connections after 10 seconds by default, so no connection is held open either.
8. **Nightly job.** At 20:15 UTC (02:00 in Nepal), `.github/workflows/demo.yml` fetches the latest cosigned checkpoint from two witnesses and commits it to a `checkpoints` branch, then resets the demo and waits for the new log.
   - It commits to a separate branch, because a commit to `main` would trigger CI and redeploy the service every night.
   - Without the `DEMO_URL` secret the job only reports that nothing is deployed.
9. **The image is smoke-tested under Render's limits, in CI and locally.** The Dockerfile has two stages: one builds the web apps, and the runtime stage has the API's production dependencies and the built files.
   - CI builds the image and runs `infra/smoke-demo.sh` against Postgres 17, with each database owned by an ordinary role as on Neon. `infra/smoke-local.sh` runs the same test on any machine with Docker.
   - The container runs with `--cpus 0.1 --memory 512m`, Render's free plan, so its boot and reset times are measured under that CPU quota rather than projected.
   - The smoke test checks boot and seed, the three apps and the demo routes, memory under 512 MB (`docker stats`), and a reset to a new log.
   - pnpm 12 refuses to install while a dependency's build script is neither allowed nor denied. `pnpm-workspace.yaml` denies esbuild's (`allowBuilds: esbuild: false`): the development machine never ran it and every test passes without it, and the image then runs no third-party install scripts.
10. **Codespaces** runs the same demo locally on embedded databases: `.devcontainer/` installs Node 24 and pnpm, and `pnpm demo` writes `.local/demo.env` on first use.

## Consequences

**Measured** (`pnpm eval:deploy`, [`eval/deploy-profile.md`](../../eval/deploy-profile.md)). The setup is the demo server as Render runs it, with its databases in another process over the Postgres protocol standing in for Neon, on the development machine:

- first boot of a fresh demo (migrations, GENESIS, seed): 1.4 s wall, 2.2 s CPU;
- boot after a restart with 349 entries: 2.3 s wall, 3.6 s CPU;
- 300 visitor deposits at 5 per second: p95 submit-to-committed 2.0 s (the batch interval is 2 s), at most 21 ms CPU per entry;
- peak memory: **232 MB**, against Render's 512 MB.

**Projected** for 0.1 CPU, by dividing the measured CPU time by 0.1. These assume CPU-bound work and add nothing for the round trips to Neon, so the real figures can only be slower:

- a fresh boot about 22 s, a restart with a day's log about 36 s;
- at most about 5 visitor entries per second.

**Measured under Render's CPU and memory limits** (Docker Desktop, `--cpus 0.1 --memory 512m`, Postgres 17 in another container, 2026-12-26). These replace the projection for boot:

- a fresh boot to healthy, including migrations and the seed: 28 to 37 s over three runs;
- a restart with the 49-entry demo log: 28 to 29 s, about the same as a fresh boot, so at this size most of the time is Node loading the code on a tenth of a CPU, not replaying the log;
- a reset (wipe, new GENESIS, seed, restart in-process): 10 s;
- memory: 61 to 72 MiB of the 512 MiB limit. Node sizes its heap to the container's limit, which is why this is far below the 232 MB measured without one.

The projection above was optimistic for boot (22 s projected, 28 to 37 s measured). Docker's CPU quota is an emulation of Render's instance, not the instance itself, and the databases were local rather than on Neon.

That is enough for a demo, and it is why the reset is nightly. The M8 finding still stands: boot time grows with the log, because replay re-verifies every signature (ADR-0016). A demo that kept its log for months would not stay usable on this instance.

**Honest limits, also stated on every demo page and in the README:**

- The three witnesses share one process and one machine, so the demo shows the protocol, not organisational independence. The separated local setup (`docker compose`, or the separated e2e network) is the faithful version.
- The persona keys are public by design, and anyone can act as any persona. The data is synthetic and is wiped nightly.
- Render's free instance sleeps after 15 minutes without traffic. With the 5-minute pinger it stays awake, which uses about 744 of the 750 free hours in a 31-day month, so nothing else in the workspace can run all month.

**Checked on the live service** (<https://saakshi-q3im.onrender.com>, 2026-12-30, Render and Neon in Singapore, Postgres 18.7):

- the demo booted on empty Neon databases and seeded its 49 entries, and all three witnesses held them;
- a signed deposit was committed 1.6 s after it was sent (one sample), and the portal's verification code confirmed the new balance from two witnesses;
- the server process used 116 MB (resident) shortly after boot;
- a reset without the token was refused;
- the nightly job, run by hand, archived the last checkpoint to the `checkpoints` branch and reset the demo, so `DROP SCHEMA` works on Neon: the new log had its 49 entries on all three witnesses.

**Not verified yet:**

- the Codespaces configuration;
- over a few days: memory on Render, Neon scaling to zero, and a $0 bill. The runbook (§8) lists the checks.
