<div align="center">

# Saakshi · साक्षी

**A savings ledger that insiders can't quietly rewrite**

[![CI](https://github.com/RazanTandan/saakshi/actions/workflows/ci.yml/badge.svg)](https://github.com/RazanTandan/saakshi/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-0b5c49)](LICENSE)
[![Node 24+](https://img.shields.io/badge/node-24%2B-0b5c49)](.nvmrc)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-0b5c49)](tsconfig.base.json)

[**Live demo**](https://saakshi-q3im.onrender.com) · [**Case study**](docs/case-study.md) · [**Test results**](eval/results.md) · [**Design decisions**](docs/adr/README.md)

<a href="https://saakshi-q3im.onrender.com"><img src="docs/images/entry-page.png" alt="Saakshi's entry page, with an example record signed by three witnesses" width="860"></a>

</div>

> [!NOTE]
> Saakshi is a **concept project**, built to showcase an idea. No cooperative uses it, and every name and amount in it is made up.

## The problem

Savings cooperatives in Nepal keep their own books, so a dishonest insider can change them, and members find out only when the cooperative fails. About **60,000 depositors** cannot get their savings back ([Nepal News](https://english.nepalnews.com/s/explainers/nepals-cooperative-scam-billions-embezzled-lives-ruined-reforms-stalled/)). Police recorded **Rs 11.68 billion** in cooperative fraud in 2023/24 alone ([Lohani, 2025](https://doi.org/10.3126/jaar.v12i1.85153)).

## The solution

Saakshi means _witness_. Three outside organisations check and sign every transaction, and each keeps its own full copy. An entry counts only once **two of the three** have signed.

```mermaid
flowchart LR
  Staff["Staff browser<br/>signs each entry"] --> Coop["Cooperative's server<br/>append-only log"]
  Coop --> R["Regulator's witness"]
  Coop --> A["Auditor's witness"]
  Coop --> F["Federation's witness"]
  R & A --> Member["Member's browser<br/>verifies the balance"]
```

| The problem                                 | With Saakshi                                                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Old records can be changed after the fact   | A changed record stops matching the witnesses' copies and is refused                                                           |
| One person can move a large sum alone       | Small payouts are capped per person per day; larger ones need approvals, and the largest also a 24-hour wait and can be vetoed |
| Loans to insiders stay hidden for years     | Declared related-party loans and unusually large ones are flagged to the regulator the moment they are proposed                |
| Members have to take the cooperative's word | A member scans a card, and their own browser checks the proofs, even if the cooperative's server is off                        |

It uses a Merkle-tree log, the design behind [Certificate Transparency](https://www.rfc-editor.org/rfc/rfc9162), and **no blockchain**: there is only one writer, so what is missing is independent checking, not consensus ([why](docs/adr/0001-verifiable-log-instead-of-blockchain.md)).

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/images/daily-limit.png" alt="Withdrawal form saying the teller's daily limit is nearly used up and a manager must approve"></td>
    <td width="50%"><img src="docs/images/oversight.png" alt="Regulator's dashboard with an alert about a fully approved large withdrawal that can still be vetoed"></td>
  </tr>
  <tr>
    <td><b>Staff:</b> a teller near their daily limit needs a manager</td>
    <td><b>Regulator:</b> an alert says a large withdrawal is fully approved and can still be vetoed</td>
  </tr>
  <tr>
    <td><img src="docs/images/member-portal.png" alt="Member portal showing a balance verified by the regulator and the auditor"></td>
    <td valign="top"><b>Member:</b> the balance is recomputed in the member's own browser and checked against two witnesses. No account, app or wallet is needed.<br><br>Everything is available in English and Nepali.</td>
  </tr>
</table>

## Does it work?

I ran 13 scripted attacks, five times each, against Saakshi and against my own model of conventional cooperative software.

| Attack                                                            | Conventional model | Saakshi                          |
| ----------------------------------------------------------------- | ------------------ | -------------------------------- |
| Edit, delete or backdate entries, or change a balance (E1–E3, E6) | Not stopped        | **Stopped**                      |
| Reuse a signature (E4)                                            | Not stopped        | **Stopped**                      |
| Large withdrawal with too few or invented approvers (E5, E8, E9)  | Not stopped        | **Stopped**                      |
| Show the member one history and the regulator another (E10)       | Not stopped        | **Stopped**                      |
| One witness is compromised (E11)                                  | Does not apply     | **Stopped**                      |
| Stolen teller key, many small withdrawals (E7)                    | Not stopped        | **Limited** to Rs 1,00,000 a day |
| Cash taken and never recorded (E12)                               | Not stopped        | Not stopped                      |
| Every required approver colludes (E13)                            | Not stopped        | Not stopped, but **alerted**     |

At 154,000 entries, account pages and member verification meet their speed targets. Commit latency, throughput, restart time and memory **do not**. The full numbers, including every miss, are in the [evaluation results](eval/results.md).

## What it does not solve

- **Unrecorded cash.** Only the member can notice it, by checking their balance.
- **Collusion** between every required approver, or between the cooperative and two of the three witnesses. A large withdrawal raises an alert when its last approval lands, but a person still has to veto it in time.
- **Bad but legal decisions** by a board, and recovering money that is already gone.

It has not had an independent security audit. In the public demo all three witnesses share one server, so it shows how the protocol works, not real independence between organisations.

## Try it

**Online:** open the [live demo](https://saakshi-q3im.onrender.com) and pick a person. It runs on a free server, so the first page can take about a minute. It resets every night at 02:00 Nepal time, and waiting periods are shortened to 10 minutes.

**On your computer** (Node 24+ and pnpm 12.30.1; no Docker or database needed):

```bash
pnpm install
pnpm --filter @saakshi/web build
pnpm demo        # http://localhost:3000
```

## Built with

| Part         | Technology                                                                    |
| ------------ | ----------------------------------------------------------------------------- |
| Web apps     | React, Vite, i18next                                                          |
| Server       | Node.js, Fastify, PostgreSQL, Drizzle                                         |
| Cryptography | Ed25519 signatures and SHA-256 Merkle proofs, using the `@noble` libraries    |
| Testing      | Vitest, fast-check (random attack sequences), Playwright, axe (accessibility) |
| Delivery     | Docker, GitHub Actions, Render, Neon                                          |

```
apps/       api (the cooperative's server) · witness · web (staff, member and oversight apps)
packages/   tlog (Merkle log) · rules (shared ledger rules) · shared · config
eval/       the 13 attacks, the conventional model and the performance tests
docs/       case study, design decisions, runbook
```

<details>
<summary><b>Development commands</b></summary>

```bash
pnpm check        # format, lint, types and tests
pnpm test:e2e     # staff, member and regulator journeys in a real browser
pnpm eval         # all attacks and performance tests (about an hour)
pnpm eval --quick # the same at small scale, in a few minutes
pnpm eval:deploy  # the demo under the free server's CPU and memory limits
```

Run the full network with fresh keys instead of the demo:

```bash
pnpm setup:local                  # keys, first ledger entry and staff logins (git-ignored)
pnpm --filter @saakshi/web build
SECURE_COOKIES=false pnpm start   # staff      http://127.0.0.1:3000/
                                  # members    http://127.0.0.1:3000/w/regulator/portal/
                                  # oversight  http://127.0.0.1:3000/w/regulator/oversight/
                                  # API docs   http://127.0.0.1:3000/docs
pnpm smoke                        # signs entries and verifies the proofs
```

With Docker:

```bash
docker compose up --build         # the server and three witnesses in separate containers
infra/smoke-local.sh              # tests the demo image under the free server's limits
```

The [runbook](docs/runbook.md) covers modes, settings and incidents.

</details>

## Documentation

- [Case study](docs/case-study.md): the problem, the design, the results and what I learned
- [Design decisions](docs/adr/README.md): 21 short records of what was chosen and why
- [Evaluation results](eval/results.md) and [how they are measured](docs/adr/0016-evaluation-harness.md)
- [Runbook](docs/runbook.md) and [API contract](apps/api/openapi.json) (OpenAPI 3.1)

Built with an AI coding assistant, Claude Code, which is credited in the commit history.

## License

[MIT](LICENSE). The bundled Mukta font is under the [SIL Open Font License](apps/web/src/assets/fonts/OFL.txt).
