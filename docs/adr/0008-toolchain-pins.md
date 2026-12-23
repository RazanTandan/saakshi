# ADR-0008: Toolchain pins (TypeScript 6.0, pnpm 12)

- **Status:** Accepted (2026-12-23)
- **Context:** `typescript@latest` is 7.1 (the native compiler), but `typescript-eslint@8.77` supports only `typescript >=4.8.4 <6.1.0`.
- **Decision:**
  - Pin **TypeScript ~6.0** (6.0.3 at time of writing).
  - Pin **pnpm 12.30.1** via the `packageManager` field (CI reads it).
  - Node ≥ 24 (`.nvmrc`).
- **Consequences:**
  - (+) Type-aware linting works.
  - Revisit TypeScript 7 when typescript-eslint supports it.
  - Note: fast-check v5's `fc.assert` returns a Promise and must always be awaited; a guard test proves failures are reported.
