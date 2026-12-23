/**
 * Signing an entry and following it to the ledger, as one hook and one status line, so every
 * page shows the same states: signing → pending → witnessed / rejected / not yet confirmed.
 */
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SignedJson } from "@saakshi/shared";
import { ApiError } from "../lib/api.ts";
import { submitIntent, trackIntent, type EventFeed, type Outcome } from "../lib/intents.ts";
import { signIntent } from "../lib/signer.ts";
import { useSession } from "../session.tsx";
import { ErrorText } from "./common.tsx";

export const EventsContext = createContext<EventFeed | undefined>(undefined);

export type IntentState =
  | { phase: "idle" }
  | { phase: "pending"; intentId: string; seq: number; warning?: string }
  | { phase: "done"; intentId: string; outcome: Outcome }
  | { phase: "error"; error: unknown };

export function useIntent(timeoutMs?: number) {
  const { api, signer } = useSession();
  const events = useContext(EventsContext);
  const queryClient = useQueryClient();
  const [state, setState] = useState<IntentState>({ phase: "idle" });

  const run = useCallback(
    async (kind: SignedJson["kind"], body: Record<string, unknown>): Promise<Outcome | null> => {
      if (signer === null) return null;
      try {
        const intent = signIntent(signer, kind, body);
        const accepted = await submitIntent(api, intent);
        setState({
          phase: "pending",
          intentId: accepted.intentId,
          seq: accepted.seq,
          ...(accepted.warning === undefined ? {} : { warning: accepted.warning }),
        });
        const outcome = await trackIntent(api, accepted, {
          ...(events === undefined ? {} : { events }),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        });
        setState({ phase: "done", intentId: accepted.intentId, outcome });
        await queryClient.invalidateQueries();
        return outcome;
      } catch (error) {
        setState({ phase: "error", error });
        return null;
      }
    },
    [api, signer, events, queryClient, timeoutMs],
  );

  const reset = useCallback(() => {
    setState({ phase: "idle" });
  }, []);

  return { state, run, reset, busy: state.phase === "pending" };
}

/** The settled outcome is committed. */
export const isCommitted = (s: IntentState): boolean =>
  s.phase === "done" && s.outcome.status === "committed";

export function IntentStatus({ state }: { state: IntentState }) {
  const { t } = useTranslation();
  const total = useSession().network?.witnesses.length ?? 3;
  if (state.phase === "idle") return null;
  if (state.phase === "error") return <ErrorText error={state.error} />;
  if (state.phase === "pending") {
    return (
      <div className="status status-pending" role="status">
        <strong>⏳ {t("status.pending")}</strong>{" "}
        <span className="muted">{t("common.seq", { seq: state.seq })}</span>
        {state.warning === "witness-quorum-unavailable" && <p>{t("banner.quorum")}</p>}
      </div>
    );
  }
  const o = state.outcome;
  if (o.status === "committed") {
    return (
      <div className="status status-ok" role="status">
        <strong>✅ {t("status.committed")}</strong>{" "}
        <span className="muted">
          {t("common.seq", { seq: o.seq })} ·{" "}
          {t("status.witnessed", { count: o.cosignatures, total })}
        </span>
      </div>
    );
  }
  if (o.status === "rejected") {
    return (
      <div className="status status-bad" role="alert">
        <strong>✖ {t("status.rejected")}</strong>{" "}
        <ErrorText error={new ApiError(422, { code: o.code })} />
      </div>
    );
  }
  return (
    <div className="status status-pending" role="status">
      <strong>⏳ {t("status.pending")}</strong>{" "}
      <span className="muted">{t("common.seq", { seq: o.seq })}</span>
      <p>{t("status.timeout")}</p>
    </div>
  );
}
