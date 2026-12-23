/**
 * Dates are shown in Nepal time (UTC+05:45) in AD, with the Bikram Sambat (BS) date beside
 * them (Spec 06 i18n). BS conversion uses the `bikram-sambat` library (Medic, Apache-2.0),
 * whose month-length table covers BS 1970–2090; outside it only the AD date is shown.
 */
import bs from "bikram-sambat";
import { toDevanagariDigits, type Locale } from "./money.ts";

export const NEPAL_TZ = "Asia/Kathmandu";

/** Standard romanised BS month names; the Devanagari names come from the library. */
const BS_MONTHS_EN = [
  "Baisakh",
  "Jestha",
  "Asar",
  "Shrawan",
  "Bhadra",
  "Ashwin",
  "Kartik",
  "Mangsir",
  "Poush",
  "Magh",
  "Falgun",
  "Chaitra",
];
const BS_MONTHS_NE = [
  "बैशाख",
  "जेठ",
  "असार",
  "साउन",
  "भदौ",
  "असोज",
  "कार्तिक",
  "मंसिर",
  "पौष",
  "माघ",
  "फागुन",
  "चैत",
];

export interface BsDate {
  year: number;
  month: number;
  day: number;
}

/** The AD calendar date in Nepal for an instant, as YYYY-MM-DD. */
export function nepalIsoDate(instant: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: NEPAL_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
  return parts; // en-CA formats as YYYY-MM-DD
}

export function toBs(instant: Date): BsDate | null {
  try {
    return bs.toBik(nepalIsoDate(instant));
  } catch {
    return null; // outside the library's table
  }
}

/** "9 Poush 2083" / "९ पौष २०८३", or null when out of range. */
export function formatBs(instant: Date, locale: Locale): string | null {
  const d = toBs(instant);
  if (d === null) return null;
  const months = locale === "ne" ? BS_MONTHS_NE : BS_MONTHS_EN;
  const text = `${String(d.day)} ${months[d.month - 1] ?? ""} ${String(d.year)}`;
  return locale === "ne" ? toDevanagariDigits(text) : text;
}

/** "24 Dec 2026, 14:05" in Nepal time; Devanagari digits for ne. */
export function formatAd(instant: Date, locale: Locale): string {
  const text = new Intl.DateTimeFormat("en-GB", {
    timeZone: NEPAL_TZ,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
  return locale === "ne" ? toDevanagariDigits(text) : text;
}

/** AD with the BS date in brackets: "24 Dec 2026, 14:05 (9 Poush 2083)". */
export function formatDateTime(value: string | number | Date, locale: Locale): string {
  const instant = value instanceof Date ? value : new Date(value);
  const bsText = formatBs(instant, locale);
  const ad = formatAd(instant, locale);
  return bsText === null ? ad : `${ad} (${bsText})`;
}
