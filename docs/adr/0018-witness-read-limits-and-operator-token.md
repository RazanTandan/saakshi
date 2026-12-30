# ADR-0018: Witness read limits and the operator token

## Status

Accepted

## Context

Spec 03 §9 says a witness's reads are limited to 60 per minute per IP, and that a separated witness shows `/v1/summary`, `/v1/proposals` and `/v1/alerts` only to its operator. ADR-0014 and ADR-0015 recorded both as gaps, to be closed with the deployment (milestone 9).

## Decision

1. **Every witness limits reads under `/v1/` to 60 per minute per IP**, in memory, with fixed one-minute windows as in the API (ADR-0012). A refused read answers `429` with `Retry-After`. `HEAD` counts like `GET`. Each co-hosted witness counts for itself. `WITNESS_READ_LIMIT_PER_IP` changes the limit.
2. **What the protocol polls is never limited.** The sequencer reads `/v1/state` to catch a witness up, and peers read `/v1/checkpoint` to detect a split view. Throttling them could delay commits or hide an attack, and both answer from memory. The health checks and all writes are not limited either; writes are authenticated by their signatures.
3. **A standalone witness (`MODE=witness`) needs its operator token on the three dashboard endpoints**, as `Authorization: Bearer`, compared in constant time over SHA-256 digests. A co-hosted witness does not: the public demo is meant to be looked at.
4. **No token means closed, not open.** A standalone witness without a token still starts and cosigns, logs a warning, and answers `401` on those endpoints. Refusing to start would have cost the network a cosigner over a dashboard setting.
5. **The operator is not limited; guesses are.** An open dashboard polls all day. A wrong token counts against the caller's IP.
6. **The oversight app asks for the token before the key**, when `/v1/network` says `operatorTokenRequired`. It is kept in `sessionStorage` (this tab only) and sent only to the witness that served the page. If the witness stops accepting it, the app asks again.
7. **The dashboard polls alerts every 15 seconds instead of 5** (the summary already shows their count), so that two dashboards open at one IP stay under a co-hosted witness's limit.

## Consequences

- **The token hides the dashboard, not the ledger.** `/v1/entries` stays public, because members and peers must be able to check the log. Anyone can replay it and compute the totals and the open proposals. Only the alerts are not derivable from public data.
- The token is shared by everyone at that organisation, so it does not say who looked. Approvals and vetoes still need a personal key.
- **Behind a reverse proxy, set `TRUST_PROXY_HOPS`** on a standalone witness (usually `1`). Without it every visitor has the proxy's address and shares one limit. By default `X-Forwarded-For` is ignored, so a caller cannot invent addresses.
- **The co-hosted server trusts the whole `X-Forwarded-For` header** (`trustProxy: true`, since milestone 4), so a caller who sends their own header can avoid the per-IP limits there, on the login and intent routes too. The per-username and per-key limits do not depend on the address.
- Members behind one shared address (an office, a mobile carrier) share the 60 reads. A portal check makes two or three limited reads at each of two witnesses, plus one per replaced account.
- Local networks created before this change have no tokens in `.local/secrets.json`. Set `WITNESS_OPERATOR_TOKEN_<ID>`, or create a new network with `pnpm setup:local --force`.
- The new Nepali strings were not written by a native speaker and need the same review as the earlier ones (ADR-0013).
