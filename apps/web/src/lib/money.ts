/**
 * Money is bigint paisa everywhere (Spec 05: decimal strings on the wire). These helpers never
 * use floating point: Rs 1,00,000.00 is 10_000_000n paisa, formatted with Nepali/Indian lakh
 * grouping (the last three digits, then pairs).
 */
export type Locale = "en" | "ne";

const DEVANAGARI = "०१२३४५६७८९";

export function toDevanagariDigits(text: string): string {
  return text.replace(/[0-9]/g, (d) => DEVANAGARI.charAt(Number(d)));
}

export function fromDevanagariDigits(text: string): string {
  return text.replace(/[०-९]/g, (d) => String(DEVANAGARI.indexOf(d)));
}

/** 1234567 → "12,34,567". */
export function groupLakh(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  let rest = digits.slice(0, -3);
  const pairs: string[] = [];
  while (rest.length > 2) {
    pairs.unshift(rest.slice(-2));
    rest = rest.slice(0, -2);
  }
  if (rest.length > 0) pairs.unshift(rest);
  return `${pairs.join(",")},${last3}`;
}

/** "10000000" or 10000000n paisa → "Rs 1,00,000.00" (en) or "रु १,००,०००.००" (ne). */
export function formatPaisa(paisa: string | bigint, locale: Locale = "en"): string {
  const value = typeof paisa === "bigint" ? paisa : BigInt(paisa);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const rupees = groupLakh((abs / 100n).toString());
  const fraction = (abs % 100n).toString().padStart(2, "0");
  const number = `${negative ? "-" : ""}${rupees}.${fraction}`;
  return locale === "ne" ? `रु ${toDevanagariDigits(number)}` : `Rs ${number}`;
}

/** The ledger accepts at most 18 digits of paisa (Spec 02, `zAmount`). */
export const MAX_PAISA_EXCLUSIVE = 10n ** 18n;

/**
 * Parses what a teller types ("25000", "1,00,000.50", "२५०००") into paisa. Returns null for
 * anything that is not a positive amount (or zero, with `allowZero`: a cash count may find an
 * empty vault) with at most two decimals, within the ledger's limit,
 * so the caller can show a validation message instead of guessing.
 */
export function parseRupees(input: string, opts: { allowZero?: boolean } = {}): bigint | null {
  const text = fromDevanagariDigits(input.trim()).replaceAll(",", "");
  const m = /^(\d{1,16})(?:\.(\d{1,2}))?$/.exec(text);
  if (m === null) return null;
  const paisa = BigInt(m[1] ?? "0") * 100n + BigInt((m[2] ?? "").padEnd(2, "0"));
  const min = opts.allowZero === true ? 0n : 1n;
  return paisa >= min && paisa < MAX_PAISA_EXCLUSIVE ? paisa : null;
}
