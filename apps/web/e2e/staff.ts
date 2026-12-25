/** Drives the staff app like a staff member: one fresh browser profile per sign-in. */
import AxeBuilder from "@axe-core/playwright";
import { type Browser, expect, type Page } from "@playwright/test";
import { formatPaisa, type Locale } from "../src/lib/money.ts";
import { keyFileOf, messages, passwordOf } from "./state.ts";

/** Where to sign in and with what; defaults to the shared e2e network (global-setup.ts). */
export interface SignInOptions {
  baseURL?: string;
  password?: string;
  keyFile?: string;
}

export const WITNESSED = { timeout: 20_000 };

export const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class Staff {
  readonly page: Page;
  readonly t: ReturnType<typeof messages>;
  readonly locale: Locale;

  private constructor(page: Page, locale: Locale) {
    this.page = page;
    this.locale = locale;
    this.t = messages(locale);
  }

  /** A fresh browser profile (empty key store), signed in, with the key file imported. */
  static async signIn(
    browser: Browser,
    username: string,
    locale: Locale,
    opts: SignInOptions = {},
  ): Promise<Staff> {
    const context = await browser.newContext(
      opts.baseURL === undefined ? {} : { baseURL: opts.baseURL },
    );
    const password = opts.password ?? passwordOf(username);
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
    await page.getByLabel(t("login.password")).fill(password);
    await page.getByRole("button", { name: t("login.submit") }).click();

    const importForm = page.locator("form", {
      has: page.getByRole("heading", { name: t("key.importTitle") }),
    });
    await expect(importForm).toBeVisible();
    await s.axe();
    await importForm.getByLabel(t("key.importTitle")).setInputFiles({
      name: `${username}.json`,
      mimeType: "application/json",
      buffer: Buffer.from(opts.keyFile ?? keyFileOf(username)),
    });
    await importForm.getByLabel(t("login.password")).fill(password);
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

export const RS = (rupees: number): bigint => BigInt(rupees) * 100n;
