/**
 * The member portal (Spec 01 J9). Served by a witness, it talks only to witnesses: the card's
 * secret never leaves the page, only `accountRef` (a one-way hash of it) is sent.
 */
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { i18n as I18n } from "i18next";
import { I18nextProvider, useTranslation } from "react-i18next";
import type { AccountView } from "@saakshi/rules";
import { accountRefFromSecret, parseCardInput } from "@saakshi/shared";
import { fetchDemo, type DemoInfo } from "../lib/demo.ts";
import { DemoBanner } from "../ui/DemoBanner.tsx";
import { DateTime, Field, LanguageSwitch, Loading, Money, Num } from "../ui/format.tsx";
import { Mark } from "../ui/icons.tsx";
import { scanWithCamera } from "./scan.ts";
import {
  FetchError,
  reportText,
  verifyAccount,
  type FetchJson,
  type PortalConfig,
  type VerificationReport,
} from "./verify.ts";

export const defaultFetchJson: FetchJson = async (url) => {
  const res = await fetch(url, { credentials: "omit", cache: "no-store" });
  if (!res.ok) throw new FetchError(`${String(res.status)} from ${url}`, res.status);
  return (await res.json()) as unknown;
};

export interface PortalProps {
  i18n: I18n;
  fetchJson?: FetchJson;
  /** The page's own URL; witness URLs and /v1/network resolve against it. */
  pageUrl?: string;
  scan?: typeof scanWithCamera;
}

export function PortalApp({ i18n, ...rest }: PortalProps) {
  return (
    <I18nextProvider i18n={i18n}>
      <Portal {...rest} />
    </I18nextProvider>
  );
}

type Phase =
  | { name: "idle" }
  | { name: "checking" }
  | { name: "done"; report: VerificationReport; at: string };

function Portal({
  fetchJson = defaultFetchJson,
  pageUrl = location.href,
  scan = scanWithCamera,
}: Omit<PortalProps, "i18n">) {
  const { t } = useTranslation();
  const [config, setConfig] = useState<PortalConfig | "error" | null>(null);
  const [phase, setPhase] = useState<Phase>({ name: "idle" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  // The public demo's banner and card codes, shown for convenience only: verification below
  // talks to the witnesses alone and never uses anything the sequencer says.
  const [demo, setDemo] = useState<DemoInfo | null>(null);
  const sequencerUrl = config !== null && config !== "error" ? config.sequencerUrl : null;
  useEffect(() => {
    if (sequencerUrl === null || sequencerUrl === undefined) return;
    let live = true;
    const base = sequencerUrl === "" ? new URL(pageUrl).origin : sequencerUrl.replace(/\/+$/, "");
    void fetchDemo(base).then((d) => {
      if (live) setDemo(d);
    });
    return () => {
      live = false;
    };
  }, [sequencerUrl, pageUrl]);

  useEffect(() => {
    let live = true;
    fetchJson(new URL("../v1/network", pageUrl).href).then(
      (c) => {
        if (live) setConfig(c as PortalConfig);
      },
      () => {
        if (live) setConfig("error");
      },
    );
    return () => {
      live = false;
    };
  }, [fetchJson, pageUrl]);

  function check(text: string) {
    if (config === null || config === "error") return;
    const secret = parseCardInput(text);
    if (secret === null) {
      setError(t("portal.badCode"));
      return;
    }
    setError(null);
    setCode(""); // do not leave the card's code on screen
    const accountRef = accountRefFromSecret(secret);
    setPhase({ name: "checking" });
    void verifyAccount(config, accountRef, fetchJson, pageUrl).then((report) => {
      setPhase({ name: "done", report, at: new Date().toISOString() });
    });
  }

  function onSubmit(e: SyntheticEvent) {
    e.preventDefault();
    check(code);
  }

  return (
    <div className="portal">
      <header className="topbar">
        <strong className="brand">
          <Mark />
          {t("common.appName")}
        </strong>
        <LanguageSwitch />
      </header>
      <DemoBanner demo={demo} />
      <main className="page narrow">
        <h1>{t("portal.title")}</h1>
        {config === null && <Loading />}
        {config === "error" && (
          <p className="error" role="alert">
            {t("portal.unavailable")}
          </p>
        )}
        {config !== null && config !== "error" && (
          <>
            <p className="small muted">
              {t("portal.servedBy", { witness: t(`portal.witness.${config.self}`) })}
            </p>
            {phase.name === "done" ? (
              <>
                <Result report={phase.report} at={phase.at} />
                <button
                  type="button"
                  onClick={() => {
                    setPhase({ name: "idle" });
                  }}
                >
                  {t("portal.another")}
                </button>
              </>
            ) : (
              <>
                <p>{t("portal.intro")}</p>
                {demo !== null && (
                  <div className="card demo-codes">
                    <p className="small">{t("demo.cardsHint")}</p>
                    <ul>
                      {demo.cards.map((c) => (
                        <li key={c.fallbackCode}>
                          <span>{t("demo.cardOf", { name: c.fullName })}</span>
                          <code>{c.fallbackCode}</code>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <form className="card" onSubmit={onSubmit} noValidate>
                  <Field label={t("portal.code")} hint={t("portal.codeHint")}>
                    <input
                      value={code}
                      autoComplete="off"
                      autoCapitalize="characters"
                      spellCheck={false}
                      onChange={(e) => {
                        setCode(e.target.value);
                      }}
                    />
                  </Field>
                  {error !== null && (
                    <p className="error" role="alert">
                      {error}
                    </p>
                  )}
                  <div className="row">
                    <button type="submit" className="primary" disabled={phase.name === "checking"}>
                      {t("portal.check")}
                    </button>
                  </div>
                </form>
                <Camera
                  scan={scan}
                  onText={check}
                  onFail={() => {
                    setError(t("portal.noCamera"));
                  }}
                />
                {phase.name === "checking" && (
                  <p role="status" className="muted">
                    {t("portal.checking")}
                  </p>
                )}
              </>
            )}
          </>
        )}
      </main>
      <p className="demo-note">{t("common.synthetic")}</p>
    </div>
  );
}

function Camera({
  scan,
  onText,
  onFail,
}: {
  scan: typeof scanWithCamera;
  onText: (text: string) => void;
  onFail: () => void;
}) {
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const [on, setOn] = useState(false);

  useEffect(
    () => () => {
      stopRef.current?.();
    },
    [],
  );

  async function start() {
    const el = video.current;
    if (el === null) return;
    setOn(true);
    try {
      stopRef.current = await scan(el, (text) => {
        setOn(false);
        stopRef.current = null;
        onText(text);
      });
    } catch {
      setOn(false);
      onFail();
    }
  }

  return (
    <section className="camera">
      <video ref={video} muted playsInline hidden={!on} aria-label={t("portal.scanning")} />
      {on ? (
        <>
          <p className="small">{t("portal.scanning")}</p>
          <button
            type="button"
            onClick={() => {
              stopRef.current?.();
              stopRef.current = null;
              setOn(false);
            }}
          >
            {t("portal.stopScan")}
          </button>
        </>
      ) : (
        <button type="button" onClick={() => void start()}>
          {t("portal.scan")}
        </button>
      )}
    </section>
  );
}

function Result({ report, at }: { report: VerificationReport; at: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const name = (id: string) => t(`portal.witness.${id}`);

  if (report.verdict === "unavailable") {
    return (
      <p className="error" role="alert">
        {t("portal.unavailable")}
      </p>
    );
  }
  const { primary, secondary, view } = report;
  return (
    <div>
      {report.verdict === "verified" ? (
        <div className="banner banner-ok" role="status">
          <strong data-testid="verdict">
            {t("portal.verified", {
              witnesses: t("portal.and", {
                a: name(primary?.witnessId ?? ""),
                b: name(secondary?.witnessId ?? ""),
              }),
            })}
          </strong>
          <p className="small">
            {t("portal.verifiedHint", { count: primary?.cosignedBy.length ?? 0 })}
          </p>
        </div>
      ) : (
        <div className="banner banner-bad" role="alert">
          <strong data-testid="verdict">{t("portal.warning")}</strong>
          <p className="small">{t("portal.warningHint")}</p>
          <ul>
            {report.problems.map((p, i) => (
              <li key={i}>{t(`portal.problem.${p.code}`)}</li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(reportText(report, at)).then(() => {
                setCopied(true);
              });
            }}
          >
            {t("portal.copy")}
          </button>
          {copied && <span role="status"> {t("portal.copied")}</span>}
        </div>
      )}
      {primary !== undefined && (
        <p className="small muted">
          <AsOf time={primary.timestamp} size={primary.treeSize} />
        </p>
      )}
      {view !== undefined && <Account view={view} />}
    </div>
  );
}

function AsOf({ time, size }: { time: string; size: number }) {
  const { t } = useTranslation();
  const [before, middle = "", after = ""] = t("portal.asOf").split(/\{\{time\}\}|\{\{size\}\}/);
  return (
    <>
      {before}
      <DateTime value={time} />
      {middle}
      <Num value={size} />
      {after}
    </>
  );
}

function Account({ view }: { view: AccountView }) {
  const { t } = useTranslation();
  const open = view.proposals.filter((p) => p.status === "OPEN");
  return (
    <section aria-labelledby="account-heading">
      <h2 id="account-heading" data-testid="account-status">
        {t(`portal.status.${view.status}`)}
      </h2>
      {view.status === "NONE" && <p>{t("portal.noneHint")}</p>}
      {(view.status === "OPEN" || view.status === "CLOSED") && (
        <dl className="card balance">
          <div>
            <dt>{t("account.balance")}</dt>
            <dd data-testid="portal-balance">
              <Money paisa={view.balance} />
            </dd>
          </div>
          <div>
            <dt>{t("account.available")}</dt>
            <dd data-testid="portal-available">
              <Money paisa={view.available} />
            </dd>
          </div>
          {view.holds > 0n && (
            <div>
              <dt>{t("account.held")}</dt>
              <dd>
                <Money paisa={view.holds} />
              </dd>
            </div>
          )}
        </dl>
      )}
      {view.loans.length > 0 && (
        <>
          <h3>{t("portal.loans")}</h3>
          <table>
            <thead>
              <tr>
                <th scope="col">{t("portal.principal")}</th>
                <th scope="col">{t("portal.outstanding")}</th>
              </tr>
            </thead>
            <tbody>
              {view.loans.map((l) => (
                <tr key={l.loanId}>
                  <td>
                    <Money paisa={l.principal} />
                  </td>
                  <td>
                    <Money paisa={l.outstanding} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {open.length > 0 && (
        <>
          <h3>{t("portal.pending")}</h3>
          <ul data-testid="pending">
            {open.map((p) => (
              <li key={p.seq}>
                <strong>{t(`proposals.action.${p.action.type}`)}</strong>{" "}
                {"amountPaisa" in p.action && <Money paisa={p.action.amountPaisa} />}{" "}
                <span className="small muted">
                  {t(`portal.proposalStatus.${p.status}`)} · <DateTime value={p.expiresAt} />
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {view.history.length > 0 && (
        <>
          <h3>{t("portal.history")}</h3>
          <table data-testid="history">
            <thead>
              <tr>
                <th scope="col">{t("portal.date")}</th>
                <th scope="col">{t("portal.entry")}</th>
                <th scope="col">{t("portal.change")}</th>
              </tr>
            </thead>
            <tbody>
              {[...view.history].reverse().map((h) => (
                <tr key={h.seq}>
                  <td>
                    <DateTime value={h.signedAt} />
                  </td>
                  <td>
                    {t(`kind.${h.kind}`)}{" "}
                    <span className="small muted">
                      #<Num value={h.seq} />
                    </span>
                    {h.reversedBy !== undefined && (
                      <div className="small">{t("portal.reversed", { seq: h.reversedBy })}</div>
                    )}
                  </td>
                  <td>{h.delta === 0n ? "" : <Money paisa={h.delta} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
