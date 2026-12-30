# Architecture Decision Records

Short records of significant decisions: context, decision, consequences. Format: [Michael Nygard's ADR template](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions).

| ADR                                                               | Title                                                         | Status   |
| ----------------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| [0001](0001-verifiable-log-instead-of-blockchain.md)              | Verifiable log + validating witnesses instead of blockchain   | Accepted |
| [0002](0002-rfc9162-merkle-tree.md)                               | RFC 9162 Merkle tree and proofs                               | Accepted |
| [0003](0003-ed25519-canonical-json-domain-separation.md)          | Ed25519 + RFC 8785 canonical JSON + domain-separated signing  | Accepted |
| [0004](0004-one-signer-per-entry-on-log-proposals.md)             | One signer per entry; multi-party actions as on-log proposals | Accepted |
| [0005](0005-shared-deterministic-rules-engine.md)                 | Shared deterministic rules engine                             | Accepted |
| [0006](0006-signature-authenticated-writes-witness-served-uis.md) | Signature-authenticated writes and witness-served UIs         | Accepted |
| [0007](0007-zero-cost-hosting.md)                                 | $0 hosting: co-hosted demo vs separated local                 | Accepted |
| [0008](0008-toolchain-pins.md)                                    | Toolchain pins (TypeScript 6.0, pnpm 12)                      | Accepted |
| [0009](0009-rules-engine-decisions.md)                            | Rules engine details the spec left open                       | Accepted |
| [0010](0010-witness-storage-tests-and-network-config.md)          | Witness storage tests on PGlite; one network config file      | Accepted |
| [0011](0011-sequencer-and-entry-time.md)                          | Sequencer behaviour and the time an entry is judged at        | Accepted |
| [0012](0012-api-details-and-local-runtime.md)                     | API details and the local runtime                             | Accepted |
| [0013](0013-staff-web-app.md)                                     | The staff web app                                             | Accepted |
| [0014](0014-member-portal.md)                                     | The member portal                                             | Accepted |
| [0015](0015-loans-oversight-and-governance.md)                    | Loans, the oversight app, vetoes and key governance           | Accepted |
| [0016](0016-evaluation-harness.md)                                | The evaluation harness                                        | Accepted |
| [0017](0017-public-demo-deployment.md)                            | The public demo deployment                                    | Accepted |
| [0018](0018-witness-read-limits-and-operator-token.md)            | Witness read limits and the operator token                    | Accepted |
| [0019](0019-restart-trusts-witnessed-history.md)                  | A restart trusts history that was already witnessed           | Accepted |
| [0020](0020-daily-limit-on-direct-withdrawals.md)                 | A daily limit on direct withdrawals                           | Accepted |
| [0021](0021-alert-on-approved-large-withdrawals.md)               | An alert when a large withdrawal is fully approved            | Accepted |
