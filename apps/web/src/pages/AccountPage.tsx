import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import { ApiError } from "../lib/api.ts";
import type { AccountView, EntryView } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { DateTime, ErrorText, Loading, Money, shortRef } from "../ui/common.tsx";
import { LoanRow } from "./LoanPages.tsx";

function entryAmount(e: EntryView): string | null {
  const body = e.entry.signed.body;
  if (typeof body["amountPaisa"] === "string") return body["amountPaisa"];
  const action = body["action"] as Record<string, unknown> | undefined;
  return typeof action?.["amountPaisa"] === "string" ? action["amountPaisa"] : null;
}

function entryLabel(e: EntryView, t: (k: string) => string): string {
  const kind = t(`kind.${e.entry.signed.kind}`);
  const action = e.entry.signed.body["action"] as { type?: string } | undefined;
  return action?.type === undefined ? kind : `${kind}: ${t(`proposals.action.${action.type}`)}`;
}

export function EntryTable({ entries }: { entries: EntryView[] }) {
  const { t } = useTranslation();
  if (entries.length === 0) return <p className="muted">{t("account.noEntries")}</p>;
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">#</th>
          <th scope="col">{t("account.recent")}</th>
          <th scope="col" className="num">
            {t("money.amount")}
          </th>
          <th scope="col">{t("status.committed")}</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => {
          const amount = entryAmount(e);
          return (
            <tr key={e.seq}>
              <td>{e.seq}</td>
              <td>
                {entryLabel(e, t)}
                <br />
                <span className="small muted">
                  <DateTime value={e.entry.signed.signedAt} />
                </span>
              </td>
              <td className="num">{amount === null ? "" : <Money paisa={amount} />}</td>
              <td>{e.status === "committed" ? "✅" : `⏳ ${t("status.pending")}`}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function AccountPage() {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const canRepay = me?.role === "TELLER" || me?.role === "MANAGER";
  const { ref = "" } = useParams();
  const account = useQuery({
    queryKey: ["account", ref],
    queryFn: () => api.get<AccountView>(`/v1/accounts/${encodeURIComponent(ref)}`),
    retry: false,
  });
  if (account.isPending) return <Loading />;
  if (account.error instanceof ApiError && account.error.status === 404) {
    return <p className="banner banner-info">{t("account.notFound")}</p>;
  }
  if (account.error !== null) return <ErrorText error={account.error} />;
  const a = account.data;
  return (
    <main className="page">
      <header className="page-head">
        <div>
          <h1>{t("account.title")}</h1>
          <p className="page-sub">
            <code>{shortRef(a.accountRef)}</code>{" "}
            <span className={`pill pill-${a.status.toLowerCase()}`}>
              {t(`account.status.${a.status}`)}
            </span>
          </p>
        </div>
        {me?.role !== "BOARD" && (
          <div className="row">
            <Link className="button primary" to={`/deposit?account=${a.accountRef}`}>
              {t("nav.deposit")}
            </Link>
            <Link className="button" to={`/withdraw?account=${a.accountRef}`}>
              {t("nav.withdraw")}
            </Link>
          </div>
        )}
      </header>
      <dl className="card balance">
        <div>
          <dt>{t("account.balance")}</dt>
          <dd data-testid="balance">
            <Money paisa={a.balancePaisa} />
          </dd>
        </div>
        <div>
          <dt>{t("account.available")}</dt>
          <dd data-testid="available">
            <Money paisa={a.availablePaisa} />
          </dd>
        </div>
        <div>
          <dt>{t("account.held")}</dt>
          <dd>
            <Money paisa={a.heldPaisa} />
          </dd>
        </div>
      </dl>
      {a.holds.length > 0 && (
        <>
          <h2>{t("account.holds")}</h2>
          <ul className="card rows">
            {a.holds.map((h) => (
              <li key={h.proposalSeq}>
                <Link to={`/proposals/${String(h.proposalSeq)}`}>
                  {t("proposals.detail", { seq: h.proposalSeq })}
                </Link>
                <Money paisa={h.amountPaisa} />
              </li>
            ))}
          </ul>
        </>
      )}
      {a.loans.length > 0 && (
        <>
          <h2>{t("loan.loans")}</h2>
          <ul className="loans">
            {a.loans.map((l) => (
              <LoanRow key={l.loanId} loan={l} canRepay={canRepay} />
            ))}
          </ul>
        </>
      )}
      <h2>{t("account.recent")}</h2>
      <EntryTable entries={a.recentEntries} />
    </main>
  );
}
