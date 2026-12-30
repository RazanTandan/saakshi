# ADR-0020: A daily limit on direct withdrawals

## Status

Accepted

## Context

A withdrawal of up to Rs 25,000 needs no approval (tier 0). Nothing limited how many of them one person could make. In the evaluation (ADR-0016, attack E7) a stolen teller key took Rs 5,00,000 from a member through twenty small withdrawals, the same as in the conventional model.

## Decision

1. **One person may pay out at most `dailyDirectLimitPaisa` a day in direct withdrawals.** The default is Rs 1,00,000. Like the other amounts in the policy, it is an illustrative value, and changing it takes two governors and a time-lock. Beyond it, a direct withdrawal is rejected with `over-daily-limit`.
2. **The rule is in the shared rules engine**, so the sequencer and every witness enforce it. A cooperative that switches it off on its own server gets its batches refused.
3. **It counts per person, not per key.** A replaced key does not start a fresh allowance.
4. **Under a limit, a proposed withdrawal always needs at least tier 1's approvals.** Tier 0 needs none, so proposing Rs 25,000 and executing it would otherwise walk around the limit.
5. **A day is a calendar day in Nepal** (UTC+05:45), taken from the timestamp of the checkpoint that seals the entry (ADR-0011). Every node therefore counts it in the same day. "Today" is also something a teller can understand, which a rolling 24 hours is not.
6. **Approved withdrawals do not count, and reversals give nothing back.** Approved ones had a second person. If a reversal restored the allowance, a mistake and its correction could be used to stretch it.
7. **The field is optional.** A log that started without it replays exactly as before, with no limit. The public demo gets the limit at its next nightly reset.
8. **The withdrawal screen shows what is left today** (`GET /v1/withdrawals/today`) and switches to a proposal when an amount would pass the limit.

## Consequences

- (+) The loss from one stolen teller key falls from everything the key can reach to Rs 1,00,000 a day.
- (−) **It limits the loss; it does not prevent it.** The thief can take the limit again every day until the key is revoked, and up to twice the limit in the minutes around midnight.
- (−) Nothing raises an alert when someone reaches the limit. That is future work, with alerts for large approved withdrawals (E13).
- (−) Two stolen keys have two allowances.
- (−) A busy counter may reach the limit honestly. A manager then has to approve, or the governors raise it.
- The rules state gains one small record per person who has paid out directly, so its size does not grow with the log.
