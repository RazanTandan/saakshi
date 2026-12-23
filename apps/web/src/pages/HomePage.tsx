import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import type { Health, ProposalView } from "../lib/types.ts";
import { useSession } from "../session.tsx";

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
  const toExecute = ready.data?.items.length ?? 0;

  return (
    <main className="page">
      <h1>{t("home.welcome", { name: me.displayName })}</h1>
      <ul className="tasks">
        {toApprove > 0 && (
          <li>
            <Link to="/proposals">{t("home.pendingApprovals", { count: toApprove })}</Link>
          </li>
        )}
        {toExecute > 0 && (
          <li>
            <Link to="/proposals?status=ready">
              {t("home.readyToExecute", { count: toExecute })}
            </Link>
          </li>
        )}
        {toApprove === 0 && toExecute === 0 && open.isSuccess && ready.isSuccess && (
          <li className="muted">{t("home.nothing")}</li>
        )}
      </ul>
      {health.data !== undefined && (
        <p className="muted">
          {t("home.ledgerSize", {
            size: health.data.size,
            committed: health.data.committedSize,
          })}
        </p>
      )}
    </main>
  );
}
