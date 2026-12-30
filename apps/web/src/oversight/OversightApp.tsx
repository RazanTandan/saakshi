/**
 * The oversight app for REGULATOR, AUDITOR and GOVERNOR staff (Spec 01 J5, J6, J10, J11, J13).
 * Served by their own witness and reading only witness data, it shows the dashboard (totals,
 * flagged proposals from the moment they are proposed, cash-count differences, alerts) and lets
 * them approve and veto with keys that never leave this browser.
 */
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import type { i18n as I18n } from "i18next";
import { I18nextProvider, useTranslation } from "react-i18next";
import { canApprove } from "@saakshi/rules";
import type { SignedJson } from "@saakshi/shared";
import { ApiError } from "../lib/api.ts";
import { fetchDemo, type DemoInfo, type DemoLoginReply } from "../lib/demo.ts";
import { submitIntent, trackIntent, type Outcome } from "../lib/intents.ts";
import {
  BadKeyFileError,
  decryptKey,
  encryptKey,
  keyStore,
  PBKDF2_ITERATIONS,
  WrongPasswordError,
  type StoredKey,
} from "../lib/keystore.ts";
import { signIntent, type Signer } from "../lib/signer.ts";
import { DemoBanner } from "../ui/DemoBanner.tsx";
import { DateTime, Field, LanguageSwitch, Loading, Money, shortRef } from "../ui/format.tsx";
import { Mark } from "../ui/icons.tsx";
import {
  asProposal,
  deliverVeto,
  endpoints,
  identify,
  KeyRefusedError,
  operatorTokens,
  parseKeyFile,
  sequencerApi,
  signVeto,
  type Alert,
  type LargeWithdrawal,
  type Endpoints,
  type FetchJson,
  type Identity,
  type OversightConfig,
  type Summary,
  type VetoDelivery,
  type WitnessProposal,
} from "./client.ts";

export const VETO_REASONS = [
  "SUSPICIOUS",
  "RELATED_PARTY_CONCERN",
  "EXPOSURE_CONCERN",
  "DOCUMENTS_MISSING",
] as const;

export const defaultFetchJson: FetchJson = async (url, token) => {
  const res = await fetch(url, {
    credentials: "omit",
    cache: "no-store",
    ...(token === undefined ? {} : { headers: { authorization: `Bearer ${token}` } }),
  });
  if (!res.ok) throw new ApiError(res.status, { code: `http-${String(res.status)}` });
  return (await res.json()) as unknown;
};

export interface OversightProps {
  i18n: I18n;
  /** The page's own URL; the witness API and witness URLs resolve against it. */
  pageUrl?: string;
  fetchJson?: FetchJson;
  /** Used for writes (the sequencer and POST /v1/vetoes). */
  fetch?: typeof fetch;
  /** Tests lower these. */
  kdfIterations?: number;
  pollMs?: number;
}

export function OversightApp({ i18n, ...rest }: OversightProps) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 1_000 } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <Oversight {...rest} />
      </I18nextProvider>
    </QueryClientProvider>
  );
}

interface Ctx {
  pageUrl: string;
  e: Endpoints;
  config: OversightConfig;
  fetchJson: FetchJson;
  fetchImpl: typeof fetch | undefined;
  pollMs: number;
}

interface Session {
  who: Identity;
  signer: Signer;
}

function Oversight({
  pageUrl = location.href,
  fetchJson = defaultFetchJson,
  fetch: fetchImpl,
  kdfIterations = PBKDF2_ITERATIONS,
  pollMs = 5_000,
}: Omit<OversightProps, "i18n">) {
  const { t } = useTranslation();
  const [session, setSession] = useState<Session | null>(null);
  const self = new URL("../", pageUrl).href;
  const [token, setToken] = useState<string | null>(() => operatorTokens.get(self));
  const config = useQuery({
    queryKey: ["network"],
    queryFn: async () =>
      (await fetchJson(new URL("../v1/network", pageUrl).href)) as OversightConfig,
  });
  const ctx: Ctx | null =
    config.data === undefined
      ? null
      : {
          pageUrl,
          e: endpoints(config.data, pageUrl),
          config: config.data,
          fetchJson,
          fetchImpl,
          pollMs,
        };
  const sequencer = ctx?.e.sequencer ?? null;
  const demo = useQuery({
    queryKey: ["demo", sequencer],
    queryFn: () => (sequencer === null ? null : fetchDemo(sequencer, fetchImpl)),
    enabled: ctx !== null,
    staleTime: Infinity,
  });

  return (
    <div className="oversight">
      <header className="topbar">
        <strong className="brand">
          <Mark />
          {t("oversight.title")}
        </strong>
        {session !== null && (
          <div className="who">
            <span data-testid="who">
              {session.who.personId} · {t(`role.${session.who.role}`)} · {session.who.keyId}
            </span>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setSession(null);
              }}
            >
              {t("oversight.lock")}
            </button>
          </div>
        )}
        <LanguageSwitch />
      </header>
      <DemoBanner demo={demo.data} />
      <main className="page">
        {config.isPending && <Loading />}
        {config.isError && (
          <p className="error" role="alert">
            {t("oversight.unavailable")}
          </p>
        )}
        {ctx !== null && (
          <>
            <p className="small muted">
              {t("oversight.servedBy", { witness: t(`portal.witness.${ctx.config.self}`) })}
            </p>
            {ctx.config.operatorTokenRequired === true && token === null ? (
              <OperatorToken
                ctx={ctx}
                onToken={(accepted) => {
                  operatorTokens.set(self, accepted);
                  setToken(accepted);
                }}
              />
            ) : session === null ? (
              <SignIn
                ctx={ctx}
                demo={demo.data ?? null}
                kdfIterations={kdfIterations}
                onSignedIn={setSession}
              />
            ) : (
              <Dashboard
                ctx={ctx}
                session={session}
                token={token ?? undefined}
                onTokenRefused={() => {
                  operatorTokens.clear(self);
                  setToken(null);
                }}
              />
            )}
          </>
        )}
      </main>
      <p className="demo-note">{t("common.synthetic")}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sign-in: a key file checked against this witness's registry, kept encrypted in IndexedDB

function useKeyErrorText(): (err: unknown) => string {
  const { t } = useTranslation();
  return (err) => {
    if (err instanceof BadKeyFileError) return t("key.badFile");
    if (err instanceof WrongPasswordError) return t("key.wrongPassword");
    if (err instanceof KeyRefusedError) return t(`oversight.refused.${err.reason}`);
    if (err instanceof ApiError && err.status === 409) return t("demo.keyGone");
    if (err instanceof ApiError && err.status === 429) return t("rejection.rate-limited");
    return t("common.unknownError", { message: err instanceof Error ? err.message : String(err) });
  };
}

/**
 * A standalone witness shows its dashboard only to its operator's people (Spec 03 §9). The token
 * is checked against the witness before the key is asked for.
 */
function OperatorToken({ ctx, onToken }: { ctx: Ctx; onToken: (token: string) => void }) {
  const { t } = useTranslation();
  const errorText = useKeyErrorText();
  const [value, setValue] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: SyntheticEvent) {
    e.preventDefault();
    const token = value.trim();
    setBusy(true);
    setError(null);
    try {
      await ctx.fetchJson(`${ctx.e.self}v1/summary`, token);
      onToken(token);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <section className="narrow">
      <h1>{t("oversight.tokenTitle")}</h1>
      <p>{t("oversight.tokenWhy")}</p>
      {error !== null && (
        <p className="error" role="alert">
          {error instanceof ApiError && error.status === 401
            ? t("oversight.tokenRefused")
            : errorText(error)}
        </p>
      )}
      <form className="card" onSubmit={(e) => void submit(e)}>
        <Field label={t("oversight.tokenLabel")} hint={t("oversight.tokenHint")}>
          <input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
            }}
          />
        </Field>
        <button type="submit" className="primary" disabled={busy || !/^[!-~]+$/.test(value.trim())}>
          {t("oversight.tokenSubmit")}
        </button>
      </form>
    </section>
  );
}

function SignIn({
  ctx,
  demo,
  kdfIterations,
  onSignedIn,
}: {
  ctx: Ctx;
  demo: DemoInfo | null;
  kdfIterations: number;
  onSignedIn: (s: Session) => void;
}) {
  const { t } = useTranslation();
  const errorText = useKeyErrorText();
  const [stored, setStored] = useState<StoredKey[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [password, setPassword] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void keyStore.all().then((all) => {
      setStored(all.filter((k) => k.keyId !== null));
      setChosen(all[0]?.personId ?? "");
    });
  }, []);

  const signInWith = async (secretKey: Uint8Array, keyId: string): Promise<Identity> => {
    const who = await identify({ keyId, secretKey }, ctx.e.self, ctx.fetchJson);
    onSignedIn({ who, signer: { logId: ctx.config.logId, keyId: who.keyId, secretKey } });
    return who;
  };

  // The public demo: this witness's personas sign in with the key the demo hands out (in memory).
  const home = `/w/${ctx.config.self}/oversight/`;
  const personas = demo?.personas.filter((p) => p.app === home) ?? [];
  async function demoSignIn(personId: string) {
    if (ctx.e.sequencer === null) return;
    setBusy(true);
    setError(null);
    try {
      const res = await (ctx.fetchImpl ?? fetch)(`${ctx.e.sequencer}/v1/demo/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ persona: personId }),
      });
      const body = (await res.json()) as Record<string, unknown>;
      if (!res.ok) throw new ApiError(res.status, body);
      const parsed = parseKeyFile(JSON.stringify((body as unknown as DemoLoginReply).keyFile));
      await signInWith(parsed.secretKey, parsed.keyId);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }
  const asked = useRef(false);
  const wanted = new URL(ctx.pageUrl).searchParams.get("persona");
  useEffect(() => {
    if (asked.current || wanted === null || !personas.some((p) => p.personId === wanted)) return;
    asked.current = true;
    void demoSignIn(wanted);
  });

  async function unlock(e: SyntheticEvent) {
    e.preventDefault();
    const record = stored?.find((k) => k.personId === chosen);
    if (record === undefined || record.keyId === null) return;
    setBusy(true);
    setError(null);
    try {
      await signInWith(await decryptKey(record, password), record.keyId);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  async function importFile(e: SyntheticEvent) {
    e.preventDefault();
    if (file === null) return;
    setBusy(true);
    setError(null);
    try {
      const parsed = parseKeyFile(await file.text());
      const who = await identify(parsed, ctx.e.self, ctx.fetchJson);
      const record = await encryptKey(
        parsed.secretKey,
        newPassword,
        { personId: who.personId, keyId: who.keyId },
        kdfIterations,
      );
      await keyStore.put(record);
      await signInWith(parsed.secretKey, who.keyId);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  if (stored === null) return <Loading />;
  return (
    <section className="narrow">
      <h1>{t("oversight.signInTitle")}</h1>
      <p>{t("oversight.signInWhy")}</p>
      {error !== null && (
        <p className="error" role="alert">
          {errorText(error)}
        </p>
      )}
      {personas.length > 0 && (
        <section className="card" aria-labelledby="demo-title">
          <h2 id="demo-title">{t("demo.title")}</h2>
          <p className="small">{t("demo.intro")}</p>
          <ul className="personas">
            {personas.map((p) => (
              <li key={p.personId}>
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => void demoSignIn(p.personId)}
                >
                  {t("demo.signInAs", { name: `${p.displayName} (${t(`role.${p.role}`)})` })}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {stored.length > 0 && (
        <form className="card" onSubmit={(e) => void unlock(e)}>
          <h2>{t("key.unlockTitle")}</h2>
          <Field label={t("oversight.storedKey")}>
            <select
              value={chosen}
              onChange={(e) => {
                setChosen(e.target.value);
              }}
            >
              {stored.map((k) => (
                <option key={k.personId} value={k.personId}>
                  {k.personId} ({k.keyId})
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("login.password")}>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </Field>
          <button type="submit" className="primary" disabled={busy}>
            {t("key.unlock")}
          </button>
        </form>
      )}
      <form className="card" onSubmit={(e) => void importFile(e)}>
        <h2>{t("key.importTitle")}</h2>
        <p className="small">{t("oversight.importHint")}</p>
        <Field label={t("key.importTitle")}>
          <input
            type="file"
            accept="application/json,.json"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
            }}
          />
        </Field>
        <Field label={t("oversight.newPassword")} hint={t("oversight.newPasswordHint")}>
          <input
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={newPassword}
            onChange={(e) => {
              setNewPassword(e.target.value);
            }}
          />
        </Field>
        <button
          type="submit"
          className="primary"
          disabled={busy || file === null || newPassword.length < 8}
        >
          {t("key.importButton")}
        </button>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Dashboard

function Dashboard({
  ctx,
  session,
  token,
  onTokenRefused,
}: {
  ctx: Ctx;
  session: Session;
  token: string | undefined;
  /** The witness no longer accepts the token (it was changed): ask for the new one. */
  onTokenRefused: () => void;
}) {
  const { t } = useTranslation();
  const { e, fetchJson, pollMs } = ctx;
  const summary = useQuery({
    queryKey: ["summary"],
    queryFn: async () => (await fetchJson(`${e.self}v1/summary`, token)) as Summary,
    refetchInterval: pollMs,
  });
  // All proposals: the ones this person acted on stay listed, with their outcome, after they
  // close (a vetoed proposal would otherwise vanish the moment the veto is witnessed).
  const proposals = useQuery({
    queryKey: ["proposals"],
    queryFn: async () =>
      ((await fetchJson(`${e.self}v1/proposals`, token)) as { proposals: WitnessProposal[] })
        .proposals,
    refetchInterval: pollMs,
  });
  const [touched, setTouched] = useState<ReadonlySet<number>>(new Set());
  const onAct = (seq: number) => {
    setTouched((prev) => new Set(prev).add(seq));
  };
  const alerts = useQuery({
    queryKey: ["alerts"],
    queryFn: async () =>
      ((await fetchJson(`${e.self}v1/alerts`, token)) as { alerts: Alert[] }).alerts,
    // Less often (the summary already carries the count), so that two open dashboards stay under
    // a public witness's 60 reads per minute.
    refetchInterval: pollMs * 3,
  });
  const refused = [summary, proposals, alerts].some(
    (q) => q.error instanceof ApiError && q.error.status === 401,
  );
  useEffect(() => {
    if (refused) onTokenRefused();
  }, [refused, onTokenRefused]);
  // Flagged first, then the newest.
  const open = (proposals.data ?? [])
    .filter((p) => p.status === "OPEN" || touched.has(p.seq))
    .sort((a, b) => Number(b.flags.length > 0) - Number(a.flags.length > 0) || b.seq - a.seq);
  const s = summary.data;
  const variances = s?.cashVariances ?? [];

  return (
    <>
      <h1>{t("oversight.dashboard")}</h1>
      {e.sequencer === null && (
        <p className="banner banner-warn" role="alert">
          {t("oversight.noSequencer")}
        </p>
      )}
      {s === undefined ? (
        <Loading />
      ) : (
        <dl className="tiles" data-testid="summary">
          <div>
            <dt>{t("oversight.ledgerSize")}</dt>
            <dd>{s.size}</dd>
          </div>
          <div>
            <dt>{t("oversight.accounts")}</dt>
            <dd>{s.accounts}</dd>
          </div>
          <div>
            <dt>{t("oversight.deposits")}</dt>
            <dd>
              <Money paisa={s.totalBalancesPaisa} />
            </dd>
          </div>
          <div>
            <dt>{t("oversight.loans")}</dt>
            <dd>
              <Money paisa={s.loansOutstandingPaisa} />
            </dd>
          </div>
          <div>
            <dt>{t("oversight.openProposals")}</dt>
            <dd>{s.openProposals}</dd>
          </div>
          <div className={s.flaggedOpenProposals > 0 ? "attention" : ""}>
            <dt>{t("oversight.flagged")}</dt>
            <dd data-testid="flagged-count">{s.flaggedOpenProposals}</dd>
          </div>
          <div className={s.alerts > 0 ? "attention" : ""}>
            <dt>{t("oversight.alertCount")}</dt>
            <dd>{s.alerts}</dd>
          </div>
        </dl>
      )}

      <h2>{t("oversight.alerts")}</h2>
      {(alerts.data ?? []).length === 0 ? (
        <p className="muted">{t("oversight.noAlerts")}</p>
      ) : (
        <ul data-testid="alerts">
          {(alerts.data ?? []).map((a) => (
            <AlertItem
              key={a.id}
              a={a}
              proposals={proposals.data ?? []}
              now={proposals.dataUpdatedAt}
            />
          ))}
        </ul>
      )}

      <h2>{t("oversight.proposals")}</h2>
      {proposals.isPending && <Loading />}
      {proposals.isSuccess && open.length === 0 && <p className="muted">{t("proposals.empty")}</p>}
      <ul className="proposals">
        {open.map((p) => (
          <ProposalCard
            key={p.seq}
            p={p}
            ctx={ctx}
            session={session}
            onAct={onAct}
            now={proposals.dataUpdatedAt}
          />
        ))}
      </ul>

      <h2>{t("oversight.variances")}</h2>
      {variances.length === 0 ? (
        <p className="muted">{t("oversight.noVariances")}</p>
      ) : (
        <table data-testid="variances">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">{t("cashCount.branch")}</th>
              <th scope="col">{t("oversight.expected")}</th>
              <th scope="col">{t("oversight.counted")}</th>
              <th scope="col">{t("oversight.difference")}</th>
            </tr>
          </thead>
          <tbody>
            {variances.map((v) => (
              <tr key={v.seq}>
                <td>{v.seq}</td>
                <td>{v.branchId}</td>
                <td className="num">
                  <Money paisa={v.expected} />
                </td>
                <td className="num">
                  <Money paisa={v.counted} />
                </td>
                <td className="num">
                  <Money paisa={BigInt(v.counted) - BigInt(v.expected)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function AlertItem({ a, proposals, now }: { a: Alert; proposals: WitnessProposal[]; now: number }) {
  const { t } = useTranslation();
  const large = a.type === "LARGE_WITHDRAWAL_APPROVED" ? (a.evidence as LargeWithdrawal) : null;
  const p = large === null ? undefined : proposals.find((x) => x.seq === large.proposalSeq);
  return (
    <li className={`alert alert-${a.severity}`}>
      <strong>{large === null ? a.type : t("oversight.largeApproved")}</strong> ·{" "}
      {t(`oversight.severity.${a.severity}`)} · <DateTime value={a.at} />
      {large !== null && (
        <>
          <br />
          {t("proposals.detail", { seq: large.proposalSeq })} · <Money paisa={large.amountPaisa} />
          <br />
          {t("oversight.approvedBy", {
            proposer: large.proposedBy,
            approvers: large.approvedBy.join(", "),
          })}
          <br />
          {p?.status === "OPEN" ? (
            now < Date.parse(large.vetoUntil) ? (
              <a href={`#proposal-${String(p.seq)}`}>
                {t("oversight.stillVetoable")} <DateTime value={large.vetoUntil} />
              </a>
            ) : (
              t("oversight.vetoClosed")
            )
          ) : (
            p !== undefined && t(`portal.proposalStatus.${p.status}`)
          )}
        </>
      )}
    </li>
  );
}

type ActionState =
  | { phase: "idle" }
  | { phase: "pending"; seq: number; delivery?: VetoDelivery }
  | { phase: "done"; outcome: Outcome; delivery?: VetoDelivery }
  | { phase: "error"; error: unknown };

function useSignedAction(ctx: Ctx, session: Session) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<ActionState>({ phase: "idle" });
  const api = sequencerApi(ctx.e, ctx.fetchImpl);

  async function run(kind: SignedJson["kind"], body: Record<string, unknown>) {
    if (api === null) return;
    try {
      const intent =
        kind === "VETO"
          ? signVeto(session.signer, Number(body["proposalSeq"]), String(body["reasonCode"]))
          : signIntent(session.signer, kind, body);
      const [accepted, delivery] = await Promise.all([
        submitIntent(api, intent),
        kind === "VETO" ? deliverVeto(intent, ctx.e, ctx.fetchImpl) : Promise.resolve(undefined),
      ]);
      const extra = delivery === undefined ? {} : { delivery };
      setState({ phase: "pending", seq: accepted.seq, ...extra });
      const outcome = await trackIntent(api, accepted, { pollMs: 500 });
      setState({ phase: "done", outcome, ...extra });
      await queryClient.invalidateQueries();
    } catch (error) {
      setState({ phase: "error", error });
    }
  }
  return { state, run, busy: state.phase === "pending", possible: api !== null };
}

function ActionStatus({ state, total }: { state: ActionState; total: number }) {
  const { t, i18n } = useTranslation();
  if (state.phase === "idle") return null;
  const delivered =
    "delivery" in state
      ? Object.values(state.delivery.witnesses).filter((s) => s === 202 || s === 200).length
      : null;
  const deliveryLine =
    delivered === null ? null : (
      <p className="small" data-testid="veto-delivery">
        {t("oversight.vetoDelivered", { count: delivered, total })}
      </p>
    );
  if (state.phase === "error") {
    const code = state.error instanceof ApiError ? state.error.code : null;
    return (
      <p className="error" role="alert">
        {code !== null && i18n.exists(`rejection.${code}`)
          ? t(`rejection.${code}`)
          : t("common.unknownError", { message: String(state.error) })}
      </p>
    );
  }
  if (state.phase === "pending") {
    return (
      <div className="status status-pending" role="status">
        <strong>⏳ {t("status.pending")}</strong>
        {deliveryLine}
      </div>
    );
  }
  const o = state.outcome;
  return (
    <div
      className={`status ${o.status === "committed" ? "status-ok" : "status-bad"}`}
      role="status"
    >
      <strong>
        {o.status === "committed"
          ? `✅ ${t("status.committed")}`
          : o.status === "rejected"
            ? `✖ ${t("status.rejected")}: ${i18n.exists(`rejection.${o.code}`) ? t(`rejection.${o.code}`) : o.code}`
            : `⏳ ${t("status.timeout")}`}
      </strong>
      {deliveryLine}
    </div>
  );
}

function field(a: WitnessProposal["action"], key: string): string | undefined {
  const v = a[key];
  return typeof v === "string" ? v : undefined;
}

function ProposalCard({
  p,
  ctx,
  session,
  onAct,
  now,
}: {
  p: WitnessProposal;
  ctx: Ctx;
  session: Session;
  onAct: (seq: number) => void;
  /** When the list was fetched: the clock for approve and veto eligibility. */
  now: number;
}) {
  const { t } = useTranslation();
  const action = useSignedAction(ctx, session);
  const act = (kind: "APPROVE" | "VETO", body: Record<string, unknown>) => {
    onAct(p.seq);
    void action.run(kind, body);
  };
  const [reason, setReason] = useState<string>(VETO_REASONS[0]);
  const amount = field(p.action, "amountPaisa") ?? field(p.action, "countedPaisa");
  const account =
    field(p.action, "accountRef") ??
    field(p.action, "borrowerAccountRef") ??
    field(p.action, "oldAccountRef");
  const keyId = field(p.action, "keyId");
  const timelocked = p.eta > p.proposedAt;
  const mayApprove = canApprove(asProposal(p), session.who, now);
  const mayVeto = p.vetoBy.includes(session.who.role) && now < p.eta && p.status === "OPEN";
  const done = action.state.phase === "done" && action.state.outcome.status === "committed";

  return (
    <li
      className="card"
      id={`proposal-${String(p.seq)}`}
      aria-label={t("proposals.detail", { seq: p.seq })}
    >
      <div className="summary">
        <p className="summary-main">
          <strong>{t(`proposals.action.${p.action.type}`)}</strong>{" "}
          {amount !== undefined && <Money paisa={amount} />}
        </p>
        <p className="summary-meta">
          <strong>{t("proposals.detail", { seq: p.seq })}</strong>{" "}
          {account !== undefined && <code>{shortRef(account)}</code>}{" "}
          {keyId !== undefined && <code>{keyId}</code>}{" "}
          {p.flags.map((f) => (
            <span key={f} className="flag">
              {t(`proposals.flag.${f}`)}
            </span>
          ))}
        </p>
      </div>
      <p className="small muted">
        {t("oversight.proposedAt")} <DateTime value={p.proposedAt} /> · {p.proposerKey}
      </p>
      {p.status !== "OPEN" && (
        <p data-testid="closed-status">
          <strong>{t(`portal.proposalStatus.${p.status}`)}</strong>
        </p>
      )}
      <ul className="reqs">
        {p.required.map((r, i) => {
          const approved = p.approvals.filter((a) => a.slot === i).length;
          return (
            <li key={i} className={approved >= r.count ? "met" : ""}>
              {approved >= r.count ? "✔" : "○"}{" "}
              {t("proposals.requirement", { role: t(`role.${r.role}`), approved, count: r.count })}
            </li>
          );
        })}
      </ul>
      {timelocked && (
        <p className="small muted" data-testid="veto-window">
          {p.vetoBy.length > 0
            ? t("oversight.vetoUntil", { roles: p.vetoBy.map((r) => t(`role.${r}`)).join(", ") })
            : t("proposals.executesAfter", { time: "" })}{" "}
          <DateTime value={p.eta} />
        </p>
      )}
      <ActionStatus state={action.state} total={ctx.e.witnesses.length} />
      {action.possible && !done && (mayApprove || mayVeto) && (
        <div className="row decide">
          {mayApprove && (
            <button
              type="button"
              className="primary"
              disabled={action.busy}
              onClick={() => {
                act("APPROVE", { proposalSeq: p.seq });
              }}
            >
              {t("proposals.approve")}
            </button>
          )}
          {mayVeto && (
            <span className="cancel">
              <select
                aria-label={t("oversight.vetoReason")}
                value={reason}
                onChange={(ev) => {
                  setReason(ev.target.value);
                }}
              >
                {VETO_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {t(`oversight.reasons.${r}`)}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="danger"
                disabled={action.busy}
                onClick={() => {
                  act("VETO", { proposalSeq: p.seq, reasonCode: reason });
                }}
              >
                {t("oversight.veto")}
              </button>
            </span>
          )}
        </div>
      )}
    </li>
  );
}
