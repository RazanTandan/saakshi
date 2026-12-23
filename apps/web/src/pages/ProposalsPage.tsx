/**
 * The approval inbox and proposal detail (Spec 01 J4, J5; Spec 05 `canApprove`). Every action
 * is a signed entry: APPROVE, EXECUTE or CANCEL, followed to the ledger like any other.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams, useSearchParams } from "react-router";
import type { ProposalState, ProposalView } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { formatDateTime } from "../lib/dates.ts";
import { ErrorText, Field, Loading, Money, shortRef, useLocale } from "../ui/common.tsx";
import { IntentStatus, useIntent } from "../ui/intent.tsx";
import { NeedsSigner } from "../ui/Layout.tsx";

type Filter = "inbox" | ProposalState | "all";
const FILTERS: Filter[] = [
  "inbox",
  "open",
  "ready",
  "executed",
  "vetoed",
  "cancelled",
  "expired",
  "all",
];

function Requirements({ p }: { p: ProposalView }) {
  const { t } = useTranslation();
  return (
    <ul className="reqs">
      {p.requirements.map((r, i) => (
        <li key={i} className={r.approved >= r.count ? "met" : ""}>
          {r.approved >= r.count ? "✔" : "○"}{" "}
          {t("proposals.requirement", {
            role: t(`role.${r.role}`),
            approved: r.approved,
            count: r.count,
          })}
        </li>
      ))}
    </ul>
  );
}

function Flags({ flags }: { flags: string[] }) {
  const { t } = useTranslation();
  return (
    <>
      {flags.map((f) => (
        <span key={f} className="flag">
          {t(`proposals.flag.${f}`)}
        </span>
      ))}
    </>
  );
}

function ProposalSummary({ p }: { p: ProposalView }) {
  const { t } = useTranslation();
  return (
    <>
      <strong>{t(`proposals.action.${p.action.type}`)}</strong>{" "}
      {p.action.amountPaisa !== undefined && <Money paisa={p.action.amountPaisa} />}{" "}
      {p.action.accountRef !== undefined && <code>{shortRef(p.action.accountRef)}</code>}{" "}
      <Flags flags={p.flags} />
    </>
  );
}

export function ProposalsPage() {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const [params, setParams] = useSearchParams();
  const fallback: Filter = me?.role === "TELLER" ? "open" : "inbox";
  const filter = FILTERS.find((f) => f === params.get("status")) ?? fallback;
  const status = filter === "inbox" ? "open" : filter === "all" ? null : filter;
  const list = useQuery({
    queryKey: ["proposals", status ?? "all"],
    queryFn: () =>
      api.get<{ items: ProposalView[] }>(
        `/v1/proposals?limit=100${status === null ? "" : `&status=${status}`}`,
      ),
  });
  const items = (list.data?.items ?? []).filter((p) => filter !== "inbox" || p.canApprove);

  return (
    <main className="page">
      <h1>{filter === "inbox" ? t("proposals.inbox") : t("nav.proposals")}</h1>
      <Field label={t("proposals.filter")}>
        <select
          name="status"
          value={filter}
          onChange={(e) => {
            setParams({ status: e.target.value });
          }}
        >
          {FILTERS.map((f) => (
            <option key={f} value={f}>
              {f === "inbox"
                ? t("proposals.inbox")
                : f === "all"
                  ? t("proposals.all")
                  : t(`proposals.state.${f}`)}
            </option>
          ))}
        </select>
      </Field>
      {list.isPending && <Loading />}
      <ErrorText error={list.error} />
      {list.isSuccess && items.length === 0 && <p className="muted">{t("proposals.empty")}</p>}
      <ul className="proposals">
        {items.map((p) => (
          <li key={p.seq} className="card">
            <Link to={`/proposals/${String(p.seq)}`}>{t("proposals.detail", { seq: p.seq })}</Link>{" "}
            <ProposalSummary p={p} />
            <div className="small">
              {t(`proposals.state.${p.state}`)}
              {p.canApprove && <span className="flag you">{t("proposals.youCanApprove")}</span>}
            </div>
            <Requirements p={p} />
          </li>
        ))}
      </ul>
    </main>
  );
}

const CANCEL_REASONS = ["MEMBER_REQUEST", "ENTERED_IN_ERROR"];

export function ProposalPage() {
  const { t } = useTranslation();
  const locale = useLocale();
  const { api, me } = useSession();
  const { seq = "" } = useParams();
  const intent = useIntent();
  const [reason, setReason] = useState(CANCEL_REASONS[0] ?? "MEMBER_REQUEST");
  const proposal = useQuery({
    queryKey: ["proposals", "one", seq],
    queryFn: () => api.get<ProposalView>(`/v1/proposals/${encodeURIComponent(seq)}`),
  });
  if (proposal.isPending) return <Loading />;
  if (proposal.error !== null) return <ErrorText error={proposal.error} />;
  const p = proposal.data;
  const live = p.state === "open" || p.state === "ready";
  const mayCancel = live && (me?.personId === p.proposerPerson || me?.role === "MANAGER");
  const ref = { proposalSeq: p.seq };

  return (
    <main className="page narrow">
      <h1>{t("proposals.detail", { seq: p.seq })}</h1>
      <p>
        <ProposalSummary p={p} />
      </p>
      <dl className="facts">
        <dt>{t("proposals.status")}</dt>
        <dd data-testid="proposal-state">{t(`proposals.state.${p.state}`)}</dd>
      </dl>
      <p className="small">{t("proposals.proposedBy", { keyId: p.proposerKey })}</p>
      {p.eta > p.proposedAt && (
        <p data-testid="eta">
          {t("proposals.executesAfter", { time: formatDateTime(p.eta, locale) })}
        </p>
      )}
      <p className="small muted">
        {t("proposals.expiresAt", { time: formatDateTime(p.expiresAt, locale) })}
      </p>
      <Requirements p={p} />
      {live && p.vetoBy.length > 0 && (
        <p className="banner banner-info">{t("proposals.vetoNotice")}</p>
      )}
      {p.action.accountRef !== undefined && (
        <p>
          <Link to={`/accounts/${p.action.accountRef}`}>{t("account.title")}</Link>
        </p>
      )}
      <IntentStatus state={intent.state} />
      {live && (
        <NeedsSigner>
          <div className="row">
            {p.canApprove && (
              <button
                type="button"
                className="primary"
                disabled={intent.busy}
                onClick={() => void intent.run("APPROVE", ref)}
              >
                {t("proposals.approve")}
              </button>
            )}
            {p.state === "ready" && (
              <button
                type="button"
                className="primary"
                disabled={intent.busy}
                onClick={() => void intent.run("EXECUTE", ref)}
              >
                {t("proposals.execute")}
              </button>
            )}
            {mayCancel && (
              <span className="cancel">
                <select
                  aria-label={t("proposals.cancel")}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                >
                  {CANCEL_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {t(`proposals.reason.${r}`)}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={intent.busy}
                  onClick={() => void intent.run("CANCEL", { ...ref, reasonCode: reason })}
                >
                  {t("proposals.cancel")}
                </button>
              </span>
            )}
          </div>
        </NeedsSigner>
      )}
    </main>
  );
}
