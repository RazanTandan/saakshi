# ADR-0014: The member portal

## Status

Accepted

## Context

Milestone 6 adds the member portal (Spec 01 J9, Spec 03 §10). A member checks their own account without trusting the cooperative or any single witness. The milestone's proof is that the right balance is verified **with the coop's API stopped** (`apps/web/e2e/portal.spec.ts`). This ADR records how the specs' outline was turned into code, and where the code differs from the specs.

## Decision

1. **Served by witnesses, never by the coop.** Every witness serves the portal at `/portal/` when `PORTAL_ROOT` is set (by default `apps/web/dist-portal`, if it has been built). In the co-hosted demo that is `/w/<id>/portal/` for all three. It is a separate Vite build with relative asset URLs, so the same files work under any prefix, and it contains none of the staff app's code.
2. **The keys come from the serving witness, not from the bundle.** Spec 03 §10 says the witness keys are "pinned in the portal bundle". Keys are generated per network (`pnpm setup:local`), so a static bundle cannot contain them. The portal reads them from `GET /v1/network` on the witness that served it. That changes nothing in the trust model: the portal's code comes from the same origin, so a witness that lied about the keys could just as well serve different code.
3. **The page may connect only to witnesses.** Its CSP `connect-src` lists `'self'` plus the configured witness origins. It also sets `form-action 'none'`, `Permissions-Policy: camera=(self)` and `Referrer-Policy: no-referrer`. Witnesses answer GET requests with `Access-Control-Allow-Origin: *`, so a portal served by one witness can cross-check another in a separated deployment. The reads are public and carry no credentials; writes stay same-origin. In the co-hosted demo `/v1/network` lists relative URLs (`/w/auditor`), so the portal works on any host and port.
4. **Only `accountRef` leaves the page.** The card's secret, from the QR code or the 26-character backup code, is hashed in the browser. The code is cleared from the input once checked. The card codec moved to `packages/shared`, so the API (which prints cards) and the portal (which reads them) share one implementation. `@scure/base`'s Crockford codec replaced the API's hand-written encoder after producing identical output on 2,000 random cards, and a property test checks the round trip.
5. **Verification steps**, extending Spec 03 §10 (`apps/web/src/portal/verify.ts`):
   - The serving witness's account reply must carry a checkpoint signed by the sequencer and cosigned by at least `quorum` configured witnesses. Every entry needs a valid inclusion proof against it, and every entry and checkpoint must be from the configured log.
   - A second witness is tried in configuration order (from the regulator: the auditor, then the federation). Its latest checkpoint must be signed by the sequencer and consistent with the first one: equal roots at equal size, otherwise a consistency proof from whichever witness holds the larger tree. Cosignatures are not required for this check, because it is about forks, not commitment.
   - **Completeness:** the second witness's full account reply is fetched and its proofs verified, rather than a list of seqs only. Any difference in the seqs (below the smaller checkpoint) is reported. The balance is computed from the union of both proven sets, so one witness leaving an entry out cannot hide it.
   - Verdicts: `verified` means nothing was found. `warning` means at least one finding: a bad checkpoint or proof, a fork, an incomplete or malformed reply, missing entries, or no second witness reachable. The page then shows "Witnesses disagree: contact the regulator" and offers a report to copy. `unavailable` means the serving witness did not answer.
6. **Account-scoped replay** (`packages/rules` `accountView`). It folds only the account's entries plus the PROPOSE entries they reference. It does not re-check signatures or permissions: the checked cosignatures say that at least 2 witnesses ran the full rules on every entry. It reports referenced entries that are missing, and accounts whose balance moved in by card replacement; the portal fetches those accounts (up to 5 hops) and replays again. A property test over the adversarial ledgers checks that, for every account, the view equals the full replay, and that adding every other entry of the log changes nothing. The account index that decides which entries touch an account moved from the witness into `packages/rules`, so the witness, the sequencer and the test share one implementation.
7. **Time.** Holds and proposal expiry are judged as of the verified checkpoint's timestamp. A proposal's expiry is estimated from its signing time plus the proposal lifetime that `/v1/network` reports from the witness's current policy. The full engine uses the time of the checkpoint that first included the PROPOSE, which is at most `maxSignLagSec` (10 minutes) after signing. Near the edge, a hold can therefore show as live or expired up to 10 minutes early or late, and a policy change to the proposal lifetime would make old estimates wrong. Balances do not depend on time and are exact.
8. **Camera scanning** uses the browser's `BarcodeDetector` where it exists (Android, macOS, ChromeOS) and jsQR 1.4.0 (pure JavaScript, Apache-2.0) elsewhere. No WebAssembly, and nothing loaded from a CDN, which the CSP would block anyway. The end-to-end test scans a real card QR through Chromium's fake camera (`--use-file-for-fake-video-capture` with a generated Y4M video).

## Consequences

- **Known limit (Spec 03 §10):** completeness relies on at least one of the two witnesses queried being honest about which entries touch the account. If both omit the same entry, the portal cannot tell.
- The portal shows only **committed** entries. A deposit still waiting for cosignatures is not visible to the member yet; this is intended.
- A witness operator sees which `accountRef`s are checked, and from which IP address, but not who the member is.
- **In the co-hosted demo all witnesses share the coop's process and origin**, so the independence holds only in a separated deployment (ADR-0006, ADR-0007). The e2e test runs the separated form.
- **Gaps found, not closed in this milestone:** Spec 03 §9 says witness reads are rate-limited (60 per minute per IP), and that `/v1/summary`, `/v1/proposals` and `/v1/alerts` need an operator token in separated mode. Neither is implemented yet; both belong with the regulator dashboard (milestone 7) and the deployment (milestone 9). **Closed in ADR-0018.**
- The portal bundle is about 600 KB (194 KB gzip), mostly React, zod (through the rules engine) and the cryptography libraries.
- The Nepali portal strings, like the staff app's (ADR-0013), were written by the developer and need review by a native speaker.
- Web statement coverage is 85.4%, just above its 85% gate. The camera loop cannot run in jsdom; the end-to-end test covers it.
