/** Pieces shared by the staff pages. The stateless ones live in format.tsx. */
import { useTranslation } from "react-i18next";
import { ApiError, OfflineError } from "../lib/api.ts";
import { BadKeyFileError, WrongPasswordError } from "../lib/keystore.ts";
import { KeyMismatchError } from "../session.tsx";

export {
  DateTime,
  Field,
  LanguageSwitch,
  Loading,
  Money,
  Num,
  shortRef,
  useLocale,
} from "./format.tsx";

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
