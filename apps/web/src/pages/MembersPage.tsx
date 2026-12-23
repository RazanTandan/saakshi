import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import type { MemberDetail, MemberSummary } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { ErrorText, Field, Loading, shortRef } from "../ui/common.tsx";

export function MembersPage() {
  const { t } = useTranslation();
  const { api } = useSession();
  const [q, setQ] = useState("");
  const term = q.trim();
  const search = useQuery({
    queryKey: ["members", "search", term],
    queryFn: () => api.get<{ items: MemberSummary[] }>(`/v1/members?q=${encodeURIComponent(term)}`),
    enabled: term.length >= 2,
  });

  return (
    <main className="page">
      <h1>{t("nav.members")}</h1>
      <Field label={t("members.searchLabel")} hint={t("members.searchHint")}>
        <input
          type="search"
          name="q"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
          }}
        />
      </Field>
      {search.isFetching && <Loading />}
      <ErrorText error={search.error} />
      {search.data?.items.length === 0 && <p className="muted">{t("members.noResults")}</p>}
      {(search.data?.items.length ?? 0) > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">{t("members.memberNo")}</th>
              <th scope="col">{t("members.name")}</th>
              <th scope="col">{t("members.accountStatus")}</th>
            </tr>
          </thead>
          <tbody>
            {search.data?.items.map((m) => (
              <tr key={m.id}>
                <td>
                  <Link to={`/members/${m.id}`}>{m.memberNo}</Link>
                </td>
                <td>{m.fullName}</td>
                <td>{t(`account.status.${m.status}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}

export function MemberPage() {
  const { t } = useTranslation();
  const { api } = useSession();
  const { id = "" } = useParams();
  const member = useQuery({
    queryKey: ["member", id],
    queryFn: () => api.get<MemberDetail>(`/v1/members/${encodeURIComponent(id)}`),
  });
  if (member.isPending) return <Loading />;
  if (member.error !== null) return <ErrorText error={member.error} />;
  const m = member.data;
  return (
    <main className="page">
      <h1>
        {m.fullName} <span className="muted">{m.memberNo}</span>
      </h1>
      <dl className="facts">
        <dt>{t("members.accountStatus")}</dt>
        <dd>{t(`account.status.${m.status}`)}</dd>
        <dt>{t("members.nid")}</dt>
        <dd>{m.nidMasked}</dd>
        <dt>{t("members.phone")}</dt>
        <dd>{m.phone ?? "-"}</dd>
        <dt>{t("money.accountRef")}</dt>
        <dd>
          <code>{shortRef(m.accountRef)}</code>
        </dd>
        <dt>{t("members.relatedParties")}</dt>
        <dd>{m.relatedParties.length === 0 ? t("members.none") : m.relatedParties.length}</dd>
      </dl>
      {m.status === "OPEN" ? (
        <div className="row">
          <Link className="button" to={`/accounts/${m.accountRef}`}>
            {t("account.title")}
          </Link>
          <Link className="button" to={`/deposit?account=${m.accountRef}`}>
            {t("nav.deposit")}
          </Link>
          <Link className="button" to={`/withdraw?account=${m.accountRef}`}>
            {t("nav.withdraw")}
          </Link>
        </div>
      ) : (
        <p className="banner banner-info">{t("account.notFound")}</p>
      )}
    </main>
  );
}
