# ADR-0006: Signature-authenticated writes and witness-served UIs

- **Status:** Accepted (2026-12-23)
- **Context:** If the cooperative's server delivered the web app used by regulator and auditor staff, a malicious coop could serve JavaScript that steals their signing keys (threat T28). And if vetoes travelled only through the coop, it could suppress them.
- **Decision:**
  - `POST /v1/intents` is authenticated by the **entry signature**, not a session.
  - Regulator, auditor and governor UIs are **served from their own witness's origin** and submit cross-origin.
  - VETOs are also sent **directly to witnesses**, which refuse to cosign an EXECUTE that ignores a known veto (censorship guard).
- **Consequences:**
  - (+) The coop can neither steal external keys nor censor vetoes in the separated deployment.
  - (−) CORS configuration; in the co-hosted public demo all UIs share one origin (documented caveat).
