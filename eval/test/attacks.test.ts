/**
 * Every attack, once against each system: the measured outcome must match the evaluation
 * plan's expectation as recorded in the attack (a change to Saakshi that weakens a defence, or
 * to the baseline that makes it a straw man, fails here before it reaches results.md). The two
 * known deviation from the plan (E13) is pinned too: fixing it should update the attack.
 */
import { describe, expect, it } from "vitest";
import { ATTACKS, runAttacks } from "../src/run.ts";

describe("attack suite (one run each)", () => {
  it.each(ATTACKS.map((a) => [a.id, a.title, a.differsFromPlan === true] as const))(
    "%s: %s",
    async (id, _title, differs) => {
      const [r] = await runAttacks({ runs: 1, seed: 7, only: [id] });
      expect(r?.saakshi.errors).toEqual([]);
      expect(r?.baseline?.errors ?? []).toEqual([]);
      expect(r?.saakshi.example.length).toBeGreaterThan(0);
      expect(r?.saakshi.meetsExpectation, r?.saakshi.example.join("\n")).toBe(!differs);
      expect(r?.baseline?.meetsExpectation ?? null, r?.baseline?.example.join("\n")).not.toBe(
        false,
      );
    },
  );
});
