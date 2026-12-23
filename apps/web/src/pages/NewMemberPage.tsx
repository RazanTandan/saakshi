/**
 * J1 member onboarding: the API stores the KYC data encrypted and returns the member card once;
 * this browser then signs PROPOSE {ACCOUNT_OPEN} for a manager to approve.
 */
import { base64 } from "@scure/base";
import { useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { renderSVG } from "uqr";
import { ApiError } from "../lib/api.ts";
import type { NewMemberReply } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { ErrorText, Field } from "../ui/common.tsx";
import { IntentStatus, useIntent } from "../ui/intent.tsx";
import { NeedsSigner } from "../ui/Layout.tsx";

const KYC_TYPES = ["image/jpeg", "image/png", "application/pdf"];
const KYC_MAX_BYTES = 2 * 1024 * 1024;

export function MemberCard({ reply, name }: { reply: NewMemberReply; name: string }) {
  const { t } = useTranslation();
  const qr = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(reply.card.qrPayload))}`;
  return (
    <section className="card member-card" aria-label={t("onboard.cardTitle")}>
      <p className="banner banner-warn no-print" role="alert">
        {t("onboard.cardOnce")}
      </p>
      <div className="printable">
        <h2>
          {t("common.appName")} · {t("onboard.cardTitle")}
        </h2>
        <img src={qr} alt={t("onboard.cardTitle")} width={180} height={180} />
        <p className="card-name">
          {name} · <strong>{reply.memberNo}</strong>
        </p>
        <p>
          {t("onboard.fallback")}:{" "}
          <code data-testid="fallback-code">{reply.card.fallbackCode}</code>
        </p>
        <p className="small">{t("onboard.cardHelp")}</p>
      </div>
      <button
        type="button"
        className="no-print"
        onClick={() => {
          window.print();
        }}
      >
        {t("onboard.print")}
      </button>
    </section>
  );
}

export function NewMemberPage() {
  const { t } = useTranslation();
  const { api } = useSession();
  const intent = useIntent();
  const [form, setForm] = useState({ fullName: "", nid: "", phone: "", address: "", dob: "" });
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [created, setCreated] = useState<NewMemberReply | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
  };

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setError(null);
    if (file === null) {
      setFileError(t("onboard.kycMissing"));
      return;
    }
    if (!KYC_TYPES.includes(file.type)) {
      setFileError(t("onboard.kycType"));
      return;
    }
    if (file.size > KYC_MAX_BYTES) {
      setFileError(t("onboard.kycTooLarge"));
      return;
    }
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const optional = Object.fromEntries(
        (["phone", "address", "dob"] as const)
          .filter((k) => form[k].trim() !== "")
          .map((k) => [k, form[k].trim()]),
      );
      const reply = await api.post<NewMemberReply>("/v1/members", {
        fullName: form.fullName,
        nid: form.nid,
        ...optional,
        kyc: { mime: file.type, dataBase64: base64.encode(bytes) },
      });
      setCreated(reply);
      await intent.run("PROPOSE", {
        action: {
          type: "ACCOUNT_OPEN",
          accountRef: reply.accountRef,
          kycDocHash: reply.kycDocHash,
        },
      });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (created !== null) {
    return (
      <main className="page">
        <h1>{t("onboard.title")}</h1>
        <MemberCard reply={created} name={form.fullName} />
        <IntentStatus state={intent.state} />
        {intent.state.phase === "done" && intent.state.outcome.status === "committed" && (
          <p>{t("onboard.proposed")}</p>
        )}
      </main>
    );
  }

  const duplicate = error instanceof ApiError && error.status === 409;
  return (
    <main className="page narrow">
      <h1>{t("onboard.title")}</h1>
      <NeedsSigner>
        <form className="card" onSubmit={(e) => void submit(e)}>
          <Field label={t("onboard.fullName")}>
            <input
              name="fullName"
              required
              maxLength={120}
              value={form.fullName}
              onChange={set("fullName")}
            />
          </Field>
          <Field label={t("onboard.nid")}>
            <input
              name="nid"
              required
              pattern="[0-9A-Za-z\- ]{5,30}"
              value={form.nid}
              onChange={set("nid")}
            />
          </Field>
          <Field label={`${t("onboard.phone")} (${t("common.optional")})`}>
            <input name="phone" type="tel" value={form.phone} onChange={set("phone")} />
          </Field>
          <Field label={`${t("onboard.address")} (${t("common.optional")})`}>
            <input name="address" maxLength={200} value={form.address} onChange={set("address")} />
          </Field>
          <Field label={`${t("onboard.dob")} (${t("common.optional")})`}>
            <input name="dob" type="date" value={form.dob} onChange={set("dob")} />
          </Field>
          <Field label={t("onboard.kyc")}>
            <input
              name="kyc"
              type="file"
              aria-required="true"
              accept={KYC_TYPES.join(",")}
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                setFileError(null);
              }}
            />
          </Field>
          {fileError !== null && (
            <p className="error" role="alert">
              {fileError}
            </p>
          )}
          {duplicate ? (
            <p className="error" role="alert">
              {t("onboard.duplicate")}
            </p>
          ) : (
            <ErrorText error={error} />
          )}
          <button type="submit" className="primary" disabled={busy}>
            {busy ? t("onboard.proposing") : t("onboard.submit")}
          </button>
        </form>
      </NeedsSigner>
    </main>
  );
}
