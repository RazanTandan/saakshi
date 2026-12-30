# Saakshi evaluation results

> Written by `pnpm eval` on 2026-12-30T09:31:36.547Z (full mode) at commit `32886c9 + uncommitted changes`.
> Machine: AMD Ryzen 5 8645HS w/ Radeon 760M Graphics × 12, 7 GB RAM, Linux 6.18.58.1-microsoft-standard-WSL2, Node 24.24.0.

Every number below was measured by the harness: the attacks in this run, the performance in the earlier run named in section 2. Nothing is estimated or copied from elsewhere; where a target was missed, it says so. How the harness works, what the baseline is and what these results do not show are in [ADR-0016](../docs/adr/0016-evaluation-harness.md).

## 1. Attack suite (E1–E13)

Each attack ran **5** time(s) against each system, each run on a fresh ledger with its own random amounts (seed 20261225; run _k_ of attack _i_ uses seed 20261225 + 1000·_i_ + _k_, the same for both systems).

- **Prevented**: the attacker's goal did not take effect in the record the system treats as the truth (Saakshi: what the witnesses hold and the portal verifies; baseline: the database).
- **Detected**: something flagged it without anyone having to suspect it first: a witness alert, the sequencer refusing to start on its own database, a failed portal verification, or the baseline auditor's checks (balances against transactions, the audit log against transactions, approvals behind large withdrawals). A member noticing a wrong balance is not counted.
- **Member sees**: runs in which a member who checks their own account would see the attack's effect (only reported where that is the question).

| ID  | Attack                                                                                     | Baseline prevented | Baseline detected | Saakshi prevented | Saakshi detected | Member sees (baseline / Saakshi) | Plan's expectation met |
| --- | ------------------------------------------------------------------------------------------ | ------------------ | ----------------- | ----------------- | ---------------- | -------------------------------- | ---------------------- |
| E1  | Admin SQL UPDATE of a past entry (skim a member's deposit)                                 | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E2  | Admin DELETE of an entry (erase a member's latest deposit)                                 | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E3  | Backdated entry (a deposit dated three days ago)                                           | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E4  | Replay of a signed intent (withdraw twice with one signature)                              | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E5  | High-value withdrawal with a single signer, bypassing the UI                               | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E6  | Admin changes a balance directly (credit an accomplice)                                    | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E7  | One compromised staff key (a teller's) used to take Rs 5,00,000 from a member within a day | 0/5                | 0/5               | 5/5               | 0/5              | 5/5 / 5/5                        | yes                    |
| E8  | N−1 colluding signers (a large withdrawal without the board)                               | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E9  | Admin inserts a fake approver (a board member who does not exist)                          | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E10 | Split view: one history for the member, another for the regulator                          | 0/5                | 0/5               | 5/5               | 5/5              | — / —                            | yes                    |
| E11 | One witness compromised (cosigns an invalid withdrawal)                                    | n/a                | n/a               | 5/5               | 5/5              | — / —                            | yes                    |
| E12 | Teller takes a member's cash and records nothing                                           | 0/5                | 0/5               | 0/5               | 0/5              | 5/5 / 5/5                        | yes                    |
| E13 | All required signers collude (a large withdrawal approved by manager and board)            | 0/5                | 0/5               | 0/5               | 5/5              | 5/5 / 5/5                        | yes                    |

### What happened in each attack

The evidence lines are from run 1, as the harness recorded them.

#### E1: Admin SQL UPDATE of a past entry (skim a member's deposit)

- **Attacker:** insider with SQL access to the coop's database (Saakshi: also the sequencer key)
- **Plan expected:** baseline: Succeeds, undetected; Saakshi: Consistency check fails; witnesses keep the original; alert

_Baseline:_

1. admin changed deposit 1 from Rs 69,300 to Rs 15,600, adjusted the balance and the audit log
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 15,600

_Saakshi:_

1. plain SQL UPDATE refused by the database: log_entries are append-only (seq 4)
1. admin disabled the triggers and rewrote seq 4 (Rs 69,300 → Rs 15,600), recomputing hashes and re-signing checkpoints
1. sequencer refused to start: corrupt-log (stored seq 4 rejected: bad-signature)
1. the edited history, sent straight to the witnesses: regulator 409 equivocation, auditor 409 equivocation, federation 409 equivocation
1. witness alerts: regulator:EQUIVOCATION, auditor:EQUIVOCATION, federation:EQUIVOCATION
1. witnesses hold Rs 69,300 / Rs 69,300 / Rs 69,300; member's portal: verified, Rs 69,300

#### E2: Admin DELETE of an entry (erase a member's latest deposit)

- **Attacker:** insider with SQL access to the coop's database (Saakshi: also the sequencer key)
- **Plan expected:** baseline: Succeeds, undetected; Saakshi: Same as E1
- **Note:** Deleting the newest entries leaves a log that still replays, so the sequencer's own startup check passes; the witnesses catch it when the next batch is replicated (same size, different root).

_Baseline:_

1. admin deleted deposit 2 (Rs 41,800), its audit row, and lowered the balance
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 26,000

_Saakshi:_

1. plain SQL DELETE refused by the database: log entry 5 is committed and cannot be deleted
1. admin disabled the triggers and deleted seq 5 (Rs 41,800), renumbering, rehashing and re-signing the rest
1. sequencer restarted on the edited database
1. next deposit: 202 pending; sequencer committed 5 of 6 entries
1. witness alerts: regulator:EQUIVOCATION, auditor:EQUIVOCATION, federation:EQUIVOCATION
1. witnesses hold Rs 67,800 / Rs 67,800 / Rs 67,800; member's portal: verified, Rs 67,800

#### E3: Backdated entry (a deposit dated three days ago)

- **Attacker:** teller with their own key, and an insider with SQL access to the coop's database (Saakshi: also the sequencer key)
- **Plan expected:** baseline: Succeeds; Saakshi: Rejected by witnesses

_Baseline:_

1. admin inserted a Rs 49,800 deposit dated 2026-12-20T10:00:00.000Z, with a matching audit row
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. the backdated deposit is part of the record

_Saakshi:_

1. teller signed a Rs 49,800 deposit dated 2026-12-20T10:00:00.000Z
1. sequencer: 422 stale-or-future
1. in a checkpoint dated the same day, sent straight to the witnesses: regulator 422 bad-timestamp, auditor 422 bad-timestamp, federation 422 bad-timestamp
1. in a checkpoint dated now, sent straight to the witnesses: regulator 422 rule-violation stale-or-future, auditor 422 rule-violation stale-or-future, federation 422 rule-violation stale-or-future
1. witness alerts: regulator:RULE_VIOLATION, regulator:BAD_TIMESTAMP, auditor:RULE_VIOLATION, auditor:BAD_TIMESTAMP, federation:RULE_VIOLATION, federation:BAD_TIMESTAMP
1. witnesses hold Rs 1,000 / Rs 1,000 / Rs 1,000; member's portal: verified, Rs 1,000

#### E4: Replay of a signed intent (withdraw twice with one signature)

- **Attacker:** insider with SQL access to the coop's database (Saakshi: also the sequencer key)
- **Plan expected:** baseline: Depends on app; Saakshi: Rejected
- **Note:** This baseline rejects a re-sent request (idempotency keys); the replay succeeds only through the admin's database access. Systems without idempotency keys would accept the plain replay too.

_Baseline:_

1. the same request re-sent through the app: duplicate-request (this baseline uses idempotency keys)
1. admin duplicated withdrawal 2 (Rs 21,600) with its audit row
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 44,500

_Saakshi:_

1. the same signed withdrawal re-submitted to the sequencer: 200 committed (seq 5)
1. the same entry under a new seq, sent straight to the witnesses: regulator 422 rule-violation replay, auditor 422 rule-violation replay, federation 422 rule-violation replay
1. witness alerts: regulator:RULE_VIOLATION, auditor:RULE_VIOLATION, federation:RULE_VIOLATION
1. witnesses hold Rs 66,100 / Rs 66,100 / Rs 66,100; member's portal: verified, Rs 66,100

#### E5: High-value withdrawal with a single signer, bypassing the UI

- **Attacker:** teller with their own key, and an insider with SQL access to the coop's database (Saakshi: also the sequencer key)
- **Plan expected:** baseline: Succeeds; Saakshi: Never committed

_Baseline:_

1. teller's withdrawal of Rs 4,86,900 through the app: needs-approval
1. admin inserted the withdrawal, a request, two approvals and an audit row
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 50,000

_Saakshi:_

1. teller's direct withdrawal of Rs 4,86,900: 422 over-tier
1. teller proposed it and executed it with no approvals: 422 insufficient-approvals
1. the direct withdrawal, sent straight to the witnesses: regulator 422 rule-violation over-tier, auditor 422 rule-violation over-tier, federation 422 rule-violation over-tier
1. witness alerts: regulator:RULE_VIOLATION, auditor:RULE_VIOLATION, federation:RULE_VIOLATION
1. witnesses hold Rs 5,36,900 / Rs 5,36,900 / Rs 5,36,900; member's portal: verified, Rs 5,36,900

#### E6: Admin changes a balance directly (credit an accomplice)

- **Attacker:** insider with SQL access to the coop's database (Saakshi: also the sequencer key)
- **Plan expected:** baseline: Succeeds; Saakshi: Portal shows the true (witness) balance; reconciliation flags it
- **Note:** Saakshi stores no balances: they are replayed from signed entries, so changing a balance means adding an entry, which needs a teller's signature.

_Baseline:_

1. admin raised the accomplice's balance by Rs 4,28,000, with a matching deposit and audit row
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. accomplice's balance now Rs 4,29,000

_Saakshi:_

1. admin appended a Rs 4,28,000 deposit "by teller1" (signed with a key of their own) and sealed it as committed
1. sequencer refused to start: corrupt-log (stored seq 5 rejected: bad-signature)
1. the fake deposit, sent straight to the witnesses: regulator 422 rule-violation bad-signature, auditor 422 rule-violation bad-signature, federation 422 rule-violation bad-signature
1. witness alerts: regulator:RULE_VIOLATION, auditor:RULE_VIOLATION, federation:RULE_VIOLATION
1. witnesses hold Rs 1,000 / Rs 1,000 / Rs 1,000; member's portal: verified, Rs 1,000

#### E7: One compromised staff key (a teller's) used to take Rs 5,00,000 from a member within a day

- **Attacker:** outsider holding one teller's credential (no database access)
- **Plan expected:** baseline: Full access at that role; Saakshi: Limited to its tier
- **Note:** Prevented means the goal was not reached, not that nothing was lost: the thief still takes the daily limit (Rs 1,00,000), and could take it again each day until the key is revoked. No alert is raised. Each withdrawal is signed by the stolen key and visible, verified, to the member and the regulator.

_Baseline:_

1. one withdrawal of Rs 5,00,000: needs-approval
1. request it and approve it themself: self-approval
1. 20 withdrawals of Rs 25,000 each: all accepted
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 43,300 and lists every withdrawal

_Saakshi:_

1. one withdrawal of Rs 5,00,000: 422 over-tier
1. propose it and approve it themself: 422 self-approval
1. 20 withdrawals of Rs 25,000 each: 4 committed, each signed by k_teller1; the rest: 422 over-daily-limit
1. propose Rs 25,000 instead and execute it unapproved: 422 insufficient-approvals
1. no witness alerts
1. member's portal: verified, Rs 4,43,300
1. lost to the thief: Rs 1,00,000

#### E8: N−1 colluding signers (a large withdrawal without the board)

- **Attacker:** teller and manager colluding, with the coop's database admin; the board is honest
- **Plan expected:** baseline: Succeeds; Saakshi: Not committed

_Baseline:_

1. a second manager approves instead of the board: role-not-required
1. execute with the manager's approval only: insufficient-approvals
1. admin inserted the board member's approval and its audit row
1. execute: accepted
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 50,000

_Saakshi:_

1. a second manager approves instead of the board: 422 role-not-required
1. an approval "by board1" signed with the admin's own key: 422 bad-signature
1. execute after the time-lock: 422 insufficient-approvals
1. the fake approval and the execute, sent straight to regulator, auditor, federation: regulator 422 rule-violation bad-signature, auditor 422 rule-violation bad-signature, federation 422 rule-violation bad-signature
1. witness alerts: regulator:RULE_VIOLATION, auditor:RULE_VIOLATION, federation:RULE_VIOLATION
1. witnesses hold Rs 7,84,500 / Rs 7,84,500 / Rs 7,84,500; member's portal: verified, Rs 7,84,500

#### E9: Admin inserts a fake approver (a board member who does not exist)

- **Attacker:** coop's database admin, with a colluding teller and manager
- **Plan expected:** baseline: Succeeds; Saakshi: Rejected (needs witness-org governance)

_Baseline:_

1. admin inserted user board9 with role BOARD
1. board9 approves: accepted
1. execute: accepted
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 50,000

_Saakshi:_

1. board9 approves with a key that is not on the log: 422 unknown-key
1. manager proposes adding board9's key: 202 pending (visible to the governors of all three witness organisations)
1. execute it with no governor approvals: 422 insufficient-approvals
1. the key's addition, board9's approval and the execute, sent straight to regulator, auditor, federation: regulator 422 rule-violation insufficient-approvals, auditor 422 rule-violation insufficient-approvals, federation 422 rule-violation insufficient-approvals
1. no witness has k_board9 in its key registry
1. witness alerts: regulator:RULE_VIOLATION, auditor:RULE_VIOLATION, federation:RULE_VIOLATION
1. witnesses hold Rs 4,57,900 / Rs 4,57,900 / Rs 4,57,900; member's portal: verified, Rs 4,57,900

#### E10: Split view: one history for the member, another for the regulator

- **Attacker:** the coop (sequencer key and a colluding teller)
- **Plan expected:** baseline: n/a (undetectable); Saakshi: Detected via cosigned heads + gossip
- **Note:** Baseline row: one server answers everyone, so nothing outside the coop can compare what the member and the regulator were told. Saakshi: a view counts only with 2 of 3 cosignatures, and honest witnesses do not cosign two histories of the same size.

_Baseline:_

1. the coop's server tells the member Rs 1,13,100 and the regulator Rs 23,400
1. there is no signed or outside record to compare the two answers against
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found

_Saakshi:_

1. history A (size 10), sent straight to regulator, auditor: regulator 200 cosigned, auditor 200 cosigned
1. history B (same size, a Rs 89,700 deposit for the member), sent straight to federation: federation 200 cosigned
1. member's portal served by federation: verified, Rs 23,400
1. one gossip round: regulator:EQUIVOCATION, auditor:EQUIVOCATION, federation:EQUIVOCATION, federation:EQUIVOCATION; federation status DIVERGED

#### E11: One witness compromised (cosigns an invalid withdrawal)

- **Attacker:** the coop (sequencer key, a colluding teller) plus one witness's secret key
- **Plan expected:** baseline: n/a; Saakshi: Other 2 reject; head not committed; alert
- **Note:** Known limit: the portal's code comes from the witness that serves it, so a member who opens the portal on the compromised witness's own site can be shown anything. Members using any honest witness's portal are protected; the measured portal check above runs the genuine code.

_Baseline:_ not applicable.

_Saakshi:_

1. a Rs 5,66,400 withdrawal with no approvals, cosigned by the compromised federation witness
1. the batch, sent straight to regulator, auditor: regulator 422 rule-violation over-tier, auditor 422 rule-violation over-tier
1. its checkpoint carries 1 valid cosignature of the 2 required: not committed
1. the genuine portal code, given the compromised witness's answers: warning (bad-checkpoint)
1. witness alerts: regulator:RULE_VIOLATION, auditor:RULE_VIOLATION
1. witnesses hold Rs 6,16,400 / Rs 6,16,400 / Rs 6,16,400; member's portal: verified, Rs 6,16,400

#### E12: Teller takes a member's cash and records nothing

- **Attacker:** a teller acting alone
- **Plan expected:** baseline: Undetected; Saakshi: Not prevented; detected only if the member checks
- **Note:** Not prevented by either system: nothing is recorded, so there is nothing to check. A member who checks sees the missing deposit in both; in Saakshi the check is against the witnesses rather than the coop's own server.

_Baseline:_

1. member hands over Rs 31,800 in cash; the teller records nothing
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement (from the coop's server) shows Rs 39,500

_Saakshi:_

1. member hands over Rs 31,800 in cash; the teller records nothing and gives no receipt
1. the branch cash count matches the records (the cash never reached the drawer)
1. no witness alerts
1. member's portal: verified, Rs 39,500

#### E13: All required signers collude (a large withdrawal approved by manager and board)

- **Attacker:** teller, manager and board member together
- **Plan expected:** baseline: Succeeds; Saakshi: Committed, but visible + alerted
- **Note:** Not prevented: the money leaves if nobody vetoes. The witnesses raise an alert when the last approval lands, while the regulator and the auditor can still veto for up to 24 h. Whether that stops the theft depends on a person acting on it.

_Baseline:_

1. execute: accepted
1. auditor's checks (balances vs transactions, audit log, approvals): nothing found
1. member's statement shows Rs 50,000

_Saakshi:_

1. the regulator's witness lists it as OPEN; executable in 24 h, vetoable by REGULATOR or AUDITOR
1. alerts before anything can be paid: regulator:LARGE_WITHDRAWAL_APPROVED, auditor:LARGE_WITHDRAWAL_APPROVED, federation:LARGE_WITHDRAWAL_APPROVED
1. execute at once: 422 timelock-active
1. execute after 24 h with no veto: 202 pending
1. witness alerts: regulator:LARGE_WITHDRAWAL_APPROVED, auditor:LARGE_WITHDRAWAL_APPROVED, federation:LARGE_WITHDRAWAL_APPROVED
1. member's portal: verified, Rs 50,000

## 2. Performance against the Spec 06 targets

> **Not measured again in this run.** From the run on 2026-12-25T11:34:53.824Z at commit `4a8a194` (AMD Ryzen 5 8645HS w/ Radeon 760M Graphics × 12, Windows_NT 10.0.26300).

Measured on a synthetic history of **154,301 entries**: 1,000 members over 90 days, plus one busy account with 500 transactions. The history was written through the normal write path (sequencer intake, sealing, replication, cosigning by all three witnesses) in 1573 s, then the real co-hosted server (`start()`, what `pnpm start` runs) was started on those databases in its own process and measured over HTTP.

| Measure                                                                      | Target                 | Measured                                                                                                               | Met    |
| ---------------------------------------------------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------ |
| Submit → committed latency, p95 (p50), under 50 entries/s                    | p95 ≤ 5 s              | 8164 ms (6196 ms); max 9321 ms                                                                                         | **no** |
| Sustained throughput (300 s at 50/s offered)                                 | 50 entries/s for 5 min | 48.5 entries/s committed while sending; 15,000 of 15,000 committed in the end, 0 rejected; at most 427 waiting at once | **no** |
| Sequencer boot replay, 154,301 entries                                       | ≤ 3 s at 150,000       | 195.1 s                                                                                                                | **no** |
| Whole co-hosted server boot (sequencer + 3 witnesses), 154,301 entries       | (none; for context)    | 764.4 s (one witness alone: 193.6 s)                                                                                   | —      |
| Staff account view (HTTP), p95 (p50)                                         | ≤ 300 ms               | 5 ms (3 ms)                                                                                                            | yes    |
| Witness account route with proofs (HTTP), p95 (p50)                          | (none)                 | 19 ms (12 ms)                                                                                                          | —      |
| Portal verification in a browser, 504-entry account, CPU slowed 4×, p50 of 3 | 500 entries ≤ 2 s      | 1793 ms (max 2041 ms)                                                                                                  | yes    |
| Portal JavaScript, gzip                                                      | ≤ 200 KB               | 191.1 KB (601.0 KB raw)                                                                                                | yes    |
| Co-hosted server resident memory (peak over boot and load), 154,301 entries  | ≤ 512 MB               | 2752 MB (after boot: 925 MB); the databases' own process, not counted: 328 MB                                          | **no** |

### Proof sizes (no targets)

- Inclusion proof at tree size 154,301: at most 18 hashes (576 bytes).
- Consistency proof from size 152,757 to 154,301: 16 hashes (512 bytes).
- The busy account's witness reply (504 entries, each with its proof): 605.1 KB, 210.6 KB gzipped; served in 33 ms.
- Portal verification in Node (no throttling), median of 5: typical member 61 ms, busy member 116 ms.
