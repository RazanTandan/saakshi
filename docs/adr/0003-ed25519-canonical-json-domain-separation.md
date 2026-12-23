# ADR-0003: Ed25519 + RFC 8785 canonical JSON + domain-separated signing

- **Status:** Accepted (2026-12-23)
- **Context:** Staff, sequencer and witnesses sign data that must verify identically in browsers and Node, and two encodings of the "same" JSON must never produce different hashes.
- **Decision:**
  - **Ed25519** via `@noble/curves`: audited, pure JS, the same code in browser and Node, deterministic signatures.
  - Sign the **RFC 8785 (JCS)** canonical serialisation.
  - Every signature input starts with a **domain tag** (`saakshi/v1/entry\n`, `saakshi/v1/checkpoint\n`, `saakshi/v1/cosign\n`), so a signature for one purpose can never be replayed as another.
  - Money is encoded as decimal-integer strings (paisa).
- **Consequences:**
  - (+) No malleability or encoding ambiguity; portable.
  - (−) Ed25519 is not available in all hardware tokens (passkeys use P-256); revisit for future passkey support.
