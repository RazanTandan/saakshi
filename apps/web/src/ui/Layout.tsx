import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Outlet } from "react-router";
import { OfflineError } from "../lib/api.ts";
import { LanguageSwitch } from "./format.tsx";
import type { Health, StaffRole } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { DemoBanner } from "./DemoBanner.tsx";
import { Icon, Mark, type IconName } from "./icons.tsx";

export const NAV: { to: string; key: `nav.${IconName}`; roles: StaffRole[] }[] = [
  { to: "/", key: "nav.home", roles: ["TELLER", "MANAGER", "BOARD"] },
  { to: "/members", key: "nav.members", roles: ["TELLER", "MANAGER", "BOARD"] },
  { to: "/members/new", key: "nav.newMember", roles: ["TELLER", "MANAGER"] },
  { to: "/deposit", key: "nav.deposit", roles: ["TELLER", "MANAGER"] },
  { to: "/withdraw", key: "nav.withdraw", roles: ["TELLER", "MANAGER"] },
  { to: "/cash-count", key: "nav.cashCount", roles: ["TELLER"] },
  { to: "/proposals", key: "nav.proposals", roles: ["TELLER", "MANAGER", "BOARD"] },
  { to: "/staff-keys", key: "nav.staffKeys", roles: ["MANAGER"] },
];

export const iconOf = (key: `nav.${IconName}`): IconName => key.slice(4) as IconName;

/** Read-only mode, missing witness quorum and lost connection, checked every 10 s. */
function Banners() {
  const { t } = useTranslation();
  const { api, network, demo } = useSession();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api.get<Health>("/v1/health/ready"),
    refetchInterval: 10_000,
    retry: false,
  });
  const banners: { kind: string; text: string }[] = [];
  if (health.error instanceof OfflineError)
    banners.push({ kind: "bad", text: t("banner.offline") });
  const h = health.data;
  if (h?.mode === "read-only") banners.push({ kind: "bad", text: t("banner.readOnly") });
  const ok = h?.witnesses.filter((w) => w.status === "OK").length ?? 0;
  if (h !== undefined && ok < (network?.quorum ?? 2)) {
    banners.push({ kind: "warn", text: t("banner.quorum") });
  }
  return (
    <>
      <DemoBanner demo={demo} />
      {banners.map((b) => (
        <p key={b.text} className={`banner banner-${b.kind}`} role="alert">
          {b.text}
        </p>
      ))}
    </>
  );
}

export function Layout() {
  const { t } = useTranslation();
  const { me, signer, logout } = useSession();
  if (me === null) return null;
  return (
    <div className="shell">
      <header className="sidebar">
        <Link to="/" className="brand">
          <Mark />
          {t("common.appName")}
        </Link>
        <nav aria-label="main">
          {NAV.filter((n) => n.roles.includes(me.role)).map((n) => (
            <NavLink key={n.to} to={n.to} end>
              <Icon name={iconOf(n.key)} />
              {t(n.key)}
            </NavLink>
          ))}
        </nav>
        <div className="who">
          <p>
            <strong>{me.displayName}</strong>
            <span>{t(`role.${me.role}`)}</span>
          </p>
          <Link to="/key" className={signer === null ? "key-state locked" : "key-state"}>
            <Icon name={signer === null ? "lock" : "staffKeys"} />
            {signer === null ? t("key.title") : (me.keyId ?? "")}
          </Link>
          <div className="who-actions">
            <LanguageSwitch />
            <button type="button" className="link-button" onClick={() => void logout()}>
              {t("common.signOut")}
            </button>
          </div>
        </div>
      </header>
      <div className="content">
        <Banners />
        <Outlet />
        <p className="demo-note">{t("common.synthetic")}</p>
      </div>
    </div>
  );
}

/** Wraps a signing form: without an unlocked, matching key there is nothing to sign with. */
export function NeedsSigner({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const { signer, me } = useSession();
  if (signer !== null) return <>{children}</>;
  return (
    <div className="card">
      <p>{me?.keyStatus === "PENDING" ? t("key.pending") : t("key.unlockHint")}</p>
      <Link to="/key" className="button primary">
        {t("key.title")}
      </Link>
    </div>
  );
}
