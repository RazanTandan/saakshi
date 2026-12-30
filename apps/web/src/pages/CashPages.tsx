/**
 * J2 deposit, J3–J5 withdrawal and J10 cash count. Cash moves only after the entry is witnessed: the pay-out
 * button stays disabled until the withdrawal is committed (Spec 01 J3).
 */
import { useQuery } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useSearchParams } from "react-router";
import { formatPaisa, parseRupees } from "../lib/money.ts";
import { isDirect, leftToday, withdrawalTier } from "../lib/policy.ts";
import type { DirectToday } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { AccountPicker } from "../ui/AccountPicker.tsx";
import { DateTime, Field, Money, useLocale } from "../ui/common.tsx";
import { IntentStatus, isCommitted, useIntent } from "../ui/intent.tsx";
import { NeedsSigner } from "../ui/Layout.tsx";

function useCashForm() {
  const [params] = useSearchParams();
  const [accountRef, setAccountRef] = useState(params.get("account") ?? "");
  const [amountText, setAmountText] = useState("");
  const [touched, setTouched] = useState(false);
  const [submittedAt, setSubmittedAt] = useState(0);
  const paisa = parseRupees(amountText);
  return {
    accountRef,
    setAccountRef,
    amountText,
    setAmountText,
    paisa,
    touched,
    setTouched,
    submittedAt,
    setSubmittedAt,
  };
}

export function AmountField({
  value,
  onChange,
  invalid,
}: {
  value: string;
  onChange: (v: string) => void;
  invalid: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      <Field label={t("money.amount")}>
        <input
          name="amount"
          inputMode="decimal"
          required
          value={value}
          aria-invalid={invalid}
          onChange={(e) => {
            onChange(e.target.value);
          }}
        />
      </Field>
      {invalid && (
        <p className="error" role="alert">
          {t("money.invalid")}
        </p>
      )}
    </>
  );
}

function Receipt({
  title,
  accountRef,
  paisa,
  at,
}: {
  title: string;
  accountRef: string;
  paisa: bigint;
  at: number;
}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  return (
    <section className="card receipt" aria-label={title}>
      <h2>{title}</h2>
      <p className="big">
        <Money paisa={paisa} />
      </p>
      <p className="small">
        <code>{accountRef}</code>
      </p>
      <p className="small muted">
        <DateTime value={at} />
      </p>
      <div className="row no-print">
        <Link to={`/accounts/${accountRef}`}>{t("account.title")}</Link>
        <Link to={pathname} className="button">
          {t("common.again")}
        </Link>
      </div>
    </section>
  );
}

export function DepositPage() {
  const { t } = useTranslation();
  const f = useCashForm();
  const intent = useIntent();

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    f.setTouched(true);
    if (f.paisa === null || f.accountRef === "") return;
    f.setSubmittedAt(Date.now());
    await intent.run("DEPOSIT", {
      accountRef: f.accountRef,
      amountPaisa: f.paisa.toString(),
      channel: "COUNTER",
    });
  }

  if (intent.state.phase !== "idle" && intent.state.phase !== "error" && f.paisa !== null) {
    return (
      <main className="page narrow">
        <h1>{t("deposit.title")}</h1>
        <Receipt
          title={t("deposit.receipt")}
          accountRef={f.accountRef}
          paisa={f.paisa}
          at={f.submittedAt}
        />
        <IntentStatus state={intent.state} />
      </main>
    );
  }

  return (
    <main className="page narrow">
      <h1>{t("deposit.title")}</h1>
      <NeedsSigner>
        <form className="card" onSubmit={(e) => void submit(e)}>
          <AccountPicker value={f.accountRef} onChange={f.setAccountRef} />
          <AmountField
            value={f.amountText}
            onChange={f.setAmountText}
            invalid={f.touched && f.paisa === null}
          />
          <IntentStatus state={intent.state} />
          <button type="submit" className="primary" disabled={intent.busy || f.accountRef === ""}>
            {t("deposit.submit")}
          </button>
        </form>
      </NeedsSigner>
    </main>
  );
}

export function WithdrawPage() {
  const { t } = useTranslation();
  const locale = useLocale();
  const { api, network } = useSession();
  const f = useCashForm();
  const intent = useIntent();
  const [paidOut, setPaidOut] = useState(false);
  const tiers = network?.policy.withdrawalTiers ?? [];
  const today = useQuery({
    queryKey: ["withdrawals", "today"],
    queryFn: () => api.get<DirectToday>("/v1/withdrawals/today"),
  });
  const left = leftToday(today.data);
  const small = f.paisa !== null && isDirect(tiers, f.paisa);
  const overDaily = small && left !== null && f.paisa !== null && f.paisa > left;
  const direct = small && !overDaily;
  // What was signed: `direct` is recomputed once the withdrawal itself uses up the allowance.
  const [sentDirect, setSentDirect] = useState(false);
  const tier = f.paisa === null ? null : withdrawalTier(tiers, f.paisa);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    f.setTouched(true);
    if (f.paisa === null || f.accountRef === "") return;
    f.setSubmittedAt(Date.now());
    setSentDirect(direct);
    const body = { accountRef: f.accountRef, amountPaisa: f.paisa.toString() };
    if (direct) await intent.run("WITHDRAWAL", body);
    else await intent.run("PROPOSE", { action: { type: "WITHDRAWAL", ...body } });
  }

  const limit = (i: number) => {
    const max = tiers[i]?.maxPaisa ?? tiers[i - 1]?.maxPaisa;
    return max === null || max === undefined ? "" : formatPaisa(max, locale);
  };

  if (intent.state.phase !== "idle" && intent.state.phase !== "error" && f.paisa !== null) {
    const committed = isCommitted(intent.state);
    return (
      <main className="page narrow">
        <h1>{t("withdraw.title")}</h1>
        {sentDirect ? (
          <>
            <Receipt
              title={t("withdraw.receipt")}
              accountRef={f.accountRef}
              paisa={f.paisa}
              at={f.submittedAt}
            />
            <IntentStatus state={intent.state} />
            {!committed && <p className="banner banner-warn">{t("withdraw.payOutBlocked")}</p>}
            {paidOut ? (
              <p className="status status-ok">{t("withdraw.paidOut")}</p>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={!committed}
                onClick={() => {
                  setPaidOut(true);
                }}
              >
                {t("withdraw.payOut")}
              </button>
            )}
          </>
        ) : (
          <>
            <IntentStatus state={intent.state} />
            {committed && <p>{t("withdraw.proposed")}</p>}
            <Link to="/proposals?status=open">{t("proposals.all")}</Link>
          </>
        )}
      </main>
    );
  }

  return (
    <main className="page narrow">
      <h1>{t("withdraw.title")}</h1>
      <NeedsSigner>
        <form className="card" onSubmit={(e) => void submit(e)}>
          <AccountPicker value={f.accountRef} onChange={f.setAccountRef} />
          <AmountField
            value={f.amountText}
            onChange={f.setAmountText}
            invalid={f.touched && f.paisa === null}
          />
          {tier !== null && (
            <p className="banner banner-info" data-testid="tier">
              {overDaily
                ? t("withdraw.overDaily", {
                    limit: formatPaisa(today.data?.limitPaisa ?? "0", locale),
                    left: formatPaisa(left, locale),
                  })
                : tier === 0
                  ? t("withdraw.tier0", { limit: limit(0) })
                  : tier === 1
                    ? t("withdraw.tier1", { limit: limit(1) })
                    : t("withdraw.tier2", { limit: limit(tier - 1) })}
            </p>
          )}
          {direct && left !== null && (
            <p className="muted small" data-testid="left-today">
              {t("withdraw.leftToday", { left: formatPaisa(left, locale) })}
            </p>
          )}
          <IntentStatus state={intent.state} />
          <button type="submit" className="primary" disabled={intent.busy || f.accountRef === ""}>
            {direct ? t("withdraw.submitDirect") : t("withdraw.submitPropose")}
          </button>
        </form>
      </NeedsSigner>
    </main>
  );
}

/**
 * J10: the teller counts the vault and proposes the figure; a manager approves and executes.
 * The rules compute the expected cash and record the variance, which the regulator dashboard
 * shows. The teller is not shown the expected figure (a blind count).
 */
export function CashCountPage() {
  const { t } = useTranslation();
  const { me } = useSession();
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const intent = useIntent();
  const paisa = parseRupees(text, { allowZero: true });
  const branchId = me?.branchId ?? null;

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    setTouched(true);
    if (paisa === null || branchId === null) return;
    await intent.run("PROPOSE", {
      action: { type: "CASH_COUNT", branchId, countedPaisa: paisa.toString() },
    });
  }

  const done = intent.state.phase === "pending" || intent.state.phase === "done";
  return (
    <main className="page narrow">
      <h1>{t("cashCount.title")}</h1>
      <p>{t("cashCount.hint", { branch: branchId ?? "-" })}</p>
      {done ? (
        <>
          <IntentStatus state={intent.state} />
          {isCommitted(intent.state) && <p>{t("cashCount.proposed")}</p>}
          <Link to="/proposals?status=open">{t("proposals.all")}</Link>
        </>
      ) : (
        <NeedsSigner>
          <form className="card" onSubmit={(e) => void submit(e)}>
            <AmountField value={text} onChange={setText} invalid={touched && paisa === null} />
            <IntentStatus state={intent.state} />
            <button type="submit" className="primary" disabled={intent.busy || branchId === null}>
              {t("cashCount.submit")}
            </button>
          </form>
        </NeedsSigner>
      )}
    </main>
  );
}
