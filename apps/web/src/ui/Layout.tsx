import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, NavLink, Outlet } from "react-router";
import { OfflineError } from "../lib/api.ts";
import { saveLocale } from "../i18n/index.ts";
import type { Health, StaffRole } from "../lib/types.ts";
import { useSession } from "../session.tsx";

export function LanguageSwitch() {
  const { t, i18n } = useTranslation();
  const next = i18n.language === "ne" ? "en" : "ne";
  return (
    <button
      type="button"
      className="link-button"
      lang={next}
      aria-label={`${t("common.language")}: ${t("common.otherLanguage")}`}
      onClick={() => {
        saveLocale(next);
        void i18n.changeLanguage(next);
        document.documentElement.lang = next;
      }}
    >
      {t("common.otherLanguage")}
    </button>
  );
}

const NAV: { to: string; key: string; roles: StaffRole[] }[] = [
  { to: "/", key: "nav.home", roles: ["TELLER", "MANAGER", "BOARD"] },
  { to: "/members", key: "nav.members", roles: ["TELLER", "MANAGER", "BOARD"] },
  { to: "/members/new", key: "nav.newMember", roles: ["TELLER", "MANAGER"] },
  { to: "/deposit", key: "nav.deposit", roles: ["TELLER", "MANAGER"] },
  { to: "/withdraw", key: "nav.withdraw", roles: ["TELLER", "MANAGER"] },
  { to: "/proposals", key: "nav.proposals", roles: ["TELLER", "MANAGER", "BOARD"] },
];

/** Read-only mode, missing witness quorum and lost connection, checked every 10 s. */
function Banners() {
  const { t } = useTranslation();
  const { api, network } = useSession();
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
      <header className="topbar">
        <Link to="/" className="brand">
          {t("common.appName")}
        </Link>
        <nav aria-label="main">
          {NAV.filter((n) => n.roles.includes(me.role)).map((n) => (
            <NavLink key={n.to} to={n.to} end>
              {t(n.key)}
            </NavLink>
          ))}
        </nav>
        <div className="who">
          <span>
            {me.displayName} · {t(`role.${me.role}`)}
          </span>
          <Link to="/key" className={signer === null ? "key-state locked" : "key-state"}>
            {signer === null ? `🔒 ${t("key.title")}` : `🔑 ${me.keyId ?? ""}`}
          </Link>
          <LanguageSwitch />
          <button type="button" className="link-button" onClick={() => void logout()}>
            {t("common.signOut")}
          </button>
        </div>
      </header>
      <Banners />
      <p className="demo-note">{t("common.synthetic")}</p>
      <Outlet />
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
