# ADR-0011: Sequencer behaviour and the time an entry is judged at

## Status

Accepted

## Context

Spec 03 §4–§5 describes the sequencer loop and the witness checks. Building them showed two places where honest nodes could disagree or get stuck:

1. **A witness that missed a checkpoint judged old entries at the wrong time.** The sequencer sends a lagging witness every entry from that witness's size up to the newest checkpoint. The witness applied all of them with the newest checkpoint's timestamp. An entry signed 15 minutes earlier then failed the 10-minute signing window (`stale-or-future`), so an honest witness rejected valid history only because it had been offline. Witnesses that had seen the intermediate checkpoint applied the same entries at an earlier time, so their states could also differ.
2. **A witness that was offline for more than 2 minutes could never catch up.** Witnesses refused any checkpoint more than 120 s from their own clock, in either direction. After an outage the waiting checkpoint was too old, and with 2 of 3 witnesses down nothing could ever commit.

## Decision

1. **An entry is judged at the timestamp of the checkpoint that first sealed it.** This applies on the sequencer, on every witness and on every replay. When a witness is behind, the sequencer sends the intermediate sequencer-signed checkpoints as `history` in `POST /v1/checkpoints`. The witness checks that their sizes and timestamps increase, that their signatures and roots are valid, and stores them. Every honest node therefore ends with the same state hash (tested).
2. **Witnesses refuse future-dated checkpoints but accept past-dated ones.** A checkpoint must be no more than `maxClockSkewSec` ahead of the witness clock, and its timestamp may never go backwards. Forward-dating is the dangerous direction, because it would open time-locks early. Back-dating is already bounded by every entry's own `signedAt` window.
3. **A `seq` returned with `202` is provisional until committed.** Before sealing, the waiting entries are re-checked at the checkpoint time. An entry that now fails (for example after a long witness outage) is rejected, and the entries after it are renumbered. This is safe because the entry signature does not cover `seq`.
4. **Incidents:** if ≥ 2 witnesses explicitly reject the newest checkpoint (`rule-violation`, `censored-veto`), the sequencer rejects the offending entry with the witnesses' code, truncates to the committed size and re-sequences the rest. A witness that had cosigned the dropped history sees a fork and goes `DIVERGED`. If witnesses reject the tree itself (`inconsistent-tree`, no entry to blame), the sequencer goes **read-only** for an operator to investigate.
5. **Startup:** the sequencer goes read-only (`witness-config-mismatch`) only when witnesses that report a key other than the configured one make the quorum impossible. Unreachable witnesses are retried with exponential backoff (1 s up to 30 s), so the sequencer can start before them.
6. **Catch-up in pieces:** a witness accepts at most 500 entries per request. A witness further behind is sent the newest sealed checkpoint that fits, then the next one.
7. **Idle cost:** once every witness has cosigned the newest checkpoint, a batching round makes no witness calls and no database queries.
8. **Co-hosted mode** calls in-process witnesses directly. Requests and replies are JSON round-tripped, so no objects are shared by reference.

## Consequences

- The witness API gained an optional `history` field and a `size` field in `bad-range` and `stale-checkpoint` replies. Older senders still work.
- Spec 03 §3's two-sided clock check is replaced by the one-sided check above.
- The sequencer keeps two copies of the rules state (sealed and pending). That is fine at demo scale; memory is measured in step 4.8.
