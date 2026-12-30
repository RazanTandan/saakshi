# ADR-0021: An alert when a large withdrawal is fully approved

## Status

Accepted

## Context

A withdrawal above Rs 2,00,000 needs a manager and a board member, then waits 24 hours, during which the regulator or the auditor can veto it. In the evaluation (ADR-0016, attack E13) a teller, a manager and a board member worked together. Every rule was met, so the payment went through. The proposal was on the regulator's dashboard the whole time, but nothing pointed to it. The plan had expected an alert.

## Decision

1. **Each witness raises `LARGE_WITHDRAWAL_APPROVED`, a warning, when the last required approval lands.** At that point everyone inside the cooperative has agreed, and the outside veto is the only check left. An alert at the proposal would also fire for requests the cooperative goes on to refuse. An alert at the payout would be too late.
2. **"Large" means "can be vetoed".** The alert covers exactly the withdrawals that carry a veto window, so it follows the policy's own amount and there is no second setting to keep in step.
3. **The witness works it out from the entries it replays.** The cooperative's server is not asked and cannot switch it off.
4. **The alert is saved in the same transaction as the batch.** A restart neither loses it nor repeats it, and a refused batch leaves none.
5. **The dashboard shows alerts above the open proposals.** This one gives the amount, who proposed and approved it, and the time left to veto, with a link to the proposal.

## Consequences

- (+) E13, as the attack suite runs it, is now detected before any money can leave.
- (−) **It does not stop the theft.** If nobody acts within the window, the payment goes through.
- (−) The alert is only on the dashboard. Nothing is sent by email or SMS, so somebody has to look at least once a day.
- (−) Honest large withdrawals raise it too. A cooperative with many of them could teach its regulator to ignore it.
- (−) **Colluders can outwait it.** The 24 hours run from the proposal, not from the last approval. If the last approver waits a day, the alert arrives when the veto window has already closed. The proposal is on the dashboard all that time, but without an alert. Starting the window at the last approval would close this gap. It changes the rules every node replays, so it is left as separate work.
- (−) Splitting the amount into withdrawals below Rs 2,00,000 avoids it. Those need only a manager.
- Loans are not covered. Large and related-party loans are already flagged when proposed.
