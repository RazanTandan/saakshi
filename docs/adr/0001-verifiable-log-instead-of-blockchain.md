# ADR-0001: Verifiable log + validating witnesses instead of blockchain

- **Status:** Accepted (2026-12-23)
- **Context:** Nepal's cooperative frauds were possible because insiders controlled both money and records ([research](../../research/RESEARCH_REPORT.md)). We need records that no single insider can rewrite, rules (multi-approval) enforced by parties independent of the cooperative, and member self-verification. A permissioned blockchain (Hyperledger Besu) was first recommended. The cooperative is the **only writer**, so multi-writer consensus is unnecessary, and 4 JVM nodes conflict with the $0-hosting constraint.
- **Decision:** An append-only **Merkle-tree log** (Certificate-Transparency style) operated by the cooperative (sequencer), validated and **cosigned by 3 independent witnesses** (Regulator, Auditor, Federation). An entry is committed only when ≥2 of 3 witnesses cosign a tree head that contains it. Witnesses re-run the rules engine on every entry before cosigning, so rule-breaking entries are **rejected, not merely detected**.
- **Consequences:**
  - (+) Same core guarantees for this single-writer problem; proven design (RFC 9162); cheap to host; no crypto-asset legal questions.
  - (−) Custom security-critical code with no professional audit; mitigated by standard formats, audited crypto libraries and property-based testing. We lose the "blockchain" keyword.
  - Residual risk: cooperative + 2 witnesses colluding.
- **Alternatives rejected:** permissioned blockchain (heavy, unneeded consensus), DB + periodic anchoring (detects only after the fact), public chain (privacy, legality, wallets).
