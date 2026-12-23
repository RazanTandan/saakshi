# Saakshi (साक्षी)

**A witnessed, tamper-evident ledger for Nepal's savings & credit cooperatives.**

[![CI](https://github.com/RazanTandan/saakshi/actions/workflows/ci.yml/badge.svg)](https://github.com/RazanTandan/saakshi/actions/workflows/ci.yml)

> 🚧 **Status:** Milestones 1–5 done: Merkle log and checkpoints, deterministic rules engine, witness service, the sequencer API, and the staff web app (English and Nepali: onboarding, cash, approvals, every entry signed in the browser). The member verification portal and the regulator/auditor views are next. Portfolio project with synthetic data only.

## The problem

Nepal's cooperative crisis left about **60,000 depositors** unable to get their savings back. Police recorded **Rs 11.68 bn in cooperative fraud across 101 cases in FY 2023/24 alone**. A recurring pattern: a few insiders controlled both the money **and the records**, so fraud surfaced only years later, at collapse. Sources: [Nepal News explainer](https://english.nepalnews.com/s/explainers/nepals-cooperative-scam-billions-embezzled-lives-ruined-reforms-stalled/), [The Kathmandu Post, 27 Apr 2026](https://kathmandupost.com/money/2026/04/27/nepal-sets-up-recovery-mechanism-for-troubled-cooperatives); Nepal Police figures as compiled in [Lohani (2025), JAAR 12(1)](https://doi.org/10.3126/jaar.v12i1.85153).

## The idea

Saakshi ("witness") records every transaction in an append-only **Merkle-tree log** (RFC 9162, the design behind Certificate Transparency). Three independent **witnesses** (regulator, auditor, federation) re-check every entry against the rules and countersign it. An entry only counts once **2 of 3** witnesses have signed.

- No single staff member, admin or server can **rewrite history** or **release a large withdrawal alone**.
- Large withdrawals and flagged loans are visible to the regulator **the moment they're proposed**, and can be vetoed during a 24 h window.
- Members verify their own balance with a QR card. **Their browser checks the cryptographic proofs**, so they don't need to trust staff and don't need a crypto wallet.
- **No blockchain, no tokens.** The amounts are accounting records of real cash. ([why not blockchain?](docs/adr/0001-verifiable-log-instead-of-blockchain.md))

## What it does NOT solve (honest scope)

- A teller pocketing cash **without recording it** is only _detectable_ (if the member checks their receipt), not preventable.
- A board that **legally** approves reckless loans or investments: Saakshi makes them visible faster, but can't stop them.
- Collusion of enough approvers, or of the cooperative with 2 of 3 witnesses; regulator capture.
- Asset stripping, asset recovery and enforcement after the fact.

## Repository layout

```
apps/       api (sequencer) · witness · web (staff app + member portal)
packages/   tlog (Merkle log) · rules (deterministic ledger rules) · shared · config
docs/       architecture decision records (ADRs), project brief
```

## Development

Requirements: **Node ≥ 24**, **pnpm 12.30.1** (`npm i -g pnpm@12.30.1`, or `corepack enable` with admin rights).

```bash
pnpm install
pnpm check        # format + lint + typecheck + tests (what CI runs)
pnpm test:e2e     # builds the web app, runs the staff journeys in a real browser (local Edge)
```

Run the whole network locally (API and 3 witnesses in one process, embedded databases, no Docker):

```bash
pnpm setup:local                  # fresh keys, GENESIS and staff logins (gitignored)
pnpm --filter @saakshi/web build  # the staff app, served by the API at /
SECURE_COOKIES=false pnpm start   # then open http://127.0.0.1:3000/ (API docs at /docs)
pnpm smoke                        # signs entries, waits for 2-of-3 cosignatures, verifies proofs
```

See the [runbook](docs/runbook.md) for modes, environment variables and incident handling.

## Documentation

- [Architecture Decision Records](docs/adr/README.md)
- [Runbook](docs/runbook.md)
- API contract: [apps/api/openapi.json](apps/api/openapi.json) (OpenAPI 3.1)

## License

MIT
