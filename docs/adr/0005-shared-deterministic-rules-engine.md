# ADR-0005: Shared deterministic rules engine

- **Status:** Accepted (2026-12-23)
- **Context:** The sequencer and every witness must reach the same verdict and the same state for every entry.
- **Decision:** A single pure TypeScript package (`@saakshi/rules`):
  - no I/O, clock, randomness, floats or locale (enforced by ESLint);
  - time is passed in as `ctx.now` = the checkpoint timestamp;
  - money is `bigint` paisa;
  - a canonical `stateHash` lets nodes compare state.
- **Consequences:**
  - (+) Determinism is testable (replay with different batch splits → identical hash).
  - (−) **Common-mode risk:** a bug in the shared engine affects every witness at once. Accepted for a portfolio project and documented; a production system would add an independent second implementation.
