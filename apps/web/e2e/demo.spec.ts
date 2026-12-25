/**
 * The public demo (step 9.4, ADR-0017): a DEMO_MODE server as Render runs it (secrets in env
 * vars, no config files), serving the built staff app, portal and oversight app. A visitor signs
 * in as a persona, makes a deposit, checks a demo card in the portal and opens the oversight app;
 * the nightly reset then starts a new log on the same port.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { expect, test, type Page } from "@playwright/test";
import { base64urlnopad } from "@scure/base";
import { WITNESSES } from "@saakshi/api/local-network";
import { serve, type Served } from "@saakshi/api/runtime";
import { formatPaisa, type Locale } from "../src/lib/money.ts";
import { WITNESSED } from "./staff.ts";
import { E2E_PORT, messages } from "./state.ts";

const PORT = E2E_PORT + 20;
const ORIGIN = `http://127.0.0.1:${String(PORT)}`;
const TOKEN = randomBytes(24).reduce((s, b) => s + b.toString(16).padStart(2, "0"), "");
const web = fileURLToPath(new URL("..", import.meta.url));
const b64u = (b: Uint8Array) => base64urlnopad.encode(b);
const RS = (rupees: number) => BigInt(rupees) * 100n;

let served: Served;
let dir: string;

test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "saakshi-demo-e2e-"));
  const env: Record<string, string> = {
    MODE: "cohosted",
    DEMO_MODE: "true",
    DEMO_SEED: b64u(randomBytes(32)),
    DEMO_RESET_TOKEN: TOKEN,
    PUBLIC_ORIGIN: ORIGIN,
    SECRETS_FILE: join(dir, "none.json"),
    SEQUENCER_SECRET_KEY: b64u(ed25519.utils.randomSecretKey()),
    PII_ENC_KEY: b64u(randomBytes(32)),
    PII_HMAC_KEY: b64u(randomBytes(32)),
    DATABASE_URL_COOP: `pglite:${join(dir, "coop")}`,
    LOG_LEVEL: "silent",
    BATCH_INTERVAL_MS: "50",
    GOSSIP_INTERVAL_MS: "3600000",
    SECURE_COOKIES: "false",
    WEB_ROOT: join(web, "dist"),
    PORTAL_ROOT: join(web, "dist-portal"),
  };
  for (const id of WITNESSES) {
    env[`WITNESS_SECRET_KEY_${id.toUpperCase()}`] = b64u(ed25519.utils.randomSecretKey());
    env[`DATABASE_URL_W_${id.toUpperCase()}`] = `pglite:${join(dir, `w_${id}`)}`;
  }
  served = await serve(env, { port: PORT, host: "127.0.0.1" });
});

test.afterAll(async () => {
  await served.close();
  rmSync(dir, { recursive: true, force: true });
});

async function axe(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function logId(page: Page): Promise<string> {
  const res = await page.request.get(`${ORIGIN}/v1/config`);
  return ((await res.json()) as { logId: string }).logId;
}

/** Checks a demo card in the portal; returns the balance shown. */
async function checkCard(page: Page, member: string): Promise<string> {
  const t = messages("en");
  await page.goto(`${ORIGIN}/w/regulator/portal/`);
  const line = page.getByRole("listitem").filter({ hasText: t("demo.cardOf", { name: member }) });
  const code = (await line.locator("code").textContent()) ?? "";
  await page.getByLabel(t("portal.code")).fill(code);
  await page.getByRole("button", { name: t("portal.check") }).click();
  await expect(page.getByTestId("verdict")).toContainText("✅", { timeout: 20_000 });
  return (await page.getByTestId("portal-balance").textContent()) ?? "";
}

test("a visitor tries the demo as a teller, a member and the regulator; the reset starts afresh", async ({
  browser,
}) => {
  const t = messages("en");
  const context = await browser.newContext({ baseURL: ORIGIN });
  const page = await context.newPage();
  const firstLog = await logId(page);
  expect(firstLog).toMatch(/^saakshi-demo-\d{8}-\d{6}$/);

  // The staff app: banner, persona picker, sign in as a teller with the demo's key.
  await page.goto("/");
  await expect(page.getByRole("note")).toHaveText(t("demo.banner", { minutes: 10 }));
  await axe(page);
  await page
    .getByRole("button", {
      name: t("demo.signInAs", { name: `Sita Teller (${t("role.TELLER")})` }),
    })
    .click();
  await expect(page.getByRole("link", { name: "🔑 k_teller1" })).toBeVisible();
  await expect(page.getByRole("note")).toBeVisible();

  // A deposit to a seeded member, witnessed like any other.
  await page
    .getByRole("navigation")
    .getByRole("link", { name: t("nav.deposit") })
    .click();
  await page.getByLabel(t("money.accountRef")).fill("Sunita");
  await page.getByRole("button", { name: /Sunita Shrestha/ }).click();
  await page.getByLabel(t("money.amount")).fill("1000");
  await page.getByRole("button", { name: t("deposit.submit") }).click();
  await expect(page.locator("strong", { hasText: `✅ ${t("status.committed")}` })).toBeVisible(
    WITNESSED,
  );

  // The member portal, with the demo card's code: seeded Rs 95,750 plus the deposit.
  expect(await checkCard(page, "Sunita Shrestha")).toBe(formatPaisa(RS(96_750), "en"));
  await expect(page.getByRole("note")).toBeVisible();
  await axe(page);

  // The oversight app, linked from the persona picker, signs the regulator in by itself.
  // A reload forgets the in-memory key; the demo hands it out again.
  await page.goto("/");
  await page.getByRole("button", { name: t("demo.useKey", { name: "Sita Teller" }) }).click();
  await expect(page.getByRole("link", { name: "🔑 k_teller1" })).toBeVisible();
  await page.getByRole("button", { name: t("common.signOut") }).click();
  await page
    .getByRole("link", {
      name: t("demo.openAs", { name: `Regulator One (${t("role.REGULATOR")})` }),
    })
    .click();
  await expect(page.getByTestId("who")).toContainText("regulator1", { timeout: 20_000 });
  await expect(page.getByRole("note")).toBeVisible();
  await axe(page);

  // The nightly reset: a new log, the deposit gone, the seed back.
  const reset = await page.request.post(`${ORIGIN}/v1/demo/reset`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  expect(reset.status()).toBe(202);
  await expect
    .poll(() => logId(page).catch(() => firstLog), { timeout: 60_000 })
    .not.toBe(firstLog);
  expect(await checkCard(page, "Sunita Shrestha")).toBe(formatPaisa(RS(95_750), "en"));
  await context.close();
});

test("the persona picker in Nepali", async ({ browser }) => {
  const locale: Locale = "ne";
  const t = messages(locale);
  const en = messages("en");
  const context = await browser.newContext({ baseURL: ORIGIN });
  const page = await context.newPage();
  await page.goto("/");
  await page
    .getByRole("button", { name: `${en("common.language")}: ${en("common.otherLanguage")}` })
    .click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ne");
  await expect(page.getByRole("note")).toHaveText(t("demo.banner", { minutes: 10 }));
  await expect(page.getByRole("heading", { name: t("demo.title") })).toBeVisible();
  await axe(page);
  await page
    .getByRole("button", {
      name: t("demo.signInAs", { name: `Hari Manager (${t("role.MANAGER")})` }),
    })
    .click();
  await expect(page.getByRole("link", { name: "🔑 k_manager1" })).toBeVisible();
  await context.close();
});
