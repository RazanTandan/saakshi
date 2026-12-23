/**
 * RFC 9162 §2.1 Merkle tree: hashing, inclusion proofs and consistency proofs.
 *
 * Integer note: tree sizes and indices are plain `number`s (safe integers, < 2^53).
 * We deliberately avoid JavaScript bitwise operators, which truncate to 32 bits,
 * and use arithmetic helpers instead.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesEqual, type Hash, HASH_SIZE, isHash } from "./bytes.ts";

const LEAF_PREFIX = 0x00;
const NODE_PREFIX = 0x01;

/** MTH({}) = SHA-256 of the empty string. */
export const EMPTY_ROOT: Hash = sha256(new Uint8Array(0));

/** MTH({d}) = SHA-256(0x00 || d). The 0x00/0x01 prefixes prevent leaf/node confusion. */
export function leafHash(data: Uint8Array): Hash {
  const buf = new Uint8Array(1 + data.length);
  buf[0] = LEAF_PREFIX;
  buf.set(data, 1);
  return sha256(buf);
}

/** SHA-256(0x01 || left || right). */
export function nodeHash(left: Hash, right: Hash): Hash {
  const buf = new Uint8Array(1 + 2 * HASH_SIZE);
  buf[0] = NODE_PREFIX;
  buf.set(left, 1);
  buf.set(right, 1 + HASH_SIZE);
  return sha256(buf);
}

// ---------------------------------------------------------------- integer helpers

function assertSize(name: string, n: number): void {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${n}`);
  }
}

/** Checked array access: an internal invariant violation throws instead of yielding undefined. */
function at<T>(arr: readonly T[] | undefined, i: number): T {
  const v = arr?.[i];
  if (v === undefined) throw new Error(`internal: index ${i} out of bounds`);
  return v;
}

const isOdd = (n: number): boolean => n % 2 === 1;
const half = (n: number): number => Math.floor(n / 2);

function isPowerOfTwo(n: number): boolean {
  if (n < 1) return false;
  while (n % 2 === 0) n /= 2;
  return n === 1;
}

/** The largest power of two strictly less than n (n >= 2). Called `k` in RFC 9162. */
export function splitPoint(n: number): number {
  if (n < 2) throw new RangeError(`splitPoint requires n >= 2, got ${n}`);
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

// ---------------------------------------------------------------- reference root

/**
 * Straightforward recursive MTH over a list of leaf hashes, exactly as written in RFC 9162.
 * O(n) per call. Used as a test oracle and for small in-memory lists.
 */
export function computeRoot(leafHashes: readonly Hash[]): Hash {
  return mth(leafHashes, 0, leafHashes.length);
}

function mth(leaves: readonly Hash[], start: number, end: number): Hash {
  const n = end - start;
  if (n === 0) return EMPTY_ROOT;
  if (n === 1) return at(leaves, start);
  const k = splitPoint(n);
  return nodeHash(mth(leaves, start, start + k), mth(leaves, start + k, end));
}

// ---------------------------------------------------------------- incremental tree

/**
 * Append-only Merkle tree with O(log n) roots and proofs at any past size.
 *
 * `levels[h][i]` caches the root of the perfect subtree of 2^h leaves starting at leaf i·2^h.
 * A cached node never changes once created, so roots and proofs for older tree sizes stay valid.
 * Key fact used below: in RFC 9162's recursion every left child is a perfect, aligned subtree,
 * so it is always a single cache lookup.
 */
export class MerkleTree {
  private readonly levels: Hash[][] = [[]];

  /** Builds a tree from existing leaf hashes (e.g. loaded from the database at boot). */
  static fromLeafHashes(leafHashes: Iterable<Hash>): MerkleTree {
    const tree = new MerkleTree();
    for (const h of leafHashes) tree.append(h);
    return tree;
  }

  get size(): number {
    return at(this.levels, 0).length;
  }

  /** Appends a leaf hash (already computed with {@link leafHash}) and returns its index. */
  append(leaf: Hash): number {
    if (!isHash(leaf)) throw new TypeError("leaf must be a 32-byte hash");
    const index = this.size;
    at(this.levels, 0).push(leaf);
    // Complete every perfect subtree that this leaf finishes.
    let h = 0;
    let i = index;
    while (isOdd(i)) {
      const level = at(this.levels, h);
      const parent = nodeHash(at(level, i - 1), at(level, i));
      if (this.levels.length === h + 1) this.levels.push([]);
      at(this.levels, h + 1).push(parent);
      h += 1;
      i = half(i);
    }
    return index;
  }

  leafHashAt(index: number): Hash {
    this.assertIndex(index, this.size);
    return at(at(this.levels, 0), index);
  }

  /** Root hash of the tree at `size` (defaults to the current size). */
  root(size: number = this.size): Hash {
    this.assertTreeSize(size);
    return size === 0 ? EMPTY_ROOT : this.subtreeRoot(0, size);
  }

  /** RFC 9162 §2.1.3.1 PATH(m, D[n]): audit path for leaf `index` in the tree of `size`. */
  inclusionProof(index: number, size: number = this.size): Hash[] {
    this.assertTreeSize(size);
    this.assertIndex(index, size);
    return this.path(index, 0, size);
  }

  /** RFC 9162 §2.1.4.1 PROOF(m, D[n]): proves the tree of `second` extends the tree of `first`. */
  consistencyProof(first: number, second: number = this.size): Hash[] {
    this.assertTreeSize(second);
    assertSize("first", first);
    if (first > second) throw new RangeError(`first (${first}) > second (${second})`);
    if (first === 0 || first === second) return [];
    return this.subproof(first, 0, second, true);
  }

  private path(m: number, start: number, end: number): Hash[] {
    const n = end - start;
    if (n === 1) return [];
    const k = splitPoint(n);
    if (m < k) {
      const proof = this.path(m, start, start + k);
      proof.push(this.subtreeRoot(start + k, end));
      return proof;
    }
    const proof = this.path(m - k, start + k, end);
    proof.push(this.subtreeRoot(start, start + k));
    return proof;
  }

  private subproof(m: number, start: number, end: number, isOriginal: boolean): Hash[] {
    const n = end - start;
    if (m === n) return isOriginal ? [] : [this.subtreeRoot(start, end)];
    const k = splitPoint(n);
    if (m <= k) {
      const proof = this.subproof(m, start, start + k, isOriginal);
      proof.push(this.subtreeRoot(start + k, end));
      return proof;
    }
    const proof = this.subproof(m - k, start + k, end, false);
    proof.push(this.subtreeRoot(start, start + k));
    return proof;
  }

  /** MTH(D[start:end]) where `start` is aligned to every split below it (always true in RFC 9162's recursion). */
  private subtreeRoot(start: number, end: number): Hash {
    const n = end - start;
    if (isPowerOfTwo(n)) {
      let h = 0;
      while (2 ** h < n) h += 1;
      const cached = this.levels[h]?.[start / n];
      if (cached === undefined) throw new Error(`internal: missing subtree [${start}, ${end})`);
      return cached;
    }
    const k = splitPoint(n);
    return nodeHash(this.subtreeRoot(start, start + k), this.subtreeRoot(start + k, end));
  }

  private assertTreeSize(size: number): void {
    assertSize("size", size);
    if (size > this.size) throw new RangeError(`size ${size} exceeds tree size ${this.size}`);
  }

  private assertIndex(index: number, size: number): void {
    assertSize("index", index);
    if (index >= size) throw new RangeError(`index ${index} out of range for size ${size}`);
  }
}

// ---------------------------------------------------------------- verification

function allHashes(proof: readonly Uint8Array[]): boolean {
  return proof.every(isHash);
}

/**
 * RFC 9162 §2.1.3.2: verifies that `leaf` is at `index` in the tree of `size` with root `root`.
 * Returns false (never throws) for any malformed or invalid input.
 */
export function verifyInclusion(
  leaf: Uint8Array,
  index: number,
  size: number,
  proof: readonly Uint8Array[],
  root: Uint8Array,
): boolean {
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(size) || index < 0) return false;
  if (index >= size) return false;
  if (!isHash(leaf) || !isHash(root) || !allHashes(proof)) return false;

  let fn = index;
  let sn = size - 1;
  let r: Hash = leaf;
  for (const p of proof) {
    if (sn === 0) return false;
    if (isOdd(fn) || fn === sn) {
      r = nodeHash(p, r);
      if (!isOdd(fn)) {
        while (!isOdd(fn) && fn !== 0) {
          fn = half(fn);
          sn = half(sn);
        }
      }
    } else {
      r = nodeHash(r, p);
    }
    fn = half(fn);
    sn = half(sn);
  }
  return sn === 0 && bytesEqual(r, root);
}

/**
 * RFC 9162 §2.1.4.2: verifies that the tree of `second` (root `secondRoot`) is an
 * append-only extension of the tree of `first` (root `firstRoot`).
 *
 * Policy (matches transparency-dev/merkle):
 *  - first === 0 is rejected. Consistency with the empty tree proves nothing; callers handle it explicitly.
 *  - first === second requires an empty proof and equal roots.
 * All hashes must be exactly 32 bytes. Returns false (never throws) on any invalid input.
 */
export function verifyConsistency(
  first: number,
  second: number,
  proof: readonly Uint8Array[],
  firstRoot: Uint8Array,
  secondRoot: Uint8Array,
): boolean {
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(second)) return false;
  if (first < 1 || first > second) return false;
  if (!isHash(firstRoot) || !isHash(secondRoot) || !allHashes(proof)) return false;

  if (first === second) return proof.length === 0 && bytesEqual(firstRoot, secondRoot);
  if (proof.length === 0) return false;

  const path: Uint8Array[] = isPowerOfTwo(first) ? [firstRoot, ...proof] : [...proof];
  let fn = first - 1;
  let sn = second - 1;
  while (isOdd(fn)) {
    fn = half(fn);
    sn = half(sn);
  }
  let fr: Hash = at(path, 0);
  let sr: Hash = at(path, 0);
  for (const c of path.slice(1)) {
    if (sn === 0) return false;
    if (isOdd(fn) || fn === sn) {
      fr = nodeHash(c, fr);
      sr = nodeHash(c, sr);
      if (!isOdd(fn)) {
        while (!isOdd(fn) && fn !== 0) {
          fn = half(fn);
          sn = half(sn);
        }
      }
    } else {
      sr = nodeHash(sr, c);
    }
    fn = half(fn);
    sn = half(sn);
  }
  return sn === 0 && bytesEqual(fr, firstRoot) && bytesEqual(sr, secondRoot);
}
