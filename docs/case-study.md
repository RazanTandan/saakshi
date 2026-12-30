# Case study: Saakshi, a ledger that insiders cannot quietly rewrite

**Live demo:** <https://saakshi-q3im.onrender.com> · **Code:** [github.com/RazanTandan/saakshi](https://github.com/RazanTandan/saakshi) · **Data:** synthetic only

Saakshi (साक्षी, "witness") is a record-keeping system for Nepal's savings and credit cooperatives. Three independent organisations check and countersign every transaction, so nobody inside a cooperative can change history or release a large sum alone.

I attacked it with 13 scripted scenarios, five runs each. It stopped 10 of the 13 every time and capped the loss in another. A model of conventional cooperative software, given 12 of the same attacks, stopped none. What it does not stop is described below, along with the performance targets it missed.

## The problem

About **60,000 depositors** in Nepal cannot get their savings back from failed cooperatives ([Nepal News](https://english.nepalnews.com/s/explainers/nepals-cooperative-scam-billions-embezzled-lives-ruined-reforms-stalled/)). Police recorded **Rs 11.68 billion** in cooperative fraud across 101 cases in the 2023/24 fiscal year (police data compiled in [Lohani, 2025](https://doi.org/10.3126/jaar.v12i1.85153)).

I read the case reporting before designing anything, and it changed the project in two ways:

- **Records do get altered.** In one case, police found that a cooperative's loan records had been changed afterwards to show a different borrower ([Onlinekhabar, 2025](https://english.onlinekhabar.com/baraha-cooperative-scandal-rs-11-billion-misappropriated-cooperatives-passbooks-used-for-jewellery-business.html)).
- **Most of the money did not leave through altered records.** It left through loans and investments that insiders approved. Software cannot stop a board from approving a bad loan. It can stop the board from hiding it for years.

So the goal is narrow: make tampering fail, and make insider lending visible to outsiders the moment it is proposed.

## The idea

The cooperative still runs its own server, but it no longer has the only copy or the final word.

```mermaid
flowchart LR
  subgraph Coop["Cooperative (not trusted)"]
    Staff["Staff browser<br/>signs each entry"] --> Seq["Sequencer<br/>orders entries in a Merkle log"]
    Seq --> CoopDB[("Log and<br/>member data")]
  end
  Seq -- "new entries +<br/>signed checkpoint" --> R["Regulator's witness"]
  Seq --> A["Auditor's witness"]
  Seq --> F["Federation's witness"]
  R --> RDB[("Own full copy")]
  A --> ADB[("Own full copy")]
  F --> FDB[("Own full copy")]
  R <-. "compare<br/>checkpoints" .-> A
  A <-.-> F
  Member["Member's browser<br/>checks the proofs"] --> R
  Member --> A
```

1. Staff sign each entry in the browser with their own key. The server never holds those keys.
2. The cooperative's server adds the entry to an append-only Merkle tree, the structure behind [Certificate Transparency](https://www.rfc-editor.org/rfc/rfc9162).
3. Each witness re-checks every new entry against the same rules: valid signatures, enough approvers, no overdraft, no reuse. It also checks that the old history has not changed, and only then signs.
4. An entry counts once **two of the three** witnesses have signed.

```mermaid
sequenceDiagram
  actor T as Teller
  participant S as Coop server
  participant W as Three witnesses
  actor M as Member
  T->>T: Sign the deposit in the browser
  T->>S: Signed entry
  S->>S: Check the rules, append to the log
  S-->>T: Pending
  S->>W: New entries + signed checkpoint
  W->>W: Same history? Rules respected?
  W-->>S: Countersignatures
  S-->>T: Witnessed (2 of 3 signed)
  M->>W: Show my account
  W-->>M: Entries + proofs
  M->>M: Verify the proofs, recompute the balance
```

Members need no account, app or wallet. They scan a card, and their browser checks the proofs against two witnesses. This works even when the cooperative's server is switched off, which an automated browser test confirms.

## Decisions that shaped it

| Decision                                                                                                                              | Why                                                                                                                       | What it cost                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **No blockchain** ([ADR-0001](adr/0001-verifiable-log-instead-of-blockchain.md))                                                      | A blockchain lets many writers agree. Here there is one writer, the cooperative; what is missing is independent checking. | I wrote security-critical code myself, and no professional has audited it. |
| **Witnesses enforce rules, not just watch** ([ADR-0005](adr/0005-shared-deterministic-rules-engine.md))                               | A bad entry is refused before it counts, rather than discovered at the next audit.                                        | All three run the same rules engine, so one bug there affects all of them. |
| **The regulator's app comes from the regulator's server** ([ADR-0006](adr/0006-signature-authenticated-writes-witness-served-uis.md)) | A dishonest cooperative could otherwise send the regulator a page that steals their signing key.                          | The browser must submit entries across origins.                            |
| **Personal data stays off the log**                                                                                                   | The log is copied to other organisations and can never be erased.                                                         | The cooperative's database still needs ordinary protection.                |

My first version of this idea was a class project using a smart contract and a crypto wallet. Expecting rural savers to manage wallet keys was unrealistic, and a permissioned blockchain would have needed four heavy servers. Dropping both made the system simpler without weakening what it needed to guarantee.

## Does it work?

Each attack was run five times, on a fresh ledger each time. The attacker has administrator access to the cooperative's database, plus whatever keys the scenario gives them.

| Attack                                                           | Conventional model | Saakshi                          |
| ---------------------------------------------------------------- | ------------------ | -------------------------------- |
| Edit or delete a past entry, or change a balance (E1, E2, E6)    | Not stopped        | **Stopped**                      |
| Backdate an entry, or reuse a signature (E3, E4)                 | Not stopped        | **Stopped**                      |
| Large withdrawal with too few or invented approvers (E5, E8, E9) | Not stopped        | **Stopped**                      |
| Show the member one history and the regulator another (E10)      | Not stopped        | **Stopped**                      |
| One witness is compromised (E11)                                 | Does not apply     | **Stopped**                      |
| Stolen teller key, many small withdrawals (E7)                   | Not stopped        | **Limited** to Rs 1,00,000 a day |
| Teller pockets cash and records nothing (E12)                    | Not stopped        | Not stopped                      |
| Every required approver colludes (E13)                           | Not stopped        | Not stopped, but **alerted**     |

The conventional system is my own model of typical software, not a real product. The attacks come from my threat model, so they show that the defences work as designed, not that no other attack exists.

### What happens when an administrator edits a deposit

```mermaid
sequenceDiagram
  actor X as Dishonest admin
  participant D as Coop database
  participant S as Coop server
  participant W as Three witnesses
  X->>D: Change a deposit from Rs 69,300 to Rs 15,600
  D-->>X: Refused, entries are append-only
  X->>D: Disable the protection, rewrite and re-sign the log
  D->>S: Restart on the edited log
  S-->>X: Refuses to start, bad signature
  X->>W: Send the edited history directly
  W-->>X: All three refuse and raise an alert
  Note over W: Each still holds Rs 69,300
```

These are the recorded steps of attack E1, run 1. The full evidence for all 13 is in the [evaluation results](../eval/results.md).

### Performance

Measured on a laptop with 154,301 entries (1,000 members over 90 days):

| Measure                                                     | Target | Result   | Met    |
| ----------------------------------------------------------- | ------ | -------- | ------ |
| Open an account page, p95                                   | 300 ms | 5 ms     | Yes    |
| Member verifies about 500 entries, on a slowed-down browser | 2 s    | 1.8 s    | Yes    |
| Entry fully witnessed at 50 entries/s, p95                  | 5 s    | 8.2 s    | **No** |
| Sustained throughput                                        | 50/s   | 48.5/s   | **No** |
| Server restart                                              | 3 s    | 195 s    | **No** |
| Memory                                                      | 512 MB | 2,752 MB | **No** |

The restart was slow because the server re-checked every signature ever made. **Since this evaluation, a restart takes 4 to 7 seconds** at the same size, in a separate measurement. The server now trusts history that a quorum of witnesses has already signed, once it has confirmed that the stored entries still match, and re-checks only what came after. That is still over the target. [ADR-0019](adr/0019-restart-trusts-witnessed-history.md) sets out what this changes for an attacker.

The public demo avoids the problem by staying small and resetting every night. On its free server, a test deposit was witnessed in 1.6 seconds.

## What it does not solve

- **Cash that is never recorded.** A member who checks their balance will see it is missing. Nothing else will.
- **All loss from a stolen teller key.** A thief can still take up to the daily limit, Rs 1,00,000, each day until the key is revoked, and nothing raises an alert.
- **Collusion.** If every required approver agrees, the payment goes through. For a large withdrawal, the witnesses alert the regulator and the auditor once the last approval is in, and either can veto it until 24 hours after it was proposed. If neither acts, the money leaves. Colluders who delay the last approval by a day also outwait the veto, so the alert comes too late.
- **A cooperative working with two of the three witnesses**, or a regulator who looks away.
- **Bad but legal decisions, and getting stolen money back.**

In the public demo, all three witnesses share one server. It shows how the protocol works, not real independence between organisations.

## What I learned

- **Check the statistics first.** [Headlines said](https://myrepublica.nagariknetwork.com/news/parliamentary-probe-committee-says-40-cooperatives-embezzled-rs-87-billion/) 40 cooperatives had embezzled Rs 87 billion. That figure was their total liabilities, not the amount stolen.
- **Measure, then publish the misses.** The evaluation contradicted my own plan twice: I had expected a stolen key to be contained, and collusion to raise an alert. The first led to a [daily limit](adr/0020-daily-limit-on-direct-withdrawals.md): the same attack that took Rs 5,00,000 now takes Rs 1,00,000. The second led to an [alert](adr/0021-alert-on-approved-large-withdrawals.md): collusion still succeeds if nobody acts, but in the same attack the regulator and the auditor are now told while they can still veto.
- **Rehearse under the real limits.** Running the container at a tenth of a CPU before deploying gave a start-up time of 28 to 37 seconds. My calculation had said 22.
- **Small assumptions break deployments.** The first live reset failed because of what was most likely a trailing slash in a web address. It failed safely: the job saves a record of the ledger before erasing anything, so nothing was lost.

## What I would do next

1. Start the veto window at the last approval, so that colluders cannot outwait it.
2. Raise an alert when someone reaches their daily limit, and send alerts by email or SMS instead of only showing them on the dashboard.
3. Get an independent security review, and a native speaker's review of the Nepali text.
4. Support field collectors who take deposits offline.

## How it was built

TypeScript throughout: Node.js, Fastify, PostgreSQL and React, with Ed25519 signatures from the `@noble` libraries. More than 700 automated tests run on every change, along with eight end-to-end browser journeys and a container test under the hosting limits. The design choices are recorded in [21 decision records](adr/README.md).

I built it with an AI coding assistant, Claude Code, which is credited in the commit history.
