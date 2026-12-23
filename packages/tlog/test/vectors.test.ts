/**
 * Cross-check against an independent implementation: transparency-dev/merkle (Go).
 * See test/vectors/transparency-dev/README.md for provenance and license.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  b64,
  computeRoot,
  EMPTY_ROOT,
  hex,
  leafHash,
  MerkleTree,
  verifyConsistency,
  verifyInclusion,
} from "../src/index.ts";

const VECTORS = join(import.meta.dirname, "vectors", "transparency-dev");

interface Constants {
  leafInputsHex: string[];
  rootHashesHexBySize: string[];
  nodeHashesHexByLevel: string[][];
}
const constants = JSON.parse(readFileSync(join(VECTORS, "constants.json"), "utf8")) as Constants;
const leaves = constants.leafInputsHex.map((h) => leafHash(hex.decode(h)));

function jsonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? jsonFiles(join(dir, e.name))
      : e.name.endsWith(".json")
        ? [join(dir, e.name)]
        : [],
  );
}
const decode = (s: string | undefined | null): Uint8Array => b64.decode(s ?? "");
const decodeProof = (p: string[] | null | undefined): Uint8Array[] => (p ?? []).map(decode);

describe("constants (roots and node hashes)", () => {
  it("empty root matches", () => {
    expect(hex.encode(EMPTY_ROOT)).toBe(constants.rootHashesHexBySize[0]);
  });

  it("every root for sizes 0..8 matches, via both the reference and the incremental tree", () => {
    const tree = new MerkleTree();
    constants.rootHashesHexBySize.forEach((expected, size) => {
      if (size > 0) tree.append(leaves[size - 1] as Uint8Array);
      expect(hex.encode(computeRoot(leaves.slice(0, size))), `computeRoot size ${size}`).toBe(
        expected,
      );
      expect(hex.encode(tree.root()), `tree.root() size ${size}`).toBe(expected);
    });
    // and past roots stay correct after the tree has grown
    constants.rootHashesHexBySize.forEach((expected, size) => {
      expect(hex.encode(tree.root(size)), `tree.root(${size}) after growth`).toBe(expected);
    });
  });

  it("every perfect subtree node hash matches", () => {
    constants.nodeHashesHexByLevel.forEach((level, h) => {
      level.forEach((expected, i) => {
        const width = 2 ** h;
        expect(hex.encode(computeRoot(leaves.slice(i * width, (i + 1) * width)))).toBe(expected);
      });
    });
  });
});

interface InclusionProbe {
  leafIdx: number;
  treeSize: number;
  root: string | null;
  leafHash: string | null;
  proof: string[] | null;
  desc: string;
  wantErr: boolean;
}
interface ConsistencyProbe {
  size1: number;
  size2: number;
  root1: string | null;
  root2: string | null;
  proof: string[] | null;
  desc: string;
  wantErr: boolean;
}

/**
 * Intentional divergence: the reference accepts this case, which uses 12-byte placeholder
 * "roots" ("don't care 2"). We require every hash to be exactly 32 bytes (stricter).
 */
const STRICTER_THAN_REFERENCE = new Set([
  join("consistency", "additional", "sizes-are-equal-one-and-proof-is-empty.json"),
]);

describe("inclusion probes (transparency-dev testdata)", () => {
  const files = jsonFiles(join(VECTORS, "inclusion"));
  it("found all 98 inclusion vectors", () => {
    expect(files).toHaveLength(98);
  });
  it.each(files.map((f) => [relative(VECTORS, f), f] as const))("%s", (_name, file) => {
    const p = JSON.parse(readFileSync(file, "utf8")) as InclusionProbe;
    const ok = verifyInclusion(
      decode(p.leafHash),
      p.leafIdx,
      p.treeSize,
      decodeProof(p.proof),
      decode(p.root),
    );
    expect(ok, p.desc).toBe(!p.wantErr);
  });
});

describe("consistency probes (transparency-dev testdata)", () => {
  const files = jsonFiles(join(VECTORS, "consistency"));
  it("found all 98 consistency vectors", () => {
    expect(files).toHaveLength(98);
  });
  it.each(files.map((f) => [relative(VECTORS, f), f] as const))("%s", (name, file) => {
    const p = JSON.parse(readFileSync(file, "utf8")) as ConsistencyProbe;
    const ok = verifyConsistency(
      p.size1,
      p.size2,
      decodeProof(p.proof),
      decode(p.root1),
      decode(p.root2),
    );
    const expected = STRICTER_THAN_REFERENCE.has(name) ? false : !p.wantErr;
    expect(ok, p.desc).toBe(expected);
  });
});

describe("our generated proofs equal the reference happy-path proofs", () => {
  const tree = MerkleTree.fromLeafHashes(leaves);
  for (const file of jsonFiles(join(VECTORS, "inclusion"))) {
    const p = JSON.parse(readFileSync(file, "utf8")) as InclusionProbe;
    if (p.wantErr || p.treeSize > leaves.length || p.treeSize === 0) continue;
    if (p.leafHash === null || b64.encode(leaves[p.leafIdx] ?? new Uint8Array()) !== p.leafHash) {
      continue;
    }
    it(`inclusion ${relative(VECTORS, file)}`, () => {
      expect(tree.inclusionProof(p.leafIdx, p.treeSize).map((h) => b64.encode(h))).toEqual(
        p.proof ?? [],
      );
    });
  }
  for (const file of jsonFiles(join(VECTORS, "consistency"))) {
    const p = JSON.parse(readFileSync(file, "utf8")) as ConsistencyProbe;
    if (p.wantErr || p.size2 > leaves.length || p.size1 === 0) continue;
    if (p.root2 !== b64.encode(tree.root(p.size2))) continue;
    it(`consistency ${relative(VECTORS, file)}`, () => {
      expect(tree.consistencyProof(p.size1, p.size2).map((h) => b64.encode(h))).toEqual(
        p.proof ?? [],
      );
    });
  }
});
