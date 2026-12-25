/**
 * Getting a usable signing key into this browser: unlock the stored one, import a key file,
 * or create a new key and send its public half for enrolment (Spec 01 J11).
 */
import { useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { BadKeyFileError } from "../lib/keystore.ts";
import { useSession } from "../session.tsx";
import { ErrorText, Field } from "../ui/common.tsx";

function PasswordForm({
  title,
  hint,
  button,
  withFile,
  onSubmit,
}: {
  title: string;
  hint: string;
  button: string;
  withFile?: boolean;
  onSubmit: (password: string, fileText: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setError(null);
    if (withFile === true && file === null) {
      setError(new BadKeyFileError());
      return;
    }
    setBusy(true);
    try {
      await onSubmit(password, file === null ? null : await file.text());
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card" onSubmit={(e) => void submit(e)}>
      <h2>{title}</h2>
      <p className="muted">{hint}</p>
      {withFile === true && (
        <Field label={t("key.importTitle")}>
          <input
            type="file"
            name="keyfile"
            accept="application/json,.json"
            aria-required="true"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
            }}
          />
        </Field>
      )}
      <Field label={t("login.password")}>
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
          }}
        />
      </Field>
      <ErrorText error={error} />
      <button type="submit" className="primary" disabled={busy}>
        {button}
      </button>
    </form>
  );
}

export function KeyPage({ onSkip }: { onSkip?: () => void }) {
  const { t } = useTranslation();
  const { me, storedKey, unlock, importKey, enrolNewKey, forgetKey, demo, demoLogin } =
    useSession();
  const [demoError, setDemoError] = useState<unknown>(null);
  if (me === null) return null;
  const storedMatches = storedKey?.publicKey === me.publicKey;

  return (
    <main className="page narrow">
      <h1>{t("key.title")}</h1>
      <p>{t("key.why")}</p>
      {me.keyStatus === "PENDING" && (
        <p className="banner banner-info" role="status">
          {t("key.pending")}
        </p>
      )}
      {me.keyStatus === "NONE" && <p className="banner banner-info">{t("key.noKey")}</p>}

      {demo !== null && me.keyStatus === "ACTIVE" && (
        <section className="card">
          <p className="small">{t("demo.useKeyHint")}</p>
          <ErrorText error={demoError} />
          <button
            type="button"
            className="primary"
            onClick={() => {
              setDemoError(null);
              demoLogin(me.personId).catch(setDemoError);
            }}
          >
            {t("demo.useKey", { name: me.displayName })}
          </button>
        </section>
      )}

      {storedMatches && (
        <PasswordForm
          title={t("key.unlockTitle")}
          hint={t("key.unlockHint")}
          button={t("key.unlock")}
          onSubmit={(password) => unlock(password)}
        />
      )}

      {me.keyStatus === "ACTIVE" && !storedMatches && (
        <PasswordForm
          title={t("key.importTitle")}
          hint={t("key.importHint")}
          button={t("key.importButton")}
          withFile
          onSubmit={(password, fileText) => importKey(fileText ?? "", password)}
        />
      )}

      {me.keyStatus === "NONE" && (
        <PasswordForm
          title={t("key.generateTitle")}
          hint={t("key.generateHint")}
          button={t("key.generateButton")}
          onSubmit={(password) => enrolNewKey(password)}
        />
      )}

      <div className="row">
        {storedKey !== null && (
          <button type="button" onClick={() => void forgetKey()}>
            {t("key.forget")}
          </button>
        )}
        {onSkip !== undefined && (
          <button type="button" onClick={onSkip}>
            {t("common.back")}
          </button>
        )}
      </div>
    </main>
  );
}
