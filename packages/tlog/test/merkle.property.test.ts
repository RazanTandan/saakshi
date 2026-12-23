import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import {
  computeRoot,
  EMPTY_ROOT,
  type Hash,
  leafHash,
  MerkleTree,
  splitPoint,
  verifyConsistency,
  verifyInclusion,
} from "../src/index.ts";

/** Deterministic leaves: leafHash of the 4-byte big-endian index. */
function makeLeaves(n: number): Hash[] {
  return Array.from({ length: n }, (_, i) =>
    leafHash(new Uint8Array([(i >>> 24) & 255, (i >>> 16) & 255, (i >>> 8) & 255, i & 255])),
  );
}
const MAX = 300;
const ALL = makeLeaves(MAX);
const TREE = MerkleTree.fromLeafHashes(ALL);

function flipBit(bytes: Uint8Array, bit: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  const byteIndex = Math.floor(bit / 8) % copy.length;
  copy[byteIndex] = (copy[byteIndex] as number) ^ (1 << (bit % 8));
  return copy;
}

describe("splitPoint", () => {
  it("is the largest power of two strictly below n", () => {
    expect([2, 3, 4, 5, 8, 9, 1000].map(splitPoint)).toEqual([1, 2, 2, 4, 4, 8, 512]);
    expect(() => splitPoint(1)).toThrow(RangeError);
  });
});

describe("incremental tree equals the RFC reference definition", () => {
  it("root(n) === computeRoot(first n leaves) for every n <= MAX", () => {
    for (let n = 0; n <= MAX; n++) {
      expect(TREE.root(n)).toEqual(computeRoot(ALL.slice(0, n)));
    }
  });

  it("empty tree root is SHA-256('')", () => {
    expect(new MerkleTree().root()).toEqual(EMPTY_ROOT);
  });
});

describe("inclusion proofs (property)", () => {
  it("every leaf of every tree size verifies", () => {
    for (let size = 1; size <= MAX; size++) {
      const root = TREE.root(size);
      for (let i = 0; i < size; i++) {
        const proof = TREE.inclusionProof(i, size);
        if (!verifyInclusion(ALL[i] as Hash, i, size, proof, root)) {
          throw new Error(`inclusion failed for leaf ${i} in tree of size ${size}`);
        }
      }
    }
  });

  it("any single bit flip in the leaf, root or any proof node makes verification fail", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: MAX }).chain((size) =>
          fc.record({
            size: fc.constant(size),
            index: fc.integer({ min: 0, max: size - 1 }),
            target: fc.nat(),
            bit: fc.nat({ max: 255 }),
          }),
        ),
        ({ size, index, target, bit }) => {
          const root = TREE.root(size);
          const proof = TREE.inclusionProof(index, size);
          const leaf = ALL[index] as Hash;
          const slot = target % (proof.length + 2); // 0 = leaf, 1 = root, 2.. = proof nodes
          if (slot === 0) {
            expect(verifyInclusion(flipBit(leaf, bit), index, size, proof, root)).toBe(false);
          } else if (slot === 1) {
            expect(verifyInclusion(leaf, index, size, proof, flipBit(root, bit))).toBe(false);
          } else {
            const tampered = proof.map((p, j) => (j === slot - 2 ? flipBit(p, bit) : p));
            expect(verifyInclusion(leaf, index, size, tampered, root)).toBe(false);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("a proof for one index or size does not verify for another", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: MAX }).chain((size) =>
          fc.record({
            size: fc.constant(size),
            index: fc.integer({ min: 0, max: size - 1 }),
            otherIndex: fc.integer({ min: 0, max: size - 1 }),
          }),
        ),
        ({ size, index, otherIndex }) => {
          fc.pre(index !== otherIndex);
          const proof = TREE.inclusionProof(index, size);
          expect(
            verifyInclusion(ALL[index] as Hash, otherIndex, size, proof, TREE.root(size)),
          ).toBe(false);
          expect(
            verifyInclusion(ALL[otherIndex] as Hash, index, size, proof, TREE.root(size)),
          ).toBe(false);
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("dropping or adding a proof node fails", () => {
    const size = 77;
    const index = 40;
    const proof = TREE.inclusionProof(index, size);
    const root = TREE.root(size);
    const leaf = ALL[index] as Hash;
    expect(verifyInclusion(leaf, index, size, proof.slice(0, -1), root)).toBe(false);
    expect(verifyInclusion(leaf, index, size, [...proof, root], root)).toBe(false);
  });
});

describe("consistency proofs (property)", () => {
  it("every (first, second) pair with 1 <= first <= second <= 128 verifies", () => {
    for (let second = 1; second <= 128; second++) {
      const secondRoot = TREE.root(second);
      for (let first = 1; first <= second; first++) {
        const proof = TREE.consistencyProof(first, second);
        if (!verifyConsistency(first, second, proof, TREE.root(first), secondRoot)) {
          throw new Error(`consistency failed for ${first} -> ${second}`);
        }
      }
    }
  });

  it("any single bit flip in either root or any proof node makes verification fail", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: MAX }).chain((second) =>
          fc.record({
            second: fc.constant(second),
            first: fc.integer({ min: 1, max: second - 1 }),
            target: fc.nat(),
            bit: fc.nat({ max: 255 }),
          }),
        ),
        ({ first, second, target, bit }) => {
          const proof = TREE.consistencyProof(first, second);
          const r1 = TREE.root(first);
          const r2 = TREE.root(second);
          const slot = target % (proof.length + 2);
          if (slot === 0) {
            expect(verifyConsistency(first, second, proof, flipBit(r1, bit), r2)).toBe(false);
          } else if (slot === 1) {
            expect(verifyConsistency(first, second, proof, r1, flipBit(r2, bit))).toBe(false);
          } else {
            const tampered = proof.map((p, j) => (j === slot - 2 ? flipBit(p, bit) : p));
            expect(verifyConsistency(first, second, tampered, r1, r2)).toBe(false);
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  it("a REWRITTEN history is detected: changing any old leaf breaks consistency", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 150 }).chain((second) =>
          fc.record({
            second: fc.constant(second),
            first: fc.integer({ min: 1, max: second - 1 }),
            rewritten: fc.nat(),
          }),
        ),
        ({ first, second, rewritten }) => {
          // The witness cosigned the honest tree of size `first`...
          const honestFirstRoot = TREE.root(first);
          // ...then the sequencer rewrites one entry it had already published and extends.
          const idx = rewritten % first;
          const forged = ALL.slice(0, second).map((h, i) =>
            i === idx ? leafHash(new Uint8Array([0xde, 0xad, 0xbe, 0xef, i % 256])) : h,
          );
          const forgedTree = MerkleTree.fromLeafHashes(forged);
          const proof = forgedTree.consistencyProof(first, second);
          expect(
            verifyConsistency(first, second, proof, honestFirstRoot, forgedTree.root(second)),
          ).toBe(false);
        },
      ),
      { numRuns: 500 },
    );
  });

  it("rejects first = 0, first > second, and non-empty proofs for equal sizes", () => {
    const r = TREE.root(5);
    expect(verifyConsistency(0, 5, [], EMPTY_ROOT, r)).toBe(false);
    expect(verifyConsistency(6, 5, [], r, r)).toBe(false);
    expect(verifyConsistency(5, 5, [r], r, r)).toBe(false);
    expect(verifyConsistency(5, 5, [], r, r)).toBe(true);
  });
});

describe("input validation", () => {
  it("rejects bad sizes, indices and non-32-byte hashes without throwing", () => {
    const leaf = ALL[0] as Hash;
    const root = TREE.root(1);
    expect(verifyInclusion(leaf, -1, 1, [], root)).toBe(false);
    expect(verifyInclusion(leaf, 0, 0, [], root)).toBe(false);
    expect(verifyInclusion(leaf, 0.5, 1, [], root)).toBe(false);
    expect(verifyInclusion(leaf.slice(1), 0, 1, [], root)).toBe(false);
    expect(verifyInclusion(leaf, 0, 1, [new Uint8Array(31)], root)).toBe(false);
    expect(verifyConsistency(1, 2.5, [], root, root)).toBe(false);
  });

  it("tree methods throw on out-of-range arguments", () => {
    const t = MerkleTree.fromLeafHashes(ALL.slice(0, 10));
    expect(() => t.root(11)).toThrow(RangeError);
    expect(() => t.inclusionProof(10, 10)).toThrow(RangeError);
    expect(() => t.consistencyProof(11, 10)).toThrow(RangeError);
    expect(() => t.consistencyProof(3, 11)).toThrow(RangeError);
    expect(() => t.leafHashAt(-1)).toThrow(RangeError);
    expect(() => t.append(new Uint8Array(31))).toThrow(TypeError);
    expect(t.leafHashAt(3)).toEqual(ALL[3]);
    expect(t.consistencyProof(0, 10)).toEqual([]);
    expect(t.consistencyProof(10, 10)).toEqual([]);
  });
});
