import { describe, expect, it } from "vitest";
import * as fc from "fast-check";

// Proves property-based testing is wired up. Real Merkle properties arrive in M1.
// NOTE: in fast-check v5, fc.assert returns a Promise and MUST be awaited, or a
// failing property could resolve after the test finishes and be silently ignored.
describe("fast-check wiring", () => {
  it("bigint addition is commutative (sanity property)", async () => {
    await fc.assert(
      fc.property(fc.bigInt(), fc.bigInt(), (a, b) => {
        expect(a + b).toBe(b + a);
      }),
    );
  });

  it("a failing property is actually reported (guards against vacuous passes)", async () => {
    await expect(
      fc.assert(
        fc.property(fc.integer(), (n) => {
          expect(n).toBeLessThan(0); // false for n >= 0, so fast-check must find a counterexample
        }),
      ),
    ).rejects.toThrow();
  });
});
