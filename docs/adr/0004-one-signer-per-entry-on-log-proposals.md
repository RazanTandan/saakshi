# ADR-0004: One signer per entry; multi-party actions as on-log proposals

- **Status:** Accepted (2026-12-23)
- **Context:** Large withdrawals, loans and governance need several approvals. Collecting signatures off-log in an inbox would hide _when_ each approval happened and would let the coop sit on pending actions out of the regulator's sight.
- **Decision:** Every log entry has **exactly one signer**. Multi-party actions are `PROPOSE → APPROVE × k → EXECUTE` (with optional `VETO` / `CANCEL`), each a separately witnessed entry.
- **Consequences:**
  - (+) Every approval is timestamped and witnessed; the regulator and the affected **member see a large withdrawal or flagged loan the moment it is proposed**; simpler signature verification.
  - (−) More entries per action, and the rules engine must manage proposal state (holds, expiry, time-locks).
