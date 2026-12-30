# ADR-0016: The evaluation harness

## Status

Accepted

## Context

Milestone 8 produces the evidence for Saakshi's claims (04_SCOPE §4): the attack suite E1–E13, run several times against Saakshi and against a conventional baseline, and the performance targets of Spec 06 §1. The milestone is done when `pnpm eval` writes [`eval/results.md`](../../eval/results.md). This ADR records how the harness works, where it differs from the plan, and what its results do and do not show. The numbers are in `results.md`, not here, except where a number explains a decision.

## Decision

1. **The baseline is a model in `eval/`, not a mode of the API.** The plan said "the same API and UI in `LEDGER_MODE=conventional`". That would put a switch in production code that turns every guarantee off, for the sake of a comparison. The baseline instead is `eval/src/baseline.ts`: one database with balances, transactions, withdrawal requests, approvals, users and an audit log, and an application that enforces roles and **the same withdrawal tiers** (read from `DEFAULT_POLICY`).
   - It is deliberately not a straw man: deposits carry idempotency keys, nobody approves their own request, approvals must come from distinct people with the required roles, and an auditor can run three consistency checks (balances against transactions, the audit log against transactions, approvals behind every large withdrawal). A test shows each check catching a careless edit.
   - What it lacks is anything its database administrator cannot edit. Time-locks and outside vetoes are not modelled, because typical systems do not have them.
2. **The attacker is competent.** In both systems the attacker owns the coop's server: SQL as a database superuser and, in Saakshi, the sequencer's secret key, which lives on that server. They cover their tracks. In the baseline they fix up balances and audit rows. In Saakshi they switch off the append-only triggers, recompute leaf hashes and checkpoint roots, re-sign every checkpoint and mark the edited history committed, so the database agrees with itself. They do not hold staff keys unless the attack says so (E3, E5, E7–E10, E13 add named insiders), and never a witness's key except in E11. Each attack's row in `results.md` names its attacker.
3. **Real code, not mocks.** The Saakshi side (`eval/src/lab.ts`) runs the real `Sequencer`, three real `Witness`es on their own PGlite databases, their real HTTP routes (in-process), and the real portal verifier (`@saakshi/web/portal-verify`, newly exported for Node). An attacker holding the sequencer key sends forged batches through the witnesses' normal `submit` path (`eval/src/forge.ts`). Keys and GENESIS come from the witness test kit, so a lab is deterministic apart from the random amounts an attack picks.
4. **What the columns mean.**
   - **Prevented:** the attacker's goal did not take effect in the record the system treats as the truth. For Saakshi that is what the witnesses hold and what the portal verifies; for the baseline it is the database.
   - **Detected:** something flagged the attack without anyone having to suspect it first. That is a witness alert, a failed portal verification, the baseline auditor's checks, or the sequencer refusing to start on its own edited database. The last one is counted because the tampered history cannot be put into service: the attacker can only restore the original. In every attack where it happens, the witnesses also raised alerts.
   - **Member sees:** a member who checks their own account would see the effect. This is reported separately and never counted as detection.
5. **Runs are seeded and compared with the plan.** Run _k_ of attack _i_ uses seed _S_ + 1000·_i_ + _k_ for both systems, so they face the same amounts, and any run can be repeated. Each attack records the plan's expectation as fields, and the report marks where the measurement differs. `eval/test/attacks.test.ts` runs every attack once in `pnpm test`, so CI fails if a defence weakens or the baseline turns into a straw man. The two known differences (E7, E13) are pinned too, so fixing either has to update the attack.
6. **Performance is measured on the production process.**
   - A synthetic history is written through the normal write path: sequencer intake, sealing, replication, and cosigning by all three witnesses. The workload is 1,000 members over 90 days, 60% deposits and 40% withdrawals within the direct tier, plus one 500-transaction business account.
   - The real co-hosted server (`start()`, what `pnpm start` runs) is then started on those databases in its own process and measured over HTTP.
   - Its four databases run in a separate process behind the Postgres wire protocol (`@electric-sql/pglite-socket`). This stands in for the external Postgres of the $0 deployment (ADR-0007), so the server's memory is measured without four embedded PGlite instances. The runbook's step 4.8 measured about 1 GB with them embedded, almost all of it PGlite.
   - Latency is from just before `POST /v1/intents` to the first poll of the public `/v1/checkpoint` (every 25 ms) that covers the entry, at the default 2-second batch interval.
   - The portal is timed in a real browser from the click on "Check my account" to the verdict, with the CPU slowed 4× through the DevTools protocol. 4× is Lighthouse's default mobile CPU slowdown, which its documentation describes as moving a typical high-end desktop run "somewhere into the mid-tier mobile bracket" ([Lighthouse throttling docs](https://github.com/GoogleChrome/lighthouse/blob/main/docs/throttling.md)). Those docs do not mention the Moto G Power that Spec 06 names, so how closely 4× on this machine matches that phone is **Unverified**.
   - Bundle size is the JavaScript `portal.html` loads (its script and preloaded modules), gzip level 9.
7. **Two modes.** `pnpm eval` is the full run at the targets' scale (5 runs per attack, 5 minutes of load); it takes about an hour, most of it writing the history. `pnpm eval --quick` runs at small scale, writes `eval/results-quick.*` (gitignored) and does not judge scale-dependent targets. The committed `results.md` comes from a full run, and its header names the commit it measured.

## Consequences

What the first full run (`eval/results.md`, commit `4a8a194`) shows, and what follows from it:

- **The security claims hold for E1–E6 and E8–E11, in all 5 runs each.** Saakshi prevented and detected every one; the baseline prevented and detected none.
  - E2 behaves differently from E1. Deleting the newest entry leaves a log that still replays, so the sequencer starts on it. The witnesses then raise equivocation alerts when the next batch arrives.
- **Three attacks are not prevented, and the report says so.**
  - **E12** (unrecorded cash) gets past both systems. A member who checks their account sees the gap in either.
  - **E7** (one stolen teller key) differs from the plan. Each withdrawal is held to the key's tier, but no limit stops twenty Rs 25,000 withdrawals, so the attacker reaches Rs 5,00,000 in both systems. Saakshi's difference is that each withdrawal is signed and visible, verified, to the member and the regulator. A per-key daily limit is a rules change for later. **Done in [ADR-0020](0020-daily-limit-on-direct-withdrawals.md):** the attacker now gets Rs 1,00,000 in a day. The attacks were measured again with `pnpm eval --keep-perf`, which keeps the earlier performance section and labels it.
  - **E13** (all required signers collude) commits as expected. The plan expected an alert, and there is none: the proposal is visible to the regulator and auditor for the whole 24-hour veto window, but nothing flags it. _Since [ADR-0021](0021-alert-on-approved-large-withdrawals.md) the witnesses raise that alert; the payment still goes through if nobody vetoes it._
- **Four performance targets are missed at 154,301 entries.** At 2,906 entries, in a quick run of the same code (quick results are not committed), latency (p95 1.4 s) and memory (334 MB) were within target. The costs grow with the size of the log.
  - **Boot replay: 195 s for the sequencer, against ≤ 3 s.** That is 1.26 ms per entry. A microbenchmark on the same machine puts one Ed25519 verification (`@noble/curves`) at 1.16 ms, and a CPU profile of the fill attributes 58% of the time to signature verification. Replay re-verifies every stored entry's signature, and each witness does the same, so the co-hosted server took 764 s to start.
    - A fix to consider: trust the prefix covered by a quorum-cosigned checkpoint, whose root the sequencer can recompute from the stored leaf hashes, and replay it without signature checks. The tamper checks that matter would stay. E1 and E6 are caught today by signature checks at boot; the root check against cosignatures would catch them instead.
    - This changes what boot verifies, so it needs its own decision. **Done in [ADR-0019](0019-restart-trusts-witnessed-history.md):** 4 to 7 s at this size.
  - **Latency p95 8.2 s and throughput 48.5 entries/s, against 5 s and 50/s.** The backlog stayed bounded (at most 427 waiting) and nothing was rejected, so the server kept up, but slowly.
  - **Peak memory 2.75 GB, against 512 MB** (925 MB right after boot). The four databases ran in another process and are not included.
  - **Likely cause of the last two, not yet profiled at this scale:** each witness copies its entire rules state once per batch (`structuredClone`) so it can reject a batch atomically. That state holds every used intent id and an effect record for every deposit and withdrawal (about 150,000 of each here). Three witnesses do this every 2-second batch, and the sequencer keeps its own copies.
  - **Implication for the $0 deployment (M9):** its nightly reset keeps the demo log in the low thousands of entries. At that size latency and memory were within target, but boot was not: the sequencer took 3.6 s and the whole server 15.6 s at 2,906 entries. These results are why the demo must keep that reset.
- **The remaining targets are met at full scale:** staff account view (p95 5 ms), portal verification of a 504-entry account in a 4×-throttled browser (p50 1.8 s), and the portal bundle (191.1 KB gzip, against 200 KB). The bundle is close to its limit.
- **Fixed during this milestone:** the witness cloned its whole state once per _entry_ to index accounts (commit `d28d5d6`). At 2,071 entries this raised the history fill rate from 76 to 110 entries/s, and the gap grows with the log. The harness's profile found it.
- **Limits of these numbers.**
  - They come from one laptop (see the header of `results.md`), not the hosting target's smaller shared CPU.
  - PGlite behind a socket stands in for Postgres.
  - The workload is synthetic, with transactions arriving in bursts of up to 500.
  - The baseline is a model of typical software, not a particular product.
  - The attacks are scripted versions of the threat model's scenarios, not a search for unknown attacks.
