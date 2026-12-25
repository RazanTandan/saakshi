/**
 * Step 6.4: the member portal against the real network (test/global-setup.ts). The portal
 * only ever talks to the witnesses under /w/; the staff API is used here only to make data.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inject } from "vitest";
import { createI18n } from "../src/i18n/index.ts";
import { defaultFetchJson, PortalApp } from "../src/portal/PortalApp.tsx";
import type { FetchJson } from "../src/portal/verify.ts";
import { openMember, StaffApi, type Member } from "./staff-api.ts";

afterEach(() => {
  cleanup();
});

const SLOW = { timeout: 20_000 };
let member: Member;
let calls: string[] = [];

/** The real fetch, recording every URL the portal asks for. */
const recording: FetchJson = (url) => {
  calls.push(url);
  return defaultFetchJson(url);
};

/** Waits until the regulator witness serves a checkpoint that includes `seq`. */
async function witnessHas(ref: string, seq: number): Promise<void> {
  const url = `${inject("apiBase")}/w/regulator/v1/accounts/${ref}`;
  await vi.waitFor(
    async () => {
      const r = (await defaultFetchJson(url)) as { entries: { entry: { seq: number } }[] };
      if (!r.entries.some((e) => e.entry.seq === seq)) throw new Error("not yet");
    },
    { timeout: 15_000, interval: 100 },
  );
}

beforeAll(async () => {
  const teller = await StaffApi.signIn("teller1");
  const manager = await StaffApi.signIn("manager1");
  member = await openMember(teller, manager);
  const ref = member.accountRef;
  await teller.sign("DEPOSIT", { accountRef: ref, amountPaisa: "5000000", channel: "COUNTER" });
  await teller.sign("WITHDRAWAL", { accountRef: ref, amountPaisa: "100000" });
  const last = await teller.sign("PROPOSE", {
    action: { type: "WITHDRAWAL", accountRef: ref, amountPaisa: "3000000" },
  });
  await witnessHas(ref, last);
}, 60_000);

async function renderPortal(
  opts: { locale?: "en" | "ne"; fetchJson?: FetchJson; witness?: string; scan?: never } = {},
) {
  calls = [];
  const i18n = await createI18n(opts.locale ?? "en");
  const user = userEvent.setup();
  render(
    <PortalApp
      i18n={i18n}
      fetchJson={opts.fetchJson ?? recording}
      pageUrl={`${inject("apiBase")}/w/${opts.witness ?? "regulator"}/portal/`}
    />,
  );
  return { user, i18n };
}

describe("member portal (step 6.4)", () => {
  it("verifies the balance from the backup code, using only the witnesses", async () => {
    const { user } = await renderPortal();
    expect(await screen.findByText(/comes from the Regulator witness/)).toBeDefined();
    await user.type(screen.getByLabelText("Backup code from your card"), member.fallbackCode);
    await user.click(screen.getByRole("button", { name: "Check my account" }));
    expect((await screen.findByTestId("verdict", {}, SLOW)).textContent).toBe(
      "✅ Verified by Regulator and Auditor",
    );
    expect(screen.getByTestId("account-status").textContent).toBe("Your account is open.");
    expect(screen.getByTestId("portal-balance").textContent).toBe("Rs 49,000.00");
    expect(screen.getByTestId("portal-available").textContent).toBe("Rs 19,000.00");
    const pending = screen.getByTestId("pending");
    expect(within(pending).getByText("Withdrawal")).toBeDefined();
    expect(within(pending).getByText("Rs 30,000.00")).toBeDefined();
    const rows = within(screen.getByTestId("history")).getAllByRole("row");
    expect(rows.length).toBeGreaterThanOrEqual(6); // header + 5 entries at least
    expect(screen.getByText("Rs -1,000.00")).toBeDefined();
    // The card code is not left on screen, and nothing went to the staff API.
    expect(screen.queryByDisplayValue(member.fallbackCode)).toBeNull();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => new URL(c).pathname.startsWith("/w/"))).toBe(true);
    expect(calls.some((c) => c.includes(member.fallbackCode))).toBe(false);

    await user.click(screen.getByRole("button", { name: "Check another card" }));
    expect(screen.getByLabelText("Backup code from your card")).toBeDefined();
  });

  it("explains an unknown card, and refuses text that is not a card code", async () => {
    const { user } = await renderPortal();
    const input = await screen.findByLabelText("Backup code from your card");
    await user.type(input, "not a card");
    await user.click(screen.getByRole("button", { name: "Check my account" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "This is not a Saakshi card code. Check it and try again.",
    );
    await user.clear(input);
    await user.type(input, "0000-0000-0000-0000-0000-0000-00");
    await user.click(screen.getByRole("button", { name: "Check my account" }));
    expect((await screen.findByTestId("account-status", {}, SLOW)).textContent).toBe(
      "No account was found for this card.",
    );
  });

  it("reads the card from the camera", async () => {
    const i18n = await createI18n("en");
    const user = userEvent.setup();
    const scan = vi.fn((_video: HTMLVideoElement, onText: (t: string) => void) => {
      setTimeout(() => {
        onText(member.qrPayload);
      }, 10);
      return Promise.resolve(() => undefined);
    });
    render(
      <PortalApp
        i18n={i18n}
        fetchJson={recording}
        pageUrl={`${inject("apiBase")}/w/regulator/portal/`}
        scan={scan}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Scan card with camera" }));
    expect(scan).toHaveBeenCalledOnce();
    expect((await screen.findByTestId("portal-balance", {}, SLOW)).textContent).toBe(
      "Rs 49,000.00",
    );
  });

  it("says when there is no camera, and lets the camera be stopped", async () => {
    const i18n = await createI18n("en");
    const user = userEvent.setup();
    const stop = vi.fn();
    let calls = 0;
    const scan = vi.fn(() => {
      calls += 1;
      return calls === 1 ? Promise.reject(new Error("NotAllowedError")) : Promise.resolve(stop);
    });
    render(
      <PortalApp
        i18n={i18n}
        fetchJson={recording}
        pageUrl={`${inject("apiBase")}/w/regulator/portal/`}
        scan={scan}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Scan card with camera" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The camera is not available. Type the backup code instead.",
    );
    await user.click(screen.getByRole("button", { name: "Scan card with camera" }));
    await user.click(await screen.findByRole("button", { name: "Stop camera" }));
    expect(stop).toHaveBeenCalledOnce();
  });

  it("works in Nepali, with Devanagari digits", async () => {
    const { user } = await renderPortal({ locale: "ne" });
    await user.type(await screen.findByLabelText("कार्डको ब्याकअप कोड"), member.fallbackCode);
    await user.click(screen.getByRole("button", { name: "मेरो खाता जाँच्नुहोस्" }));
    expect((await screen.findByTestId("verdict", {}, SLOW)).textContent).toBe(
      "✅ नियामक र लेखापरीक्षक द्वारा प्रमाणित",
    );
    expect(screen.getByTestId("portal-balance").textContent).toBe("रु ४९,०००.००");
  });

  it("can be served by another witness, which cross-checks against the regulator", async () => {
    const { user } = await renderPortal({ witness: "auditor" });
    await user.type(
      await screen.findByLabelText("Backup code from your card"),
      member.fallbackCode,
    );
    await user.click(screen.getByRole("button", { name: "Check my account" }));
    expect((await screen.findByTestId("verdict", {}, SLOW)).textContent).toBe(
      "✅ Verified by Auditor and Regulator",
    );
  });

  it("warns and offers a report when a witness hides an entry", async () => {
    const lying: FetchJson = async (url) => {
      const reply = await recording(url);
      if (url.includes("/w/regulator/v1/accounts/")) {
        const r = reply as { entries: { entry: { signed: { kind: string } } }[] };
        r.entries = r.entries.filter((e) => e.entry.signed.kind !== "DEPOSIT");
      }
      return reply;
    };
    const { user } = await renderPortal({ fetchJson: lying });
    await user.type(
      await screen.findByLabelText("Backup code from your card"),
      member.fallbackCode,
    );
    await user.click(screen.getByRole("button", { name: "Check my account" }));
    expect((await screen.findByTestId("verdict", {}, SLOW)).textContent).toBe(
      "⚠️ Witnesses disagree: contact the regulator",
    );
    expect(
      screen.getByText("Two witnesses list different entries for your account."),
    ).toBeDefined();
    await user.click(screen.getByRole("button", { name: "Copy report" }));
    await waitFor(() => {
      expect(screen.getByText("Report copied.", { exact: false })).toBeDefined();
    });
    // user-event provides the clipboard in tests.
    expect(await navigator.clipboard.readText()).toContain("Problem: incomplete (auditor)");
  });

  it("says so when the witness cannot be reached", async () => {
    await renderPortal({ witness: "nobody" });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The witness could not be reached. Try again later.",
    );
  });
});
