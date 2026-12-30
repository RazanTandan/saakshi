# ADR-0019: A restart trusts history that was already witnessed

## Status

Accepted

## Context

A restart replays the whole log to rebuild the balances. It used to verify every entry's Ed25519 signature again, about 1.2 ms each, so the sequencer took 195 s at 154,301 entries against a 3 s target (ADR-0016). Each witness did the same.

Those signatures were all checked once, when the entries arrived. What a restart has to establish is that the stored entries are still the same ones. A Merkle root shows that, if the root itself can be trusted.

## Decision

1. **The sequencer skips the signature check for entries below the newest checkpoint that a quorum cosigned.** At boot it recomputes every leaf hash from the stored text and every checkpoint root from those hashes. It then looks for the largest checkpoint with a valid sequencer signature and valid cosignatures from at least `quorum` different configured witnesses.
2. **A witness relies only on its own cosignature.** It checks every signature before it cosigns, so its own cosignature on a matching root says that it did. It does not count other witnesses' cosignatures: a witness that trusted its peers here would no longer be an independent check.
3. **Only the signature check is skipped.** Schemas, roles, limits, balances, times and replay protection run on every entry, as before.
4. **Anything that does not verify falls back to the full check.** If a checkpoint's cosignatures do not match, an older one is tried. With none, every signature is verified. Removing cosignatures therefore makes a restart slower, never weaker.
5. **The database's `committed` flag is not evidence.** A database admin can set it. The code that decides what to trust does not read it.
6. **The option has a name that is hard to misuse:** `signatureAlreadyVerified` in the rules engine's context, off by default. It is set only when replaying stored entries. New entries, batches from the sequencer and the sequencer's unsealed tail are always verified.
7. **The sequencer also skips the check when it rebuilds its state after a witness rejection.** It verified those entries earlier in the same process. That rebuild had the same cost as a restart.

## What an attacker can do

| The attacker holds                                | Result of rewriting a past entry                                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| The coop's database                               | Refused: a hash or a root does not match                                                               |
| The database and the sequencer key                | The cosignatures no longer match the new roots, so the entry is verified: refused with `bad-signature` |
| Those and one witness key                         | One cosignature is not a quorum: refused with `bad-signature`                                          |
| Those and two witness keys                        | **The sequencer starts.** The remaining witness still holds the original history                       |
| One witness's database and that witness's own key | **That witness starts.** The other witnesses still hold the original history                           |

The last two are new. Before, the forged entry's own signature would also have failed. Both need an attacker the protocol already does not defend against: the cooperative together with two witnesses is the residual risk recorded in ADR-0001, and whoever holds a witness's key already speaks for that witness. They could also have run changed code that skips the check. **The member portal does not close this gap:** it checks proofs and two witnesses' cosignatures, not each entry's own signature. The original signatures do remain in the honest witness's log, and anyone can replay that.

One limit is unchanged: rolling a database back to an older, genuine state still starts, as in attack E2, and the witnesses detect it.

A checkpoint's root does not cover the timestamps of the checkpoints before it. A restart does not verify those timestamps' signatures, and did not before.

## Results

Restarts at 154,301 entries on one development machine, on PGlite, with synthetic databases written directly in the stored format (not through `pnpm eval`):

|                                  | Every signature checked | Now          |
| -------------------------------- | ----------------------- | ------------ |
| Sequencer, 500 entries per batch | 186 s                   | 4.0 to 5.1 s |
| Witness, 500 entries per batch   | 187 s                   | 4.8 to 5.1 s |
| Sequencer, 5 entries per batch   | not measured            | 6.0 to 6.6 s |
| Witness, 5 entries per batch     | not measured            | 5.7 to 6.6 s |

"Now" is three runs each; the full check was run once. Both ways end in the same state hash.

- **The 3 s target is still missed**, by a factor of about two. What remains is spread out: reading the rows (1.3 to 2.4 s), then parsing, schema checks, hashing and the rules.
- The whole co-hosted server (sequencer and three witnesses) was not measured at this size after the change.
- The published [evaluation results](../../eval/results.md) predate this change and still show 195 s. The next full `pnpm eval` will replace them.

## Alternatives considered

- **Save a snapshot of the balances and load that.** Faster still, but a snapshot is a new thing to tamper with, and nothing the witnesses sign covers it. Putting a state hash in the checkpoint would, but it changes the protocol.
- **A faster signature library.** This would also help throughput. But all parties must agree on exactly which signatures are valid, so a second implementation is a risk to weigh separately. It would still repeat work that proves nothing new.
- **Check a random sample of the signatures.** It would catch a large forgery and miss a small one, which is the one that matters.
