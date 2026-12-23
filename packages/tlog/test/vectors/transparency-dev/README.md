# Test vectors from transparency-dev/merkle

Independent reference data for the RFC 6962 / RFC 9162 Merkle tree, used to cross-check `@saakshi/tlog` against another implementation (ADR-0002).

- **Source:** https://github.com/transparency-dev/merkle at commit `6287513ca898db91fa5e4b151c7a4622714dac2c` (downloaded 2026-12-23)
  - `inclusion/**`, `consistency/**`: copied unmodified from `testdata/`
  - `constants.json`: values extracted by script (not hand-typed) from `testonly/constants.go`
- **License:** Apache License 2.0, Copyright Google LLC. See [LICENSE](LICENSE). These files are not covered by this repository's MIT license.

JSON byte fields are standard base64. `leafIdx` is 0-based. `wantErr: true` cases are corrupted proofs that MUST fail verification.
