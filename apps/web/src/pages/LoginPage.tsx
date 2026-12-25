import { useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../lib/api.ts";
import type { DemoInfo } from "../lib/demo.ts";
import { useSession } from "../session.tsx";
import { ErrorText, Field } from "../ui/common.tsx";
import { DemoBanner } from "../ui/DemoBanner.tsx";
import { LanguageSwitch } from "../ui/format.tsx";

/** The public demo: sign in as a persona instead of with a password (ADR-0017). */
function DemoPicker({ demo }: { demo: DemoInfo }) {
  const { t } = useTranslation();
  const { demoLogin } = useSession();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const staff = demo.personas.filter((p) => p.orgId === "COOP");
  const oversight = demo.personas.filter((p) => p.orgId !== "COOP");

  async function signIn(personId: string) {
    setBusy(true);
    setError(null);
    try {
      await demoLogin(personId);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  const label = (p: { displayName: string; role: string }) =>
    `${p.displayName} (${t(`role.${p.role}`)})`;
  return (
    <section aria-labelledby="demo-title">
      <h2 id="demo-title">{t("demo.title")}</h2>
      <p>{t("demo.intro")}</p>
      {error instanceof ApiError && error.status === 409 ? (
        <p className="error" role="alert">
          {t("demo.keyGone")}
        </p>
      ) : (
        <ErrorText error={error} />
      )}
      <h3>{t("demo.staffHeading")}</h3>
      <ul className="personas">
        {staff.map((p) => (
          <li key={p.personId}>
            <button
              type="button"
              className="button"
              disabled={busy}
              aria-label={t("demo.signInAs", { name: label(p) })}
              onClick={() => void signIn(p.personId)}
            >
              {label(p)}
            </button>
          </li>
        ))}
      </ul>
      <h3>{t("demo.oversightHeading")}</h3>
      <p className="muted small">{t("demo.oversightHint")}</p>
      <ul className="personas">
        {oversight.map((p) => (
          <li key={p.personId}>
            <a
              className="button"
              href={`${p.app}?persona=${encodeURIComponent(p.personId)}`}
              aria-label={t("demo.openAs", { name: label(p) })}
            >
              {label(p)}
            </a>
          </li>
        ))}
      </ul>
      <h3>{t("demo.portalHeading")}</h3>
      <p className="muted small">{t("demo.portalHint")}</p>
      <ul className="demo-codes">
        {demo.cards.map((c) => (
          <li key={c.fallbackCode}>
            {t("demo.cardOf", { name: c.fullName })}: <code>{c.fallbackCode}</code>
          </li>
        ))}
      </ul>
      <a className="button" href="/w/regulator/portal/">
        {t("demo.portalLink")}
      </a>
    </section>
  );
}

export function LoginPage() {
  const { t } = useTranslation();
  const { login, expired, demo } = useSession();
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
        <DemoBanner demo={demo} />
        {expired && (
          <p className="banner banner-warn" role="status">
            {t("banner.sessionExpired")}
          </p>
        )}
        {demo !== null ? (
          <DemoPicker demo={demo} />
        ) : (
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
        )}
        <p className="muted small">{t("common.synthetic")}</p>
      </div>
    </main>
  );
}
