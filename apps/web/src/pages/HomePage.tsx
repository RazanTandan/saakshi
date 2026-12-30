import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { executorRoles } from "../lib/policy.ts";
import type { Health, ProposalView } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { Num } from "../ui/common.tsx";
import { Icon } from "../ui/icons.tsx";
import { NAV } from "../ui/Layout.tsx";

/** Shortcuts, for the roles whose menu has them. */
const ACTIONS = ["deposit", "withdraw", "newMember", "members", "proposals", "cashCount"] as const;

export function HomePage() {
  const { t } = useTranslation();
  const { api, me } = useSession();
  const open = useQuery({
    queryKey: ["proposals", "open"],
    queryFn: () => api.get<{ items: ProposalView[] }>("/v1/proposals?status=open&limit=100"),
  });
  const ready = useQuery({
    queryKey: ["proposals", "ready"],
    queryFn: () => api.get<{ items: ProposalView[] }>("/v1/proposals?status=ready&limit=100"),
  });
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api.get<Health>("/v1/health/ready"),
  });
  if (me === null) return null;

  const toApprove = open.data?.items.filter((p) => p.canApprove).length ?? 0;
  const toExecute =
    ready.data?.items.filter((p) => executorRoles(p.action).includes(me.role)).length ?? 0;

  const h = health.data;
  const online = h?.witnesses.filter((w) => w.status === "OK").length ?? 0;
  const actions = ACTIONS.filter((x) =>
    NAV.some((n) => n.key === `nav.${x}` && n.roles.includes(me.role)),
  );

  return (
    <main className="page">
      <h1>{t("home.welcome", { name: me.displayName })}</h1>
      <ul className="tasks">
        {toApprove > 0 && (
          <li>
            <Link to="/proposals">
              {t("home.pendingApprovals", { count: toApprove })}
              <Icon name="arrow" />
            </Link>
          </li>
        )}
        {toExecute > 0 && (
          <li>
            <Link to="/proposals?status=ready">
              {t("home.readyToExecute", { count: toExecute })}
              <Icon name="arrow" />
            </Link>
          </li>
        )}
        {toApprove === 0 && toExecute === 0 && open.isSuccess && ready.isSuccess && (
          <li className="muted">{t("home.nothing")}</li>
        )}
      </ul>
      <h2>{t("home.start")}</h2>
      <ul className="actions">
        {actions.map((x) => (
          <li key={x}>
            <Link to={NAV.find((n) => n.key === `nav.${x}`)?.to ?? "/"}>
              <Icon name={x} />
              <span>
                <strong>{t(`nav.${x}`)}</strong> <span className="small">{t(`home.do.${x}`)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {h !== undefined && (
        <>
          <h2>{t("home.ledger")}</h2>
          <dl className="tiles">
            <div>
              <dt>{t("home.entries")}</dt>
              <dd>
                <Num value={h.size} />
              </dd>
            </div>
            <div>
              <dt>{t("home.waiting")}</dt>
              <dd>
                <Num value={h.size - h.committedSize} />
              </dd>
            </div>
            <div className={online < h.witnesses.length ? "attention" : ""}>
              <dt>{t("home.witnesses")}</dt>
              <dd>
                <Num value={online} /> / <Num value={h.witnesses.length} />
              </dd>
            </div>
          </dl>
        </>
      )}
    </main>
  );
}
