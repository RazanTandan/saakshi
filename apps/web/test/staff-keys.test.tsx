/**
 * Step 7.3: a manager proposes revoking and adding staff keys (J11); governors approve with
 * their own keys (no coop session). Uses teller2, whom no other test signs in as.
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { ed25519 } from "@noble/curves/ed25519.js";
import { base64urlnopad } from "@scure/base";
import { afterEach, describe, expect, it } from "vitest";
import { Api } from "../src/lib/api.ts";
import type { ProposalView } from "../src/lib/types.ts";
import { serverFetch } from "./client.ts";
import { StaffApi } from "./staff-api.ts";
import { passwordOf, renderApp, signIn } from "./ui.tsx";

afterEach(() => {
  cleanup();
});

const WITNESSED = { timeout: 15_000 };

async function liveGov(api: StaffApi, type: string): Promise<ProposalView> {
  const { items } = await api.api.get<{ items: ProposalView[] }>(
    "/v1/proposals?status=open&limit=100",
  );
  const p = items.find(
    (i) => i.action.type === type && JSON.stringify(i.action).includes("teller2"),
  );
  if (p === undefined) throw new Error(`no open ${type}`);
  return p;
}

describe("staff keys (step 7.3)", () => {
  it(
    "revokes a teller's key at once, then proposes the new key behind its time-lock",
    { timeout: 90_000 },
    async () => {
      const manager = await StaffApi.signIn("manager1");
      let s = await renderApp("/");
      await signIn(s.user, "manager1");
      await s.user.click(screen.getByRole("link", { name: "Staff keys" }));
      let row = await screen.findByRole("row", { name: "Bina Teller" });
      expect(within(row).getByTestId("key-status").textContent).toContain("Active");
      await s.user.selectOptions(within(row).getByLabelText("Reason"), "KEY_COMPROMISED");
      await s.user.click(within(row).getByRole("button", { name: "Propose revoking" }));
      await within(row).findByText("✅ Witnessed", { selector: "strong" }, WITNESSED);

      // Two governors from different organisations approve; revocation has no time-lock.
      const revoke = await liveGov(manager, "GOV_REVOKE_KEY");
      expect(revoke.eta).toBe(revoke.proposedAt);
      await (await StaffApi.keyOnly("gov_reg")).sign("APPROVE", { proposalSeq: revoke.seq });
      await (await StaffApi.keyOnly("gov_aud")).sign("APPROVE", { proposalSeq: revoke.seq });
      await manager.sign("EXECUTE", { proposalSeq: revoke.seq });
      cleanup();

      // teller2 enrols a new key in their browser (here: straight through the API).
      const teller = new Api({ fetch: serverFetch() });
      const me = await teller.post<{ csrfToken: string }>("/v1/auth/login", {
        username: "teller2",
        password: passwordOf("teller2"),
      });
      teller.setCsrf(me.csrfToken);
      const publicKey = base64urlnopad.encode(
        ed25519.getPublicKey(ed25519.utils.randomSecretKey()),
      );
      await teller.post("/v1/staff/me/key", { publicKey });

      s = await renderApp("/staff-keys");
      await signIn(s.user, "manager1");
      row = await screen.findByRole("row", { name: "Bina Teller" });
      expect(within(row).getByTestId("key-status").textContent).toContain(
        "Enrolled, waiting to be added",
      );
      await s.user.click(within(row).getByRole("button", { name: "Propose adding this key" }));
      await within(row).findByText("✅ Witnessed", { selector: "strong" }, WITNESSED);
      const add = await liveGov(manager, "GOV_ADD_KEY");
      expect(add.action).toMatchObject({
        publicKey,
        role: "TELLER",
        orgId: "COOP",
        branchId: "ktm",
      });
      expect(add.action["keyId"]).toMatch(/^k_teller2_[0-9a-z]{10}$/);
      expect(add.eta - add.proposedAt).toBe(86_400_000);
      expect(add.requirements).toEqual([{ role: "GOVERNOR", count: 2, approved: 0 }]);

      // Back on the page, the row links to the open proposal instead of offering another.
      await s.user.click(screen.getByRole("link", { name: "Proposals" }));
      await s.user.click(screen.getByRole("link", { name: "Staff keys" }));
      row = await screen.findByRole("row", { name: "Bina Teller" });
      await waitFor(() => {
        expect(within(row).getByRole("link", { name: /already open/ })).toBeDefined();
      });
    },
  );
});
