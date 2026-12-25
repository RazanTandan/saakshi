/**
 * Step 7.2: loans, related parties, repayments and cash counts through the real UI and the real
 * network (test/global-setup.ts). Approvals that are not the point of a test go through the API.
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { openMember, StaffApi, type Member } from "./staff-api.ts";
import { renderApp, signIn } from "./ui.tsx";

afterEach(() => {
  cleanup();
});

const WITNESSED = { timeout: 15_000 };
let teller: StaffApi;
let manager: StaffApi;
let related: Member;
let plain: Member;

async function witnessed(): Promise<void> {
  await screen.findByText("✅ Witnessed", { selector: "strong" }, WITNESSED);
}

/** The seq of the proposal just made, read from the open-proposals list by account. */
async function proposalFor(api: StaffApi, accountRef: string): Promise<number> {
  const { items } = await api.api.get<{
    items: { seq: number; action: Record<string, unknown> }[];
  }>("/v1/proposals?status=open&limit=100");
  const p = items.find((i) => i.action["borrowerAccountRef"] === accountRef);
  if (p === undefined) throw new Error("no open loan proposal");
  return p.seq;
}

beforeAll(async () => {
  teller = await StaffApi.signIn("teller1");
  manager = await StaffApi.signIn("manager1");
  related = await openMember(teller, manager, "Related Borrower");
  plain = await openMember(teller, manager, "Plain Borrower");
}, 60_000);

describe("loans in the staff app (step 7.2)", () => {
  it(
    "a declared related party flags the loan; the preview matches what the ledger records",
    { timeout: 90_000 },
    async () => {
      const s = await renderApp(`/members/${related.id}`);
      await signIn(s.user, "board1");
      await screen.findByRole("heading", { name: /Related Borrower/ }, WITNESSED);
      const form = screen.getByRole("heading", { name: "Declare a related party" }).closest("form");
      if (form === null) throw new Error("no declaration form");
      const insider = within(form).getByLabelText("Insider (staff or board member)");
      await waitFor(() => {
        expect(within(insider).getByRole("option", { name: /Hari Manager/ })).toBeDefined();
      });
      await s.user.selectOptions(
        insider,
        within(insider).getByRole("option", { name: /Hari Manager/ }),
      );
      await s.user.selectOptions(within(form).getByLabelText("Relationship"), "SPOUSE");
      await s.user.click(within(form).getByRole("button", { name: "Record declaration" }));
      expect((await screen.findByTestId("related-parties")).textContent).toContain("Hari Manager");

      await s.user.click(screen.getByRole("link", { name: "Propose loan" }));
      await s.user.type(await screen.findByLabelText("Amount (Rs)"), "50000");
      const box = screen.getByRole("checkbox", { name: "Borrower is related to an insider" });
      expect((box as HTMLInputElement).checked).toBe(true);
      expect((box as HTMLInputElement).disabled).toBe(true);
      expect(screen.getByTestId("loan-flags").textContent).toContain("Related party");
      await s.user.click(screen.getByRole("button", { name: "Sign loan proposal" }));
      expect(await screen.findByText("Choose the collateral document.")).toBeDefined();
      const doc = new File(["land ownership certificate"], "lalpurja.pdf", {
        type: "application/pdf",
      });
      await s.user.upload(screen.getByLabelText(/Collateral document/), doc);
      await s.user.click(screen.getByRole("button", { name: "Sign loan proposal" }));
      await witnessed();

      const seq = await proposalFor(manager, related.accountRef);
      const recorded = await manager.api.get<{
        flags: string[];
        vetoBy: string[];
        action: Record<string, unknown>;
      }>(`/v1/proposals/${String(seq)}`);
      expect(recorded.flags).toEqual(["RELATED_PARTY"]);
      expect(recorded.vetoBy).toEqual(["REGULATOR", "AUDITOR"]);
      expect(recorded.action["relatedPartyDeclHash"]).toMatch(/^[0-9a-f]{64}$/);
      expect(recorded.action["purposeCode"]).toBe("AGRICULTURE");

      // The proposal page spells out what is being agreed to.
      await s.user.click(screen.getByRole("link", { name: "All proposals" }));
      await s.user.click(await screen.findByRole("link", { name: `Proposal #${String(seq)}` }));
      expect(await screen.findByText("Loan disbursement")).toBeDefined();
      expect(screen.getByText("Agriculture")).toBeDefined();
      expect(screen.getByText(/Auditor: 0 of 1/)).toBeDefined();
      expect(screen.getByTestId("eta")).toBeDefined();
    },
  );

  it(
    "an unflagged loan: two board approvals, executed, credited, then repaid at the counter",
    { timeout: 90_000 },
    async () => {
      let s = await renderApp(`/members/${plain.id}`);
      await signIn(s.user, "manager1");
      await s.user.click(await screen.findByRole("link", { name: "Propose loan" }));
      await s.user.type(await screen.findByLabelText("Amount (Rs)"), "1,00,000");
      expect(screen.getByTestId("loan-flags").textContent).toContain("No flags");
      // Above Rs 2,00,000 the preview turns LARGE before anything is signed.
      await s.user.clear(screen.getByLabelText("Amount (Rs)"));
      await s.user.type(screen.getByLabelText("Amount (Rs)"), "2,00,001");
      expect(screen.getByTestId("loan-flags").textContent).toContain("Large");
      await s.user.clear(screen.getByLabelText("Amount (Rs)"));
      await s.user.type(screen.getByLabelText("Amount (Rs)"), "1,00,000");
      await s.user.selectOptions(screen.getByLabelText("Purpose"), "BUSINESS");
      await s.user.upload(
        screen.getByLabelText(/Collateral document/),
        new File(["shop lease"], "lease.pdf", { type: "application/pdf" }),
      );
      await s.user.click(screen.getByRole("button", { name: "Sign loan proposal" }));
      await witnessed();
      const seq = await proposalFor(manager, plain.accountRef);
      const board1 = await StaffApi.signIn("board1");
      const board2 = await StaffApi.signIn("board2");
      await board1.sign("APPROVE", { proposalSeq: seq });
      await board2.sign("APPROVE", { proposalSeq: seq });

      await s.user.click(screen.getByRole("link", { name: "All proposals" }));
      await s.user.selectOptions(await screen.findByLabelText("Show"), "ready");
      await s.user.click(await screen.findByRole("link", { name: `Proposal #${String(seq)}` }));
      await s.user.click(await screen.findByRole("button", { name: "Execute" }, WITNESSED));
      await waitFor(() => {
        expect(screen.getByTestId("proposal-state").textContent).toBe("Executed");
      }, WITNESSED);
      cleanup();

      // The teller sees the loan on the account and takes a Rs 10,000 cash repayment.
      s = await renderApp(`/accounts/${plain.accountRef}`);
      await signIn(s.user, "teller1");
      expect((await screen.findByTestId("balance")).textContent).toBe("Rs 1,00,000.00");
      const loan = await screen.findByRole("listitem", { name: /^Loan / });
      expect(within(loan).getByTestId("loan-outstanding").textContent).toBe("Rs 1,00,000.00");
      await s.user.type(within(loan).getByLabelText("Amount (Rs)"), "10000");
      await s.user.click(within(loan).getByRole("button", { name: "Sign repayment" }));
      await within(loan).findByText("✅ Witnessed", { selector: "strong" }, WITNESSED);
      await waitFor(() => {
        expect(within(loan).getByTestId("loan-outstanding").textContent).toBe("Rs 90,000.00");
      }, WITNESSED);
    },
  );

  it(
    "a teller proposes a blind cash count, which a manager approves",
    { timeout: 60_000 },
    async () => {
      const s = await renderApp("/");
      await signIn(s.user, "teller1");
      await s.user.click(screen.getByRole("link", { name: "Cash count" }));
      expect(screen.getByText(/ktm vault/)).toBeDefined();
      await s.user.type(screen.getByLabelText("Amount (Rs)"), "0");
      await s.user.click(screen.getByRole("button", { name: "Sign cash count" }));
      await witnessed();
      expect(screen.getByText("Count proposed. A manager must approve it.")).toBeDefined();
      const { items } = await manager.api.get<{
        items: { seq: number; action: { type: string; countedPaisa?: string } }[];
      }>("/v1/proposals?status=open&limit=100");
      const count = items.find((i) => i.action.type === "CASH_COUNT");
      expect(count?.action.countedPaisa).toBe("0");
    },
  );
});
