/**
 * The staff journeys in a real browser, against the real network serving the built app:
 * onboarding → manager approves and executes the opening → deposit → small direct withdrawal
 * (cash held until witnessed) → medium withdrawal (manager approves, teller executes) → large
 * withdrawal (manager and board approve; it then waits out its 24-hour veto window). Once in
 * English and once in Nepali; every screen visited is checked with axe-core.
 */
import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { formatPaisa, type Locale } from "../src/lib/money.ts";
import { keyFileOf, messages, passwordOf } from "./state.ts";

const WITNESSED = { timeout: 20_000 };

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

class Staff {
  readonly page: Page;
  readonly t: ReturnType<typeof messages>;
  readonly locale: Locale;

  private constructor(page: Page, locale: Locale) {
    this.page = page;
    this.locale = locale;
    this.t = messages(locale);
  }

  /** A fresh browser profile (empty key store), signed in, with the key file imported. */
  static async signIn(browser: Browser, username: string, locale: Locale): Promise<Staff> {
    const context = await browser.newContext();
    const page = await context.newPage();
    const s = new Staff(page, locale);
    const en = messages("en");
    await page.goto("/");
    if (locale === "ne") {
      await page
        .getByRole("button", { name: `${en("common.language")}: ${en("common.otherLanguage")}` })
        .click();
      await expect(page.locator("html")).toHaveAttribute("lang", "ne");
    }
    await s.axe();
    const t = s.t;
    await page.getByLabel(t("login.username")).fill(username);
    await page.getByLabel(t("login.password")).fill(passwordOf(username));
    await page.getByRole("button", { name: t("login.submit") }).click();

    const importForm = page.locator("form", {
      has: page.getByRole("heading", { name: t("key.importTitle") }),
    });
    await expect(importForm).toBeVisible();
    await s.axe();
    await importForm.getByLabel(t("key.importTitle")).setInputFiles({
      name: `${username}.json`,
      mimeType: "application/json",
      buffer: Buffer.from(keyFileOf(username)),
    });
    await importForm.getByLabel(t("login.password")).fill(passwordOf(username));
    await importForm.getByRole("button", { name: t("key.importButton") }).click();
    await expect(page.getByRole("link", { name: `🔑 k_${username}` })).toBeVisible();
    return s;
  }

  async close(): Promise<void> {
    await this.page.context().close();
  }

  /** No WCAG 2.1 A/AA violations on the current screen. */
  async axe(): Promise<void> {
    const result = await new AxeBuilder({ page: this.page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  }

  nav(key: string) {
    return this.page.getByRole("navigation").getByRole("link", { name: this.t(key) });
  }

  async witnessed(): Promise<void> {
    await expect(
      this.page.locator("strong", { hasText: `✅ ${this.t("status.committed")}` }),
    ).toBeVisible(WITNESSED);
  }

  rs(paisa: bigint): string {
    return formatPaisa(paisa, this.locale);
  }

  async pickAccount(memberNo: string): Promise<void> {
    await this.page.getByLabel(this.t("money.accountRef")).fill(memberNo);
    await this.page.getByRole("button", { name: new RegExp(escape(memberNo)) }).click();
  }

  /** Opens the proposal touching this account from the list, and signs one action on it. */
  async act(shortRef: string, action: "approve" | "execute", amount?: bigint): Promise<void> {
    const t = this.t;
    const [before] = t("proposals.detail").split("{{seq}}");
    let item = this.page.getByRole("listitem").filter({ hasText: shortRef });
    if (amount !== undefined) item = item.filter({ hasText: this.rs(amount) });
    await item
      .first()
      .getByRole("link", { name: new RegExp(`^${escape(before ?? "")}`) })
      .click();
    await this.axe();
    await this.page.getByRole("button", { name: t(`proposals.${action}`) }).click();
    await this.witnessed();
  }
}

const RS = (rupees: number): bigint => BigInt(rupees) * 100n;

for (const locale of ["en", "ne"] as const) {
  test(`staff journeys end to end (${locale})`, async ({ browser }) => {
    const name = `${locale === "ne" ? "सीता" : "Sita"} E2E ${String(Date.now())}`;
    const nid = `NID-${String(Math.floor(Math.random() * 1e9))}`;

    // J1: the teller registers the member and gets the one-time member card.
    let s = await Staff.signIn(browser, "teller1", locale);
    let t = s.t;
    await s.nav("nav.newMember").click();
    await s.page.getByLabel(t("onboard.fullName")).fill(name);
    await s.page.getByLabel(t("onboard.nid")).fill(nid);
    await s.page.getByLabel(t("onboard.kyc")).setInputFiles({
      name: "id.png",
      mimeType: "image/png",
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]),
    });
    await s.axe();
    await s.page.getByRole("button", { name: t("onboard.submit") }).click();
    const card = s.page.getByRole("region", { name: t("onboard.cardTitle") });
    await expect(card.getByTestId("fallback-code")).toHaveText(/^([0-9A-Z]{4}-){6}[0-9A-Z]{2}$/);
    await expect(card.getByRole("img", { name: t("onboard.cardTitle") })).toBeVisible();
    await s.witnessed();
    await expect(s.page.getByText(t("onboard.proposed"))).toBeVisible();
    await s.axe();
    const memberNo = /M-\d{6}/.exec((await card.textContent()) ?? "")?.[0] ?? "";
    expect(memberNo).not.toBe("");
    await s.close();

    // The manager finds the member, approves the opening and executes it.
    s = await Staff.signIn(browser, "manager1", locale);
    t = s.t;
    await s.nav("nav.members").click();
    await s.page.getByLabel(t("members.searchLabel")).fill(memberNo);
    await s.page.getByRole("link", { name: memberNo }).click();
    await expect(s.page.getByText(t("account.status.PENDING"))).toBeVisible();
    await s.axe();
    const shortRef = (await s.page.locator("code", { hasText: "…" }).first().textContent()) ?? "";
    await s.nav("nav.proposals").click();
    await s.act(shortRef, "approve");
    const state = s.page.getByTestId("proposal-state");
    await expect(state).toHaveText(t("proposals.state.ready"), WITNESSED);
    await s.page.getByRole("button", { name: t("proposals.execute") }).click();
    await expect(state).toHaveText(t("proposals.state.executed"), WITNESSED);
    await s.close();

    // J2 and J3: deposit Rs 5,00,000, then a small withdrawal paid out once witnessed.
    s = await Staff.signIn(browser, "teller1", locale);
    t = s.t;
    await s.nav("nav.deposit").click();
    await s.pickAccount(memberNo);
    await s.page.getByLabel(t("money.amount")).fill("500000");
    await s.page.getByRole("button", { name: t("deposit.submit") }).click();
    const receipt = s.page.getByRole("region", { name: t("deposit.receipt") });
    await expect(receipt.getByText(s.rs(RS(500_000)))).toBeVisible();
    await s.witnessed();
    await s.axe();

    await s.nav("nav.withdraw").click();
    await s.pickAccount(memberNo);
    await s.page.getByLabel(t("money.amount")).fill("1000");
    await expect(s.page.getByTestId("tier")).toHaveText(
      t("withdraw.tier0", { limit: s.rs(RS(25_000)) }),
    );
    await s.page.getByRole("button", { name: t("withdraw.submitDirect") }).click();
    const payOut = s.page.getByRole("button", { name: t("withdraw.payOut") });
    await s.witnessed();
    await expect(payOut).toBeEnabled();
    await s.axe();
    await payOut.click();
    await expect(s.page.getByText(t("withdraw.paidOut"))).toBeVisible();

    // J4: Rs 30,000 is proposed and held; then Rs 3,00,000, the large tier.
    for (const [rupees, tier] of [
      [30_000, t("withdraw.tier1", { limit: s.rs(RS(200_000)) })],
      [300_000, t("withdraw.tier2", { limit: s.rs(RS(200_000)) })],
    ] as const) {
      await s.nav("nav.withdraw").click();
      await s.pickAccount(memberNo);
      await s.page.getByLabel(t("money.amount")).fill(String(rupees));
      await expect(s.page.getByTestId("tier")).toHaveText(tier);
      await s.page.getByRole("button", { name: t("withdraw.submitPropose") }).click();
      await s.witnessed();
      await expect(s.page.getByText(t("withdraw.proposed"))).toBeVisible();
    }
    await s.close();

    // The manager approves both proposals. (Navigation stays inside the app: a reload would
    // lock the signing key again, by design.)
    s = await Staff.signIn(browser, "manager1", locale);
    for (const rupees of [30_000, 300_000]) {
      await s.nav("nav.proposals").click();
      await s.act(shortRef, "approve", RS(rupees));
    }
    await s.close();

    // A board member approves the large one; it stays waiting for its 24-hour veto window.
    s = await Staff.signIn(browser, "board1", locale);
    t = s.t;
    await s.nav("nav.proposals").click();
    await s.act(shortRef, "approve");
    await expect(s.page.getByTestId("eta")).toBeVisible();
    await expect(s.page.getByTestId("proposal-state")).toHaveText(t("proposals.state.open"));
    await expect(s.page.getByText(t("proposals.vetoNotice"))).toBeVisible();
    await expect(s.page.getByRole("button", { name: t("proposals.execute") })).toHaveCount(0);
    await s.axe();
    await s.close();

    // The teller executes the medium one. Balance 5,00,000 − 1,000 − 30,000 = 4,69,000, of
    // which 3,00,000 is on hold for the large proposal.
    s = await Staff.signIn(browser, "teller1", locale);
    t = s.t;
    await s.nav("nav.proposals").click();
    await s.page.getByLabel(t("proposals.filter")).selectOption("ready");
    await s.act(shortRef, "execute", RS(30_000));
    await s.page.getByRole("link", { name: t("account.title") }).click();
    await expect(s.page.getByTestId("balance")).toHaveText(s.rs(RS(469_000)), WITNESSED);
    await expect(s.page.getByTestId("available")).toHaveText(s.rs(RS(169_000)));
    await s.axe();
    await s.close();
  });
}
