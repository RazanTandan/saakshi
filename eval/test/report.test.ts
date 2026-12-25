import { describe, expect, it } from "vitest";
import { Rng, rs, said } from "../src/attacks/kit.ts";
import { renderMarkdown, type Results } from "../src/report.ts";

const sys = (over: object = {}) => ({
  runs: 2,
  prevented: 2,
  detected: 1,
  memberSees: null,
  errors: [],
  example: ["step one"],
  meetsExpectation: true,
  ...over,
});

describe("report and helpers", () => {
  it("formats rupees with Nepali grouping and replies briefly", () => {
    expect(rs(12_345_678_900n)).toBe("Rs 12,34,56,789");
    expect(rs(50_000n)).toBe("Rs 500");
    expect(rs(null)).toBe("none");
    expect(said({ status: 422, body: { error: "rule-violation", code: "over-tier" } })).toBe(
      "422 rule-violation over-tier",
    );
    expect(said({ status: 200, body: { cosignature: {} } })).toBe("200 cosigned");
  });

  it("repeats random numbers from a seed", () => {
    const a = new Rng(5);
    const b = new Rng(5);
    const xs = Array.from({ length: 5 }, () => a.int(1, 100));
    expect(Array.from({ length: 5 }, () => b.int(1, 100))).toEqual(xs);
    expect(new Rng(9).rupees(1000, 2000) % 100).toBe(0);
  });

  it("renders the attack table, flags a missed expectation and n/a baselines", () => {
    const r: Results = {
      env: {
        generatedAt: "t",
        mode: "quick",
        commit: "abc",
        node: "24",
        os: "os",
        cpu: "cpu",
        memoryGb: 8,
      },
      attacks: {
        runs: 2,
        seed: 1,
        results: [
          {
            id: "E1",
            title: "one",
            attacker: "x",
            expected: { baseline: "b", saakshi: "s" },
            baseline: sys({ prevented: 0 }),
            saakshi: sys(),
          },
          {
            id: "E2",
            title: "two",
            attacker: "x",
            expected: { baseline: "b", saakshi: "s" },
            note: "n",
            baseline: null,
            saakshi: sys({ meetsExpectation: false, errors: ["boom"], memberSees: 2 }),
          },
        ],
      },
      perf: null,
    };
    const md = renderMarkdown(r);
    expect(md).toContain("| E1 | one | 0/2 | 1/2 | 2/2 | 1/2 | — / — | yes |");
    expect(md).toContain(
      "| E2 | two | n/a | n/a | 2/2 (1 errored) | 1/2 (1 errored) | — / 2/2 | **differs** |",
    );
    expect(md).toContain("*Baseline:* not applicable.");
    expect(md).toContain("- error: boom");
  });
});
