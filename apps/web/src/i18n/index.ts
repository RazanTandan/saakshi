import i18next, { type i18n } from "i18next";
import { initReactI18next } from "react-i18next";
import type { Locale } from "../lib/money.ts";
import { en } from "./en.ts";
import { ne } from "./ne.ts";

export const LOCALES: readonly Locale[] = ["en", "ne"];
const STORAGE_KEY = "saakshi.locale";

export function savedLocale(): Locale {
  try {
    return localStorage.getItem(STORAGE_KEY) === "ne" ? "ne" : "en";
  } catch {
    return "en";
  }
}

export function saveLocale(locale: Locale): void {
  try {
    localStorage.setItem(STORAGE_KEY, locale);
  } catch {
    // storage disabled: the choice lasts for this page only
  }
}

/** A fresh i18next instance (one per app; tests make their own). */
export async function createI18n(locale: Locale = savedLocale()): Promise<i18n> {
  const instance = i18next.createInstance();
  await instance.use(initReactI18next).init({
    resources: { en: { translation: en }, ne: { translation: ne } },
    lng: locale,
    fallbackLng: "en",
    interpolation: { escapeValue: false }, // React escapes
    returnNull: false,
  });
  return instance;
}
