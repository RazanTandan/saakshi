/**
 * J11 from the cooperative's side: a MANAGER proposes adding a staff member's enrolled key
 * (GOV_ADD_KEY) or revoking an active one (GOV_REVOKE_KEY). Two GOVERNORs from different
 * organisations approve in their own oversight app; adding then waits out its time-lock,
 * revoking does not (Spec 02 §5). The manager executes from the proposal page.
 */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { ulid } from "../lib/signer.ts";
import type { ProposalView, StaffListItem } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { ErrorText, Loading } from "../ui/common.tsx";
import { IntentStatus, useIntent } from "../ui/intent.tsx";
import { NeedsSigner } from "../ui/Layout.tsx";

export const REVOKE_REASONS = ["KEY_COMPROMISED", "LEFT_ORGANISATION", "ROTATION", "OTHER"];

/** A fresh, unique key id for a person: k_<person>_<10 base32 chars of time and randomness>. */
export function newKeyId(personId: string): string {
  return `k_${personId}_${ulid().slice(-10).toLowerCase()}`;
}

function StaffRow({ s, openGov }: { s: StaffListItem; openGov: ProposalView[] }) {
  const { t } = useTranslation();
  const intent = useIntent();
  const [reason, setReason] = useState(REVOKE_REASONS[0] ?? "OTHER");
  const open = openGov.find(
    (p) =>
      (p.action.type === "GOV_ADD_KEY" && p.action["personId"] === s.personId) ||
      (p.action.type === "GOV_REVOKE_KEY" && s.keyId !== null && p.action["keyId"] === s.keyId),
  );

  const proposeAdd = () =>
    intent.run("PROPOSE", {
      action: {
        type: "GOV_ADD_KEY",
        keyId: newKeyId(s.personId),
        publicKey: s.publicKey,
        role: s.role,
        personId: s.personId,
        orgId: "COOP",
        ...(s.branchId === null ? {} : { branchId: s.branchId }),
      },
    });
  const proposeRevoke = () =>
    intent.run("PROPOSE", {
      action: { type: "GOV_REVOKE_KEY", keyId: s.keyId, reasonCode: reason },
    });

  return (
    <tr role="row" aria-label={s.displayName}>
      <td role="cell">
        {s.displayName}
        <br />
        <span className="small muted">{s.username}</span>
      </td>
      <td role="cell">{t(`role.${s.role}`)}</td>
      <td role="cell" data-testid="key-status">
        {t(`keys.keyStatus.${s.keyStatus}`)}
        {s.keyId !== null && (
          <>
            <br />
            <code className="small">{s.keyId}</code>
          </>
        )}
      </td>
      <td role="cell">
        {open !== undefined ? (
          <Link to={`/proposals/${String(open.seq)}`}>{t("keys.open", { seq: open.seq })}</Link>
        ) : intent.state.phase === "idle" || intent.state.phase === "error" ? (
          <NeedsSigner>
            {s.keyStatus === "PENDING" && (
              <button type="button" disabled={intent.busy} onClick={() => void proposeAdd()}>
                {t("keys.proposeAdd")}
              </button>
            )}
            {s.keyStatus === "ACTIVE" && (
              <span className="cancel">
                <select
                  aria-label={t("keys.reason")}
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                  }}
                >
                  {REVOKE_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {t(`keys.reasons.${r}`)}
                    </option>
                  ))}
                </select>
                <button type="button" disabled={intent.busy} onClick={() => void proposeRevoke()}>
                  {t("keys.proposeRevoke")}
                </button>
              </span>
            )}
          </NeedsSigner>
        ) : null}
        <IntentStatus state={intent.state} />
      </td>
    </tr>
  );
}

export function StaffKeysPage() {
  const { t } = useTranslation();
  const { api } = useSession();
  const staff = useQuery({
    queryKey: ["staff"],
    queryFn: () => api.get<{ items: StaffListItem[] }>("/v1/staff"),
    staleTime: 0, // an enrolment or a key change may have happened in another browser
  });
  // Live key proposals ("open" and "ready" are separate filters).
  const live = useQuery({
    queryKey: ["proposals", "live-gov"],
    queryFn: async () => {
      const [open, ready] = await Promise.all(
        ["open", "ready"].map((st) =>
          api.get<{ items: ProposalView[] }>(`/v1/proposals?status=${st}&limit=100`),
        ),
      );
      return [...(open?.items ?? []), ...(ready?.items ?? [])].filter((p) =>
        p.action.type.startsWith("GOV_"),
      );
    },
    staleTime: 0,
  });
  return (
    <main className="page">
      <h1>{t("keys.title")}</h1>
      <p>{t("keys.intro")}</p>
      {(staff.isPending || live.isPending) && <Loading />}
      <ErrorText error={staff.error ?? live.error} />
      {staff.isSuccess && live.isSuccess && (
        <table role="table" className="stacked">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">
                {t("keys.person")}
              </th>
              <th role="columnheader" scope="col">
                {t("keys.role")}
              </th>
              <th role="columnheader" scope="col">
                {t("keys.status")}
              </th>
              <th role="columnheader" scope="col">
                <span className="visually-hidden">{t("proposals.status")}</span>
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {staff.data.items.map((s) => (
              <StaffRow key={s.id} s={s} openGov={live.data} />
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
