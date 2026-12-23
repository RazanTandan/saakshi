/** Small presentational pieces shared by the pages. */
import { cloneElement, useId, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, OfflineError } from "../lib/api.ts";
import { formatDateTime } from "../lib/dates.ts";
import { BadKeyFileError, WrongPasswordError } from "../lib/keystore.ts";
import { formatPaisa, toDevanagariDigits, type Locale } from "../lib/money.ts";
import { KeyMismatchError } from "../session.tsx";

export function useLocale(): Locale {
  const { i18n } = useTranslation();
  return i18n.language === "ne" ? "ne" : "en";
}

export function Money({ paisa }: { paisa: string | bigint }) {
  return <span className="money">{formatPaisa(paisa, useLocale())}</span>;
}

export function DateTime({ value }: { value: string | number }) {
  return <time dateTime={new Date(value).toISOString()}>{formatDateTime(value, useLocale())}</time>;
}

/** Numbers in running text follow the language (Devanagari digits in Nepali). */
export function Num({ value }: { value: number }) {
  const locale = useLocale();
  return <>{locale === "ne" ? toDevanagariDigits(String(value)) : String(value)}</>;
}

/** A human message for any error the app can meet. */
export function useErrorText(): (err: unknown) => string {
  const { t, i18n } = useTranslation();
  return (err: unknown) => {
    if (err instanceof OfflineError) return t("banner.offline");
    if (err instanceof WrongPasswordError) return t("key.wrongPassword");
    if (err instanceof BadKeyFileError) return t("key.badFile");
    if (err instanceof KeyMismatchError) {
      return t("key.mismatch", { found: err.found, expected: err.expected });
    }
    if (err instanceof ApiError) {
      const key = `rejection.${err.code}`;
      if (i18n.exists(key)) return t(key);
      return t("common.unknownError", { message: err.detail ?? err.code });
    }
    return t("common.unknownError", { message: err instanceof Error ? err.message : String(err) });
  };
}

export function ErrorText({ error }: { error: unknown }) {
  const text = useErrorText();
  if (error === null || error === undefined) return null;
  return (
    <p className="error" role="alert">
      {text(error)}
    </p>
  );
}

/**
 * A labelled form control. The hint is linked with aria-describedby, so the control's
 * accessible name is the label alone and screen readers read the hint after it.
 */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactElement<{ id?: string; "aria-describedby"?: string }>;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const control = cloneElement(children, {
    id,
    ...(hint === undefined ? {} : { "aria-describedby": hintId }),
  });
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      {control}
      {hint !== undefined && (
        <span className="field-hint" id={hintId}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function Loading() {
  const { t } = useTranslation();
  return (
    <p className="muted" role="status">
      {t("common.loading")}
    </p>
  );
}

/** Short form of a 43-character account reference for display. */
export function shortRef(ref: string): string {
  return `${ref.slice(0, 6)}…${ref.slice(-4)}`;
}
