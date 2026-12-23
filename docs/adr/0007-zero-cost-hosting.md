# ADR-0007: $0 hosting: co-hosted demo vs separated local

- **Status:** Accepted (2026-12-23)
- **Context:** The public demo must cost nothing. Render's free plan gives 750 instance-hours per month per workspace and 512 MB per service; Neon's free plan gives 100 CU-hours per project per month and sleeps idle computes.
- **Decision:** Two deployment shapes from the same code:
  - **Separated** (Docker Compose / Codespaces): every service in its own container.
  - **Co-hosted public demo:** one Render free service runs the API, the 3 witnesses (Fastify plugins under `/w/{id}`) and the web app, with 4 separate Neon projects. A keep-alive pinger hits a **DB-free** liveness endpoint, idle loops never query the DB, and a nightly reset starts a new log.
- **Consequences:**
  - (+) $0, no credit card, no server maintenance.
  - (−) The demo shows the protocol but not real organisational independence (stated on every page). Free-tier terms can change; the design stays host-agnostic (Docker).
