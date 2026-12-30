/**
 * Staff journeys J1–J4 through the real UI and the real network (test/global-setup.ts):
 * onboarding, approval and execution, deposit, direct withdrawal with pay-out held until the
 * entry is witnessed, and a withdrawal that needs a manager's approval.
 */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { openMember, StaffApi } from "./staff-api.ts";
import { pngFile, randomNid, renderApp, signIn } from "./ui.tsx";

afterEach(() => {
  cleanup();
});

const WITNESSED = { timeout: 15_000 };

/** The status line, not the "until the entry is witnessed" warning. */
async function witnessed(): Promise<void> {
  await screen.findByText("✅ Witnessed", { selector: "strong" }, WITNESSED);
}

type User = Awaited<ReturnType<typeof renderApp>>["user"];

/** Opens a proposal from the list by the account it touches, and signs one action on it. */
async function act(user: User, shortRef: string, button: "Approve" | "Execute") {
  const items = await screen.findAllByRole("listitem");
  const item = items.find((li) => li.textContent.includes(shortRef));
  if (item === undefined) throw new Error(`no proposal for ${shortRef}`);
  await user.click(within(item).getByRole("link", { name: /Proposal #/ }));
  await user.click(await screen.findByRole("button", { name: button }, WITNESSED));
  await witnessed();
}

describe("staff journeys (steps 5.4 and 5.5)", () => {
  it(
    "onboards a member, opens the account, and moves cash with the right approvals",
    { timeout: 120_000 },
    async () => {
      const name = `Sita Journey ${String(Date.now())}`;

      // J1: the teller registers the member; the card is shown once; the opening is proposed.
      let s = await renderApp("/members/new");
      await signIn(s.user, "teller1");
      await s.user.type(screen.getByLabelText("Full name"), name);
      await s.user.type(screen.getByLabelText("Citizenship / national ID number"), randomNid());
      await s.user.upload(screen.getByLabelText(/ID document scan/), pngFile());
      await s.user.click(screen.getByRole("button", { name: "Register member" }));
      const card = await screen.findByRole("region", { name: "Member card" }, WITNESSED);
      // 16 random bytes as 26 Crockford base32 characters, in groups of four.
      expect(within(card).getByTestId("fallback-code").textContent).toMatch(
        /^([0-9A-Z]{4}-){6}[0-9A-Z]{2}$/,
      );
      expect(within(card).getByRole("img", { name: "Member card" })).toBeDefined();
      await witnessed();
      expect(
        screen.getByText("Account opening proposed. A manager must approve it."),
      ).toBeDefined();
      const memberNo = /M-\d{6}/.exec(card.textContent)?.[0] ?? "";
      cleanup();

      // The manager finds it in the inbox, approves, then executes it.
      s = await renderApp("/members");
      await signIn(s.user, "manager1");
      await s.user.click(screen.getByRole("link", { name: "Members" }));
      await s.user.type(screen.getByLabelText("Search members"), memberNo);
      await s.user.click(await screen.findByRole("link", { name: memberNo }));
      expect(await screen.findByText("Waiting for approval")).toBeDefined();
      const shortRef = screen.getByText(/…/, { selector: "code" }).textContent;
      await s.user.click(screen.getByRole("link", { name: "Proposals" }));
      await act(s.user, shortRef, "Approve");
      await waitFor(() => {
        expect(screen.getByTestId("proposal-state").textContent).toBe("Ready to execute");
      }, WITNESSED);
      await s.user.click(screen.getByRole("button", { name: "Execute" }));
      await waitFor(() => {
        expect(screen.getByTestId("proposal-state").textContent).toBe("Executed");
      }, WITNESSED);
      cleanup();

      // J2: deposit Rs 50,000 at the counter.
      s = await renderApp("/deposit");
      await signIn(s.user, "teller1");
      await s.user.type(screen.getByLabelText("Account"), memberNo);
      await s.user.click(await screen.findByRole("button", { name: new RegExp(memberNo) }));
      await s.user.type(screen.getByLabelText("Amount (Rs)"), "50,000");
      await s.user.click(screen.getByRole("button", { name: "Sign and record deposit" }));
      expect(await screen.findByRole("region", { name: "Deposit receipt" })).toBeDefined();
      expect(screen.getByText("Rs 50,000.00")).toBeDefined();
      await witnessed();

      // J3: a small withdrawal is paid directly, but only once witnessed.
      await s.user.click(screen.getByRole("link", { name: "Withdrawal" }));
      await s.user.type(screen.getByLabelText("Account"), memberNo);
      await s.user.click(await screen.findByRole("button", { name: new RegExp(memberNo) }));
      await s.user.type(screen.getByLabelText("Amount (Rs)"), "1000");
      expect(screen.getByTestId("tier").textContent).toContain("paid out directly");
      await s.user.click(screen.getByRole("button", { name: "Sign withdrawal" }));
      const payOut = await screen.findByRole("button", { name: "Hand over cash" });
      if (!(payOut as HTMLButtonElement).disabled) {
        // Already witnessed by the time we looked: the status line must say so.
        expect(screen.getByText("✅ Witnessed", { selector: "strong" })).toBeDefined();
      } else {
        expect(
          screen.getByText("Do not hand over cash until the entry is witnessed."),
        ).toBeDefined();
      }
      await witnessed();
      expect((payOut as HTMLButtonElement).disabled).toBe(false);
      await s.user.click(payOut);
      expect(screen.getByText("Cash handed over.")).toBeDefined();

      // J4: Rs 30,000 needs a manager's approval: it is proposed and held.
      await s.user.click(screen.getByRole("link", { name: "Withdrawal" }));
      await s.user.type(screen.getByLabelText("Account"), memberNo);
      await s.user.click(await screen.findByRole("button", { name: new RegExp(memberNo) }));
      await s.user.type(screen.getByLabelText("Amount (Rs)"), "30000");
      expect(screen.getByTestId("tier").textContent).toContain("manager's approval");
      await s.user.click(screen.getByRole("button", { name: "Sign withdrawal proposal" }));
      await witnessed();
      expect(screen.getByText(/Withdrawal proposed/)).toBeDefined();
      cleanup();

      s = await renderApp("/proposals");
      await signIn(s.user, "manager1");
      await act(s.user, shortRef, "Approve");
      cleanup();

      // The teller executes it; the balance is 50,000 − 1,000 − 30,000.
      s = await renderApp("/proposals?status=ready");
      await signIn(s.user, "teller1");
      await act(s.user, shortRef, "Execute");
      await s.user.click(screen.getByRole("link", { name: "Account" }));
      await waitFor(() => {
        expect(screen.getByTestId("balance").textContent).toBe("Rs 19,000.00");
      }, WITNESSED);
      expect(screen.getByTestId("available").textContent).toBe("Rs 19,000.00");
    },
  );

  it(
    "asks for a manager's approval once the daily limit is used up",
    { timeout: 60_000 },
    async () => {
      // manager2: nobody else's withdrawals in this shared network count towards their limit.
      const payer = await StaffApi.signIn("manager2");
      const m = await openMember(
        await StaffApi.signIn("teller1"),
        await StaffApi.signIn("manager1"),
        "Daily Limit",
      );
      await payer.sign("DEPOSIT", {
        accountRef: m.accountRef,
        amountPaisa: "20000000",
        channel: "COUNTER",
      });
      for (let i = 0; i < 3; i++)
        await payer.sign("WITHDRAWAL", { accountRef: m.accountRef, amountPaisa: "2500000" });
      const s = await renderApp("/withdraw");
      await signIn(s.user, "manager2");
      await s.user.type(screen.getByLabelText("Account"), m.accountRef);
      const amount = screen.getByLabelText("Amount (Rs)");
      await s.user.type(amount, "25000");
      expect((await screen.findByTestId("left-today")).textContent).toContain("Rs 25,000.00");
      await s.user.clear(amount);
      await s.user.type(amount, "25000.01");
      expect(screen.getByTestId("tier").textContent).toContain("manager's approval");
      // The last direct one empties the allowance; its own receipt must still offer the pay-out.
      await s.user.clear(amount);
      await s.user.type(amount, "25000");
      await s.user.click(screen.getByRole("button", { name: "Sign withdrawal" }));
      await witnessed();
      expect(screen.getByRole("button", { name: "Hand over cash" })).toBeDefined();
      await s.user.click(screen.getByRole("link", { name: "Withdrawal" }));
      await s.user.type(screen.getByLabelText("Account"), m.accountRef);
      await s.user.type(screen.getByLabelText("Amount (Rs)"), "5000");
      await waitFor(() => {
        expect(screen.getByTestId("tier").textContent).toContain("Rs 0.00 left today");
      });
      await s.user.click(screen.getByRole("button", { name: "Sign withdrawal proposal" }));
      await witnessed();
      expect(screen.getByText(/Withdrawal proposed/)).toBeDefined();
    },
  );

  it("explains a rejection in plain words", { timeout: 60_000 }, async () => {
    const s = await renderApp("/deposit");
    await signIn(s.user, "teller1");
    // A well-formed reference to an account that was never opened.
    await s.user.type(screen.getByLabelText("Account"), "A".repeat(43));
    await s.user.type(screen.getByLabelText("Amount (Rs)"), "100");
    await s.user.click(screen.getByRole("button", { name: "Sign and record deposit" }));
    expect((await screen.findByRole("alert", {}, WITNESSED)).textContent).toBe(
      "This account is not open.",
    );
  });
});
