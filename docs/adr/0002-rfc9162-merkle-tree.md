# ADR-0002: RFC 9162 Merkle tree and proofs

- **Status:** Accepted (2026-12-23)
- **Context:** We need efficient proofs that (a) an entry is in the log (inclusion) and (b) a newer log extends an older one without rewriting it (consistency).
- **Decision:** Implement the Merkle Tree Hash, inclusion proofs and consistency proofs exactly as specified in **RFC 9162 §2.1**, with SHA-256 and the 0x00 leaf / 0x01 node prefixes (which prevent second-preimage attacks between leaves and nodes). Verify against committed test vectors from an independent reference implementation.
- **Consequences:**
  - (+) Interoperable, well-studied, O(log n) proofs.
  - (−) We must implement it carefully (M1, ≥95% coverage + property tests).
