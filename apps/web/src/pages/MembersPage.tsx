import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type SyntheticEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
import type { MemberDetail, MemberSummary, StaffListItem } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { DateTime, ErrorText, Field, Loading, shortRef } from "../ui/common.tsx";
import { Icon } from "../ui/icons.tsx";

export const RELATIONSHIPS = [
  "SELF",
  "SPOUSE",
  "PARENT",
  "CHILD",
  "SIBLING",
  "BUSINESS_PARTNER",
  "OTHER",
] as const;

/**
 * Declared links between a member and an insider (Spec 05). They stay off the log; a loan to
 * this member is proposed with RELATED_PARTY set and the hash of this record.
 */
function RelatedParties({ member }: { member: MemberDetail }) {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const queryClient = useQueryClient();
  const may = me?.role === "MANAGER" || me?.role === "BOARD";
  const staff = useQuery({
    queryKey: ["staff"],
    queryFn: () => api.get<{ items: StaffListItem[] }>("/v1/staff"),
    enabled: may,
  });
  const [insider, setInsider] = useState("");
  const [relationship, setRelationship] = useState<string>("SPOUSE");
  const declare = useMutation({
    mutationFn: () =>
      api.post(`/v1/members/${encodeURIComponent(member.id)}/related-parties`, {
        insiderStaffId: insider,
        relationship,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["member", member.id] }),
  });
  const nameOf = (id: string) => staff.data?.items.find((s) => s.id === id)?.displayName ?? id;

  function submit(e: SyntheticEvent) {
    e.preventDefault();
    if (insider !== "") declare.mutate();
  }

  return (
    <section aria-labelledby="rp-title">
      <h2 id="rp-title">{t("members.relatedParties")}</h2>
      {member.relatedParties.length === 0 ? (
        <p className="muted">{t("members.none")}</p>
      ) : (
        <ul data-testid="related-parties">
          {member.relatedParties.map((r) => (
            <li key={`${r.insiderStaffId}-${r.relationship}`}>
              {nameOf(r.insiderStaffId)} · {t(`related.relationship.${r.relationship}`)}{" "}
              <span className="small muted">
                <DateTime value={r.declaredAt} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {may && (
        <form className="card" onSubmit={submit}>
          <h3>{t("related.declare")}</h3>
          <Field label={t("related.insider")}>
            <select
              name="insider"
              value={insider}
              onChange={(e) => {
                setInsider(e.target.value);
              }}
            >
              <option value="">—</option>
              {staff.data?.items.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName} ({t(`role.${s.role}`)})
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("related.relationshipLabel")}>
            <select
              name="relationship"
              value={relationship}
              onChange={(e) => {
                setRelationship(e.target.value);
              }}
            >
              {RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {t(`related.relationship.${r}`)}
                </option>
              ))}
            </select>
          </Field>
          <ErrorText error={declare.error} />
          <button type="submit" disabled={insider === "" || declare.isPending}>
            {t("related.submit")}
          </button>
        </form>
      )}
    </section>
  );
}

export function MembersPage() {
  const { t } = useTranslation();
  const { api, demo } = useSession();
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
      {term.length < 2 && (
        <section className="empty">
          <Icon name="members" />
          <h2>{t("members.startTitle")}</h2>
          <p>{t("members.startHint")}</p>
          {demo !== null && demo.cards.length > 0 && (
            <>
              <p className="muted">{t("members.tryOne")}</p>
              <div className="row">
                {demo.cards.map((c) => (
                  <button
                    key={c.fullName}
                    type="button"
                    onClick={() => {
                      setQ(c.fullName);
                    }}
                  >
                    {c.fullName}
                  </button>
                ))}
              </div>
            </>
          )}
        </section>
      )}
      {search.isFetching && <Loading />}
      <ErrorText error={search.error} />
      {search.data?.items.length === 0 && <p className="muted">{t("members.noResults")}</p>}
      {(search.data?.items.length ?? 0) > 0 && (
        <table className="linked-rows">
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
                <td>
                  <span className={`pill pill-${m.status.toLowerCase()}`}>
                    {t(`account.status.${m.status}`)}
                  </span>
                </td>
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
  const { api, me } = useSession();
  const lends = me?.role === "MANAGER" || me?.role === "BOARD";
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
      <header className="page-head">
        <div>
          <h1>{m.fullName}</h1>
          <p className="page-sub">
            {m.memberNo}{" "}
            <span className={`pill pill-${m.status.toLowerCase()}`}>
              {t(`account.status.${m.status}`)}
            </span>
          </p>
        </div>
        {m.status === "OPEN" && (
          <div className="row">
            <Link className="button primary" to={`/accounts/${m.accountRef}`}>
              {t("account.title")}
            </Link>
            {me?.role !== "BOARD" && (
              <>
                <Link className="button" to={`/deposit?account=${m.accountRef}`}>
                  {t("nav.deposit")}
                </Link>
                <Link className="button" to={`/withdraw?account=${m.accountRef}`}>
                  {t("nav.withdraw")}
                </Link>
              </>
            )}
            {lends && (
              <Link className="button" to={`/loans/new?member=${m.id}`}>
                {t("loan.title")}
              </Link>
            )}
          </div>
        )}
      </header>
      {m.status !== "OPEN" && <p className="banner banner-info">{t("account.notFound")}</p>}
      <dl className="card details">
        <div>
          <dt>{t("members.nid")}</dt>
          <dd>{m.nidMasked}</dd>
        </div>
        <div>
          <dt>{t("members.phone")}</dt>
          <dd>{m.phone ?? "-"}</dd>
        </div>
        <div>
          <dt>{t("money.accountRef")}</dt>
          <dd>
            <code>{shortRef(m.accountRef)}</code>
          </dd>
        </div>
      </dl>
      <RelatedParties member={m} />
    </main>
  );
}
