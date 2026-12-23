# Saakshi (साक्षी)

**A witnessed, tamper-evident ledger for Nepal's savings & credit cooperatives.**

<!-- CI badge goes here once the GitHub repository exists:
[![CI](https://github.com/<user>/saakshi/actions/workflows/ci.yml/badge.svg)](https://github.com/<user>/saakshi/actions/workflows/ci.yml) -->

> 🚧 **Status:** Milestone 0 (repository and tooling). Not usable yet. Portfolio project with synthetic data only.

## The problem

Nepal's cooperative crisis left about **60,000 depositors** unable to get their savings back. Police recorded **Rs 11.68 bn in cooperative fraud across 101 cases in FY 2023/24 alone**. A recurring pattern: a few insiders controlled both the money **and the records**, so fraud surfaced only years later, at collapse. ([research + sources](research/RESEARCH_REPORT.md))

## The idea

Saakshi ("witness") records every transaction in an append-only **Merkle-tree log** (RFC 9162, the design behind Certificate Transparency). Three independent **witnesses** (regulator, auditor, federation) re-check every entry against the rules and countersign it. An entry only counts once **2 of 3** witnesses have signed.

- No single staff member, admin or server can **rewrite history** or **release a large withdrawal alone**.
- Large withdrawals and flagged loans are visible to the regulator **the moment they're proposed**, and can be vetoed during a 24 h window.
- Members verify their own balance with a QR card. **Their browser checks the cryptographic proofs**, so they don't need to trust staff and don't need a crypto wallet.
- **No blockchain, no tokens.** The amounts are accounting records of real cash. ([why not blockchain?](docs/adr/0001-verifiable-log-instead-of-blockchain.md))

## What it does NOT solve (honest scope)

- A teller pocketing cash **without recording it** is only _detectable_ (if the member checks their receipt), not preventable.
- A board that **legally** approves reckless loans or investments: Saakshi makes them visible faster, but can't stop them.
- Collusion of enough approvers, or of the cooperative with 2 of 3 witnesses; regulator capture; asset recovery.

Full list: [planning/01_SOLUTION_SELECTION.md §4](planning/01_SOLUTION_SELECTION.md).

## Repository layout

```
apps/       api (sequencer) · witness · web (staff app + member portal)
packages/   tlog (Merkle log) · rules (deterministic ledger rules) · shared · config
docs/       ADRs, project brief          research/   Phase 1 research
planning/   solution selection, threat model, architecture, spec/ (normative design)
```

## Development

Requirements: **Node ≥ 24**, **pnpm 12.30.1** (`npm i -g pnpm@12.30.1`, or `corepack enable` with admin rights).

```bash
pnpm install
pnpm check        # format + lint + typecheck + tests (what CI runs)
```

## Documentation

- [Research report](research/RESEARCH_REPORT.md): the problem, verified statistics, fraud taxonomy, law, prior art
- [Threat model](planning/02_THREAT_MODEL.md)
- [Specification](planning/spec/README.md)
- [Architecture Decision Records](docs/adr/README.md)

## License

MIT
