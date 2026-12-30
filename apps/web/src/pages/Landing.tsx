/**
 * The entry page around the sign-in: says first that this is a concept project, then what it
 * solves, and lets a visitor try to alter a record. `children` is the way in (demo personas, or
 * the sign-in form).
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { landing, type LandingText } from "../i18n/landing.ts";
import { formatPaisa } from "../lib/money.ts";
import { LanguageSwitch, useLocale } from "../ui/format.tsx";
import { Icon, Mark } from "../ui/icons.tsx";
import { STEP_ART } from "./StepArt.tsx";

const REPO = "https://github.com/RazanTandan/saakshi";
const TRUE_PAISA = 500_000n;
const FALSE_PAISA = 90_000_000n;

/** An illustration, not live data: change the amount and the witnesses' signatures stop matching. */
function RecordSlip({ text }: { text: LandingText["slip"] }) {
  const locale = useLocale();
  const [altered, setAltered] = useState(false);
  return (
    <figure className={altered ? "slip altered" : "slip"} aria-label={text.label}>
      <figcaption>
        <span>{text.label}</span>
        <span>{text.entry}</span>
      </figcaption>
      <p className="slip-kind">{text.kind}</p>
      <p className="slip-amount money">{formatPaisa(altered ? FALSE_PAISA : TRUE_PAISA, locale)}</p>
      <div className="seals">
        {text.witnesses.map((w) => (
          <div key={w} className="seal">
            <svg viewBox="0 0 48 48" aria-hidden="true">
              <circle cx="24" cy="24" r="21" />
              <circle cx="24" cy="24" r="16" />
              <path d={altered ? "M18 18l12 12M30 18 18 30" : "M16.5 24.5l5 5 10-11"} />
            </svg>
            <strong>{w}</strong>
            <span>{altered ? text.broken : text.signed}</span>
          </div>
        ))}
      </div>
      <p className="slip-verdict" role="status">
        {altered ? text.bad : text.good}
      </p>
      <button
        type="button"
        onClick={() => {
          setAltered(!altered);
        }}
      >
        {altered ? text.restore : text.tamper}
      </button>
    </figure>
  );
}

export function Landing({
  demo,
  notice,
  children,
}: {
  demo: boolean;
  /** Shown above everything, e.g. that the session ended. */
  notice: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const text = landing[locale];
  const amount = formatPaisa(TRUE_PAISA, locale).replace(/\.(00|००)$/, "");
  return (
    <div className="landing">
      {notice}
      <header className="landing-hero">
        <div className="concept">
          <p className="wrap">
            <strong>{text.concept}</strong>
            <span>{text.conceptLong}</span>
          </p>
        </div>
        <div className="wrap landing-bar">
          <span className="brand">
            <Mark />
            {t("common.appName")}
          </span>
          <nav aria-label={t("common.appName")}>
            <a href="#problem">{text.nav.problem}</a>
            <a href="#how">{text.nav.how}</a>
            <a href="#enter">{text.nav.enter}</a>
          </nav>
          <LanguageSwitch />
        </div>
        <div className="wrap hero-grid">
          <div>
            <h1>{text.title}</h1>
            <p className="lead">{text.lead}</p>
            <div className="row">
              <a className="button accent" href="#enter">
                {demo ? text.ctaDemo : text.ctaSignIn}
                <Icon name="arrow" />
              </a>
              <a className="button ghost" href="#how">
                {text.ctaHow}
              </a>
            </div>
          </div>
          <RecordSlip text={text.slip} />
        </div>
      </header>

      <main>
        <section id="problem" className="wrap" aria-labelledby="problem-title">
          <div className="problem-head">
            <h2 id="problem-title">{text.problemTitle}</h2>
            <p>{text.problemLead}</p>
          </div>
          <div className="facts-row">
            {text.facts.map((f) => (
              <p key={f.href}>
                <strong>{f.figure}</strong>
                <span>{f.text}</span>{" "}
                <a href={f.href} rel="noreferrer">
                  {f.source}
                </a>
              </p>
            ))}
          </div>
          <table className="solves">
            <thead>
              <tr>
                <th scope="col">{text.before}</th>
                <th scope="col">{text.after}</th>
              </tr>
            </thead>
            <tbody>
              {text.solves.map((s) => (
                <tr key={s.problem}>
                  <th scope="row">{s.problem}</th>
                  <td>
                    <div className="answer">
                      <Icon name="check" />
                      <span>{s.answer}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section id="how" className="band" aria-labelledby="how-title">
          <div className="wrap">
            <h2 id="how-title">{text.howTitle}</h2>
            <ol className="steps">
              {text.steps.map((s, i) => {
                const StepArt = STEP_ART[i];
                return (
                  <li key={s.title}>
                    {StepArt !== undefined && <StepArt amount={amount} />}
                    <h3>{s.title}</h3>
                    <p>{s.text}</p>
                  </li>
                );
              })}
            </ol>
            <div className="limits">
              <h3>{text.limitsTitle}</h3>
              <ul>
                {text.limits.map((l, i) => (
                  <li key={l.title}>
                    <Icon name={i === 0 ? "cashCount" : "members"} />
                    <div>
                      <strong>{l.title}</strong>
                      <p>{l.text}</p>
                    </div>
                  </li>
                ))}
              </ul>
              <p>{text.limitsNote}</p>
            </div>
          </div>
        </section>

        <div id="enter" className="wrap">
          {children}
        </div>
      </main>

      <footer className="landing-foot">
        <div className="wrap">
          <p>
            <strong>{text.concept}.</strong> {text.about}
          </p>
          <p>
            <a href={REPO}>{text.code}</a>
            <a href={`${REPO}/blob/main/docs/case-study.md`}>{text.caseStudy}</a>
          </p>
        </div>
      </footer>
    </div>
  );
}
