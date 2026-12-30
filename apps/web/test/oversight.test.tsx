/**
 * Step 7.5: the oversight app against the real network (test/global-setup.ts), as the
 * regulator witness serves it. It reads only witness data and submits cross-origin to the
 * sequencer (same origin in this co-hosted network). Data is made through the staff API.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inject } from "vitest";
import { createI18n } from "../src/i18n/index.ts";
import { ApiError } from "../src/lib/api.ts";
import { keyStore } from "../src/lib/keystore.ts";
import { ulid } from "../src/lib/signer.ts";
import type { FetchJson } from "../src/oversight/client.ts";
import { defaultFetchJson, OversightApp } from "../src/oversight/OversightApp.tsx";
import { keyFileOf } from "./client.ts";
import { openMember, StaffApi, type Member } from "./staff-api.ts";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const SLOW = { timeout: 20_000 };
const PASSWORD = "oversight-pass";
let board: StaffApi;
let borrower: Member;

async function flaggedLoan(rupees: number): Promise<number> {
  return board.sign("PROPOSE", {
    action: {
      type: "LOAN_DISBURSE",
      loanId: ulid(),
      borrowerAccountRef: borrower.accountRef,
      amountPaisa: String(rupees * 100),
      relatedParty: true,
      collateralDocHash: "ab".repeat(32),
      purposeCode: "BUSINESS",
    },
  });
}

/** Waits until every witness's replay holds proposal `seq`: a veto goes to all three. */
async function witnessSees(seq: number): Promise<void> {
  await vi.waitFor(
    async () => {
      for (const id of ["regulator", "auditor", "federation"]) {
        const r = (await defaultFetchJson(
          `${inject("apiBase")}/w/${id}/v1/proposals?status=OPEN`,
        )) as { proposals: { seq: number }[] };
        if (!r.proposals.some((p) => p.seq === seq)) throw new Error(`not yet at ${id}`);
      }
    },
    { timeout: 15_000, interval: 100 },
  );
}

async function renderOversight(locale: "en" | "ne" = "en", fetchJson?: FetchJson) {
  const i18n = await createI18n(locale);
  const user = userEvent.setup();
  render(
    <OversightApp
      i18n={i18n}
      pageUrl={`${inject("apiBase")}/w/regulator/oversight/`}
      kdfIterations={1_000}
      pollMs={300}
      {...(fetchJson === undefined ? {} : { fetchJson })}
    />,
  );
  return user;
}

type User = Awaited<ReturnType<typeof renderOversight>>;

async function importKey(user: User, personId: string, password = PASSWORD): Promise<void> {
  const form = (await screen.findByRole("heading", { name: "Import your key file" })).closest(
    "form",
  );
  if (form === null) throw new Error("no import form");
  const file = new File([keyFileOf(personId)], `${personId}.json`, { type: "application/json" });
  await user.upload(within(form).getByLabelText("Import your key file"), file);
  await user.type(within(form).getByLabelText(/Password to encrypt/), password);
  await user.click(within(form).getByRole("button", { name: "Import and encrypt" }));
}

async function card(seq: number): Promise<HTMLElement> {
  return screen.findByRole("listitem", { name: `Proposal #${String(seq)}` }, SLOW);
}

beforeAll(async () => {
  board = await StaffApi.signIn("board1");
  borrower = await openMember(
    await StaffApi.signIn("teller1"),
    await StaffApi.signIn("manager1"),
    "Oversight Borrower",
  );
}, 60_000);

describe("oversight app (step 7.5)", () => {
  it("refuses coop keys and files that are not key files", async () => {
    const user = await renderOversight();
    await importKey(user, "teller1");
    expect(
      await screen.findByText(
        "This key is for cooperative staff. Use the cooperative's staff app.",
      ),
    ).toBeDefined();
    const form = screen.getByRole("heading", { name: "Import your key file" }).closest("form");
    if (form === null) throw new Error("no form");
    await user.upload(
      within(form).getByLabelText("Import your key file"),
      new File(["{}"], "x.json", { type: "application/json" }),
    );
    await user.click(within(form).getByRole("button", { name: "Import and encrypt" }));
    expect(await screen.findByText("This is not a Saakshi key file.")).toBeDefined();
  });

  it(
    "the regulator sees a flagged loan as soon as it is proposed, and vetoes it everywhere",
    { timeout: 90_000 },
    async () => {
      const seq = await flaggedLoan(60_000);
      await witnessSees(seq);
      const user = await renderOversight();
      await importKey(user, "regulator1");
      expect((await screen.findByTestId("who")).textContent).toContain("regulator1");
      await waitFor(() => {
        expect(Number(screen.getByTestId("flagged-count").textContent)).toBeGreaterThan(0);
      }, SLOW);
      const c = await card(seq);
      expect(within(c).getByText("Related party")).toBeDefined();
      expect(within(c).getByText(/Auditor: 0 of 1/)).toBeDefined();
      expect(within(c).getByTestId("veto-window").textContent).toContain(
        "Vetoable by Regulator, Auditor until",
      );
      // The regulator is not an approver of loans, only a possible veto.
      expect(within(c).queryByRole("button", { name: "Approve" })).toBeNull();
      await user.selectOptions(within(c).getByLabelText("Veto reason"), "RELATED_PARTY_CONCERN");
      await user.click(within(c).getByRole("button", { name: "Veto" }));
      await within(c).findByText("✅ Witnessed", { exact: false }, SLOW);
      expect(within(c).getByTestId("veto-delivery").textContent).toBe(
        "Veto delivered directly to 3 of 3 witnesses.",
      );
      // The ledger agrees, and the card says so once this witness has replayed the veto.
      const p = await board.api.get<{ state: string }>(`/v1/proposals/${String(seq)}`);
      expect(p.state).toBe("vetoed");
      expect((await within(c).findByTestId("closed-status", {}, SLOW)).textContent).toBe("Vetoed");
      expect(within(c).queryByRole("button", { name: "Veto" })).toBeNull();
    },
  );

  it(
    "the auditor approves a flagged loan; the key stays in this browser, encrypted",
    { timeout: 90_000 },
    async () => {
      const seq = await flaggedLoan(70_000);
      await witnessSees(seq);
      let user = await renderOversight();
      await importKey(user, "auditor1");
      let c = await card(seq);
      expect(within(c).getByRole("button", { name: "Veto" })).toBeDefined();
      await user.click(within(c).getByRole("button", { name: "Approve" }));
      await within(c).findByText("✅ Witnessed", { exact: false }, SLOW);
      await waitFor(() => {
        expect(within(c).getByText(/Auditor: 1 of 1/)).toBeDefined();
      }, SLOW);
      cleanup();

      // Next visit: unlock the stored key; a wrong password is refused.
      expect((await keyStore.all()).map((k) => k.personId)).toContain("auditor1");
      user = await renderOversight();
      const unlock = (await screen.findByRole("heading", { name: "Unlock your key" })).closest(
        "form",
      );
      if (unlock === null) throw new Error("no unlock form");
      await user.selectOptions(
        within(unlock).getByLabelText("Key stored in this browser"),
        "auditor1",
      );
      await user.type(within(unlock).getByLabelText("Password"), "wrong-password");
      await user.click(within(unlock).getByRole("button", { name: "Unlock" }));
      expect(
        await screen.findByText("That password does not unlock the stored key."),
      ).toBeDefined();
      await user.clear(within(unlock).getByLabelText("Password"));
      await user.type(within(unlock).getByLabelText("Password"), PASSWORD);
      await user.click(within(unlock).getByRole("button", { name: "Unlock" }));
      c = await card(seq);
      expect(within(c).queryByRole("button", { name: "Approve" })).toBeNull(); // already approved
    },
  );

  it(
    "a governor approves a key proposal; cash-count differences reach the dashboard",
    { timeout: 90_000 },
    async () => {
      const gov = await StaffApi.keyOnly("gov_aud");
      const keySeq = await gov.sign("PROPOSE", {
        action: {
          type: "GOV_ADD_KEY",
          keyId: `k_auditor2_${ulid().slice(-6).toLowerCase()}`,
          publicKey: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
          role: "AUDITOR",
          personId: "auditor2",
          orgId: "AUDITOR",
        },
      });
      const teller = await StaffApi.signIn("teller1");
      const manager = await StaffApi.signIn("manager1");
      const count = await teller.sign("PROPOSE", {
        action: { type: "CASH_COUNT", branchId: "ktm", countedPaisa: "123" },
      });
      await manager.sign("APPROVE", { proposalSeq: count });
      await teller.sign("EXECUTE", { proposalSeq: count });
      await witnessSees(keySeq);

      const user = await renderOversight("en");
      await importKey(user, "gov_reg");
      const c = await card(keySeq);
      expect(within(c).getByText("Add staff key")).toBeDefined();
      await user.click(within(c).getByRole("button", { name: "Approve" }));
      await within(c).findByText("✅ Witnessed", { exact: false }, SLOW);
      await waitFor(() => {
        expect(within(c).getByText(/Governor: 1 of 2/)).toBeDefined();
      }, SLOW);
      const table = await screen.findByTestId("variances", {}, SLOW);
      expect(table.textContent).toContain("ktm");
      expect(table.textContent).toContain("Rs 1.23");
    },
  );

  it(
    "a large withdrawal: the regulator is alerted at the last approval, and can still veto it",
    { timeout: 90_000 },
    async () => {
      const teller = await StaffApi.signIn("teller1");
      const manager = await StaffApi.signIn("manager1");
      const accountRef = borrower.accountRef;
      await teller.sign("DEPOSIT", { accountRef, amountPaisa: "50000000", channel: "COUNTER" });
      const seq = await teller.sign("PROPOSE", {
        action: { type: "WITHDRAWAL", accountRef, amountPaisa: "40000000" },
      });
      await manager.sign("APPROVE", { proposalSeq: seq });
      await board.sign("APPROVE", { proposalSeq: seq });
      await witnessSees(seq);

      const user = await renderOversight();
      await importKey(user, "regulator1");
      const list = await screen.findByTestId("alerts", {}, SLOW);
      const alert = (
        await within(list).findByText(new RegExp(`Proposal #${String(seq)}\\b`))
      ).closest("li");
      if (alert === null) throw new Error("no alert");
      expect(alert.textContent).toContain("Large withdrawal fully approved");
      expect(alert.textContent).toContain("Rs 4,00,000");
      expect(alert.textContent).toMatch(
        /Proposed by \S*teller1; approved by \S*manager1, \S*board1\./,
      );
      const c = await card(seq);
      const link = within(alert).getByRole("link", { name: /it can be vetoed until/ });
      expect(link.getAttribute("href")).toBe(`#${c.id}`);

      await user.click(within(c).getByRole("button", { name: "Veto" }));
      await within(c).findByText("✅ Witnessed", { exact: false }, SLOW);
      await waitFor(() => {
        expect(alert.textContent).toContain("Vetoed");
        expect(within(alert).queryByRole("link")).toBeNull();
      }, SLOW);
    },
  );

  it("a standalone witness: asks for its operator token first, and again once it changes", async () => {
    // This network is co-hosted (no token), so a standalone witness's checks are put in front.
    let token = "first-token";
    const sent: (string | undefined)[] = [];
    const standalone: FetchJson = async (url, given) => {
      if (/\/v1\/(summary|proposals|alerts)$/.test(url)) {
        sent.push(given);
        if (given !== token) throw new ApiError(401, {});
      } else {
        expect(given).toBeUndefined(); // the token goes nowhere it is not needed
      }
      const body = (await defaultFetchJson(url)) as Record<string, unknown>;
      return url.endsWith("/v1/network") ? { ...body, operatorTokenRequired: true } : body;
    };
    const user = await renderOversight("en", standalone);
    const field = await screen.findByLabelText(/^Operator token/);
    expect(screen.queryByRole("heading", { name: "Sign in with your key" })).toBeNull();
    await user.type(field, "wrong");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("This witness did not accept that token.")).toBeDefined();
    await user.clear(field);
    await user.type(field, "first-token");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await importKey(user, "regulator1");
    expect(await screen.findByTestId("summary", {}, SLOW)).toBeDefined();
    expect(sent.slice(0, 2)).toEqual(["wrong", "first-token"]);

    // A reload in the same tab does not ask again; a token the witness replaced is asked for.
    cleanup();
    await renderOversight("en", standalone);
    expect(await screen.findByRole("heading", { name: "Sign in with your key" })).toBeDefined();
    await importKey(user, "regulator1");
    expect(await screen.findByTestId("summary", {}, SLOW)).toBeDefined();
    token = "second-token";
    expect(await screen.findByLabelText(/^Operator token/, {}, SLOW)).toBeDefined();
  });

  it("speaks Nepali", async () => {
    await renderOversight("ne");
    expect(await screen.findByText("साक्षी निगरानी")).toBeDefined();
    expect(await screen.findByText(/नियामक साक्षीबाट/)).toBeDefined();
  });
});
