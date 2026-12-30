# Saakshi (साक्षी)

**A witnessed, tamper-evident ledger for Nepal's savings & credit cooperatives.**

[![CI](https://github.com/RazanTandan/saakshi/actions/workflows/ci.yml/badge.svg)](https://github.com/RazanTandan/saakshi/actions/workflows/ci.yml)

> 🚧 **Status:** Milestones 1–8 done: Merkle log and checkpoints, deterministic rules engine, witness service, the sequencer API, the staff web app (English and Nepali, every entry signed in the browser), the member portal (verifies a member's balance in the browser from two witnesses, even with the coop's API stopped), and loans with related-party and exposure flags, the regulator's oversight app (served by the regulator's own witness, with vetoes) staff key rotation by two governors, an evaluation harness ([results](eval/results.md)), and a $0 public demo set-up (persona sign-in, nightly reset; [ADR-0017](docs/adr/0017-public-demo-deployment.md)). Portfolio project with synthetic data only.

**[Try the live demo](https://saakshi-q3im.onrender.com)** · **[Read the case study](docs/case-study.md)**

## The problem

Nepal's cooperative crisis left about **60,000 depositors** unable to get their savings back. Police recorded **Rs 11.68 bn in cooperative fraud across 101 cases in FY 2023/24 alone**. A recurring pattern: a few insiders controlled both the money **and the records**, so fraud surfaced only years later, at collapse. Sources: [Nepal News explainer](https://english.nepalnews.com/s/explainers/nepals-cooperative-scam-billions-embezzled-lives-ruined-reforms-stalled/), [The Kathmandu Post, 27 Apr 2026](https://kathmandupost.com/money/2026/04/27/nepal-sets-up-recovery-mechanism-for-troubled-cooperatives); Nepal Police figures as compiled in [Lohani (2025), JAAR 12(1)](https://doi.org/10.3126/jaar.v12i1.85153).

## The idea

Saakshi ("witness") records every transaction in an append-only **Merkle-tree log** (RFC 9162, the design behind Certificate Transparency). Three independent **witnesses** (regulator, auditor, federation) re-check every entry against the rules and countersign it. An entry only counts once **2 of 3** witnesses have signed.

- No single staff member, admin or server can **rewrite history** or **release a large withdrawal alone**.
- Large withdrawals and flagged loans are visible to the regulator **the moment they're proposed**, and can be vetoed during a 24 h window.
- Members verify their own balance with a QR card. **Their browser checks the cryptographic proofs**, so they don't need to trust staff and don't need a crypto wallet.
- **No blockchain, no tokens.** The amounts are accounting records of real cash. ([why not blockchain?](docs/adr/0001-verifiable-log-instead-of-blockchain.md))

## Evidence

`pnpm eval` runs 13 scripted attacks, 5 times each, against Saakshi and against a model of conventional cooperative software, then measures performance on a 154,000-entry history. All results, including the misses, are in [eval/results.md](eval/results.md); the method is in [ADR-0016](docs/adr/0016-evaluation-harness.md).

- **Prevented and detected in every run:** editing or deleting past entries with database admin rights (E1, E2), backdating (E3), replay (E4), a large withdrawal by one signer (E5), changing a balance (E6), approval with one signer missing (E8), a fake approver (E9), a split view (E10), and one compromised witness (E11). The baseline stopped none of them.
- **Not prevented:** splitting a theft into many withdrawals within a stolen key's tier (E7), unrecorded cash (E12) and collusion by every required signer (E13). Each is visible to a member who checks, and E13 is visible to the regulator during its 24 h veto window, but nothing raises an alert.
- **Performance at 154,000 entries:** account views, portal verification on a throttled browser and the portal bundle meet their targets. Boot time (195 s against 3 s), commit latency (p95 8.2 s against 5 s) and memory (2.75 GB against 512 MB) do not. At a demo-sized log (about 3,000 entries) latency and memory were within target, but boot already took 16 s; see ADR-0016 for the causes. A later change cut the sequencer's restart to 4–7 s, measured separately and still over target ([ADR-0019](docs/adr/0019-restart-trusts-witnessed-history.md)).

## Try it

The public demo runs on free tiers (Render, Neon) and resets every night at 02:00 Nepal time. Pick a person on the sign-in page: a teller, a manager, a board member, or the regulator, auditor and governors in their own oversight app. The sign-in page also shows two member cards' backup codes for the member portal.

- **Demo link:** <https://saakshi-q3im.onrender.com>
- To run the same demo on your machine or in GitHub Codespaces: `pnpm install && pnpm --filter @saakshi/web build && pnpm demo`, then open http://localhost:3000/.

In the demo the three witnesses share one server, so it shows the protocol, not independent organisations. The persona keys are handed out on purpose, and waiting periods are shortened to 10 minutes. On the free instance (0.1 CPU) the first page after a restart can take about a minute.

## What it does NOT solve (honest scope)

- A teller pocketing cash **without recording it** is only _detectable_ (if the member checks their receipt), not preventable.
- A stolen staff key is held to its role's tier per transaction, but there is no daily limit: many small withdrawals add up (measured, E7).
- A board that **legally** approves reckless loans or investments: Saakshi makes them visible faster, but can't stop them.
- Collusion of enough approvers, or of the cooperative with 2 of 3 witnesses; regulator capture.
- Asset stripping, asset recovery and enforcement after the fact.

## Repository layout

```
apps/       api (sequencer) · witness · web (staff app, member portal, oversight app)
packages/   tlog (Merkle log) · rules (deterministic ledger rules) · shared · config
eval/       attack suite E1–E13, conventional baseline, performance harness, deployment profile
infra/      Postgres init for docker compose, smoke tests of the demo image (CI and local)
docs/       architecture decision records (ADRs), project brief, runbook
```

`Dockerfile`, `render.yaml` and `.github/workflows/demo.yml` deploy the public demo; `.devcontainer/` sets up Codespaces.

## Development

Requirements: **Node ≥ 24**, **pnpm 12.30.1** (`npm i -g pnpm@12.30.1`, or `corepack enable` with admin rights).

```bash
pnpm install
pnpm check        # format + lint + typecheck + tests (what CI runs)
pnpm test:e2e     # builds the apps; staff journeys, member portal (coop API stopped), flagged loan vetoed and approver rotated, in a real browser
pnpm eval         # attack suite vs a conventional baseline + performance at 154k entries (about an hour) → eval/results.md
pnpm eval --quick # the same at small scale in a few minutes (eval/results-quick.md)
pnpm eval:deploy  # the public demo as Render runs it: boot, CPU, memory → eval/deploy-profile.md
pnpm demo         # the public demo locally (personas, seeded log, embedded databases)
```

Run the whole network locally (API and 3 witnesses in one process, embedded databases, no Docker):

```bash
pnpm setup:local                  # fresh keys, GENESIS and staff logins (gitignored)
pnpm --filter @saakshi/web build  # staff app (served at /); member portal and oversight app (served by the witnesses)
SECURE_COOKIES=false pnpm start   # staff: http://127.0.0.1:3000/ · API docs: /docs
                                  # member portal: http://127.0.0.1:3000/w/regulator/portal/
                                  # oversight (regulator, auditor, governors): http://127.0.0.1:3000/w/regulator/oversight/
pnpm smoke                        # signs entries, waits for 2-of-3 cosignatures, verifies proofs
```

With Docker:

```bash
infra/smoke-local.sh              # builds the image and tests it as Render runs it (0.1 CPU, 512 MB) against Postgres 17
docker compose up --build         # separated stack: sequencer and 3 witnesses in their own containers (runbook §2)
```

See the [runbook](docs/runbook.md) for modes, environment variables and incident handling.

## Documentation

- [Case study](docs/case-study.md): the problem, the design, the measured results and the limits
- [Architecture Decision Records](docs/adr/README.md)
- [Runbook](docs/runbook.md)
- API contract: [apps/api/openapi.json](apps/api/openapi.json) (OpenAPI 3.1)

## License

MIT. The bundled Mukta font is under the [SIL Open Font License](apps/web/src/assets/fonts/OFL.txt).
