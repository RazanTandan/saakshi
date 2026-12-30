/**
 * J6 loan disbursement, proposed by a MANAGER or a BOARD member, and J7 repayment. The flags are
 * previewed with the rules' own `loanFlags`; the ledger computes them again, and its answer is the
 * one that counts. RELATED_PARTY rests on the cooperative's declarations, which the rules cannot
 * see: the form turns it on whenever the member has one, and binds the record by its hash.
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { zPolicy } from "@saakshi/shared";
import { loanFlags } from "@saakshi/rules";
import { fileSha256Hex, jsonSha256Hex } from "../lib/hash.ts";
import { parseRupees } from "../lib/money.ts";
import { ulid } from "../lib/signer.ts";
import type { AccountView, LoanView, MemberDetail } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { ErrorText, Field, Loading, Money, shortRef } from "../ui/common.tsx";
import { IntentStatus, isCommitted, useIntent } from "../ui/intent.tsx";
import { NeedsSigner } from "../ui/Layout.tsx";
import { AmountField } from "./CashPages.tsx";

export const PURPOSES = ["AGRICULTURE", "BUSINESS", "EDUCATION", "HOUSING", "OTHER"] as const;

export function outstandingOf(loans: LoanView[]): bigint {
  return loans.reduce((sum, l) => sum + BigInt(l.outstanding), 0n);
}

export function NewLoanPage() {
  const { t } = useTranslation();
  const { api, network } = useSession();
  const [params] = useSearchParams();
  const memberId = params.get("member") ?? "";
  const member = useQuery({
    queryKey: ["member", memberId],
    queryFn: () => api.get<MemberDetail>(`/v1/members/${encodeURIComponent(memberId)}`),
    enabled: memberId !== "",
  });
  const accountRef = member.data?.accountRef ?? "";
  const account = useQuery({
    queryKey: ["account", accountRef],
    queryFn: () => api.get<AccountView>(`/v1/accounts/${encodeURIComponent(accountRef)}`),
    enabled: accountRef !== "",
  });
  const [amountText, setAmountText] = useState("");
  const [purpose, setPurpose] = useState<string>(PURPOSES[0]);
  const [ticked, setTicked] = useState(false);
  const [collateral, setCollateral] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const intent = useIntent();
  const policy = useMemo(
    () => (network === null ? null : zPolicy.parse(network.policy)),
    [network],
  );

  if (memberId === "") return <p className="banner banner-info">{t("loan.pickMember")}</p>;
  if (member.isPending || account.isPending) return <Loading />;
  if (member.error !== null) return <ErrorText error={member.error} />;
  if (account.error !== null) return <ErrorText error={account.error} />;
  const m = member.data;
  const declared = m.relatedParties.length > 0;
  const relatedParty = declared || ticked;
  const outstanding = outstandingOf(account.data.loans);
  const paisa = parseRupees(amountText);
  const flags =
    paisa === null || policy === null
      ? []
      : loanFlags(policy, { amountPaisa: paisa, relatedParty }, outstanding);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setTouched(true);
    if (paisa === null || collateral === null) return;
    await intent.run("PROPOSE", {
      action: {
        type: "LOAN_DISBURSE",
        loanId: ulid(),
        borrowerAccountRef: m.accountRef,
        amountPaisa: paisa.toString(),
        relatedParty,
        ...(declared ? { relatedPartyDeclHash: jsonSha256Hex(m.relatedParties) } : {}),
        collateralDocHash: await fileSha256Hex(collateral),
        purposeCode: purpose,
      },
    });
  }

  const done = intent.state.phase === "pending" || intent.state.phase === "done";
  return (
    <main className="page narrow">
      <h1>{t("loan.title")}</h1>
      <p>
        {m.memberNo} · {m.fullName} · <code>{shortRef(m.accountRef)}</code>
      </p>
      <p className="small">
        {t("loan.outstanding")}: <Money paisa={outstanding} />
      </p>
      {done ? (
        <>
          <IntentStatus state={intent.state} />
          {isCommitted(intent.state) && <p>{t("loan.proposed")}</p>}
          <Link to="/proposals?status=open">{t("proposals.all")}</Link>
        </>
      ) : (
        <NeedsSigner>
          <form className="card" onSubmit={(e) => void submit(e)}>
            <AmountField
              value={amountText}
              onChange={setAmountText}
              invalid={touched && paisa === null}
            />
            <Field label={t("loan.purpose")}>
              <select
                name="purpose"
                value={purpose}
                onChange={(e) => {
                  setPurpose(e.target.value);
                }}
              >
                {PURPOSES.map((p) => (
                  <option key={p} value={p}>
                    {t(`loan.purposes.${p}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t("loan.collateral")}>
              <input
                type="file"
                name="collateral"
                aria-invalid={touched && collateral === null}
                onChange={(e) => {
                  setCollateral(e.target.files?.[0] ?? null);
                }}
              />
            </Field>
            {touched && collateral === null && (
              <p className="error" role="alert">
                {t("loan.collateralMissing")}
              </p>
            )}
            <label className="check">
              <input
                type="checkbox"
                name="relatedParty"
                checked={relatedParty}
                disabled={declared}
                onChange={(e) => {
                  setTicked(e.target.checked);
                }}
              />{" "}
              {t("loan.relatedParty")}
            </label>
            {declared && (
              <p className="small">{t("loan.declared", { count: m.relatedParties.length })}</p>
            )}
            <div data-testid="loan-flags" aria-live="polite">
              {flags.length === 0 ? (
                <p className="banner banner-info">{t("loan.unflagged")}</p>
              ) : (
                <p className="banner banner-warn">
                  {flags.map((f) => (
                    <span key={f} className="flag">
                      {t(`proposals.flag.${f}`)}
                    </span>
                  ))}{" "}
                  {t("loan.flagged")}
                </p>
              )}
            </div>
            <IntentStatus state={intent.state} />
            <button type="submit" className="primary" disabled={intent.busy}>
              {t("loan.submit")}
            </button>
          </form>
        </NeedsSigner>
      )}
    </main>
  );
}

/** One loan with its repayment form (TELLER, MANAGER). Cash goes to the branch vault. */
export function LoanRow({ loan, canRepay }: { loan: LoanView; canRepay: boolean }) {
  const { t } = useTranslation();
  const [amountText, setAmountText] = useState("");
  const [source, setSource] = useState<"CASH" | "ACCOUNT">("CASH");
  const [touched, setTouched] = useState(false);
  const intent = useIntent();
  const paisa = parseRupees(amountText);
  const open = BigInt(loan.outstanding) > 0n;

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setTouched(true);
    if (paisa === null) return;
    const outcome = await intent.run("LOAN_REPAYMENT", {
      loanId: loan.loanId,
      amountPaisa: paisa.toString(),
      source,
    });
    if (outcome?.status === "committed") {
      setAmountText("");
      setTouched(false);
    }
  }

  return (
    <li className="card" aria-label={t("loan.one", { id: shortRef(loan.loanId) })}>
      <p className="small muted">
        <code>{shortRef(loan.loanId)}</code>
      </p>
      <dl className="details">
        <div>
          <dt>{t("loan.outstanding")}</dt>
          <dd data-testid="loan-outstanding">
            <Money paisa={loan.outstanding} />
          </dd>
        </div>
        <div>
          <dt>{t("loan.principal")}</dt>
          <dd>
            <Money paisa={loan.principal} />
          </dd>
        </div>
      </dl>
      {canRepay && open && (
        <NeedsSigner>
          <form className="row repay" onSubmit={(e) => void submit(e)}>
            <AmountField
              value={amountText}
              onChange={setAmountText}
              invalid={touched && paisa === null}
            />
            <Field label={t("loan.source")}>
              <select
                name="source"
                value={source}
                onChange={(e) => {
                  setSource(e.target.value === "ACCOUNT" ? "ACCOUNT" : "CASH");
                }}
              >
                <option value="CASH">{t("loan.sources.CASH")}</option>
                <option value="ACCOUNT">{t("loan.sources.ACCOUNT")}</option>
              </select>
            </Field>
            <button type="submit" disabled={intent.busy}>
              {t("loan.repay")}
            </button>
          </form>
          <IntentStatus state={intent.state} />
        </NeedsSigner>
      )}
    </li>
  );
}
