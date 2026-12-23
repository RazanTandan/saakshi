/** Choose a member's account by searching names or member numbers, or paste a reference. */
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MemberSummary } from "../lib/types.ts";
import { useSession } from "../session.tsx";
import { Field, shortRef } from "./common.tsx";

const REF = /^[A-Za-z0-9_-]{43}$/;

export function AccountPicker({
  value,
  onChange,
}: {
  value: string;
  onChange: (accountRef: string) => void;
}) {
  const { t } = useTranslation();
  const { api } = useSession();
  const [text, setText] = useState(value);
  const [chosen, setChosen] = useState<MemberSummary | null>(null);
  const listId = useId();
  const q = text.trim();
  const search = useQuery({
    queryKey: ["members", "search", q],
    queryFn: () => api.get<{ items: MemberSummary[] }>(`/v1/members?q=${encodeURIComponent(q)}`),
    enabled: q.length >= 2 && !REF.test(q) && chosen === null,
  });

  return (
    <div className="picker">
      <Field label={t("money.accountRef")} hint={t("money.accountHint")}>
        <input
          name="account"
          value={text}
          autoComplete="off"
          aria-controls={listId}
          onChange={(e) => {
            const v = e.target.value;
            setText(v);
            setChosen(null);
            onChange(REF.test(v.trim()) ? v.trim() : "");
          }}
        />
      </Field>
      {chosen !== null && (
        <p className="chosen">
          {chosen.memberNo} · {chosen.fullName} · <code>{shortRef(chosen.accountRef)}</code>
        </p>
      )}
      {chosen === null && (search.data?.items.length ?? 0) > 0 && (
        <ul id={listId} className="options" aria-label={t("money.chooseMember")}>
          {search.data?.items.map((m) => (
            <li key={m.id}>
              <button
                type="button"
                disabled={m.status !== "OPEN"}
                onClick={() => {
                  setChosen(m);
                  setText(m.memberNo);
                  onChange(m.accountRef);
                }}
              >
                {m.memberNo} · {m.fullName}{" "}
                <span className="muted">({t(`account.status.${m.status}`)})</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
