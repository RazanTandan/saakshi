import { useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api.ts";
import { useSession } from "../session.tsx";
import { ErrorText, Field } from "../ui/common.tsx";
import { LanguageSwitch } from "../ui/format.tsx";

export function LoginPage() {
  const { t } = useTranslation();
  const { login, expired } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, password);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  let message: string | null = null;
  if (error instanceof ApiError && error.status === 401) message = t("login.wrong");
  if (error instanceof ApiError && error.status === 429) {
    const seconds = Number(error.body["retryAfter"] ?? 60);
    message = t("login.rateLimited", { seconds });
  }

  return (
    <main className="auth">
      <div className="auth-card">
        <div className="auth-top">
          <div>
            <h1>{t("common.appName")}</h1>
            <p className="muted">{t("common.tagline")}</p>
          </div>
          <LanguageSwitch />
        </div>
        {expired && (
          <p className="banner banner-warn" role="status">
            {t("banner.sessionExpired")}
          </p>
        )}
        <form onSubmit={(e) => void submit(e)}>
          <h2>{t("login.title")}</h2>
          <Field label={t("login.username")}>
            <input
              name="username"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
              }}
            />
          </Field>
          <Field label={t("login.password")}>
            <input
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </Field>
          {message !== null ? (
            <p className="error" role="alert">
              {message}
            </p>
          ) : (
            <ErrorText error={error} />
          )}
          <button type="submit" className="primary" disabled={busy}>
            {t("login.submit")}
          </button>
        </form>
        <p className="muted small">{t("common.synthetic")}</p>
      </div>
    </main>
  );
}
