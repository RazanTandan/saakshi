/**
 * Milestone 6's proof (Spec 01 J9): a member verifies their balance in the portal served by
 * the regulator's witness **with the coop's API stopped**.
 *
 * This spec runs its own separated network (3 witnesses and the sequencer on their own ports,
 * as in a real deployment), makes a member through the staff app, then shuts the sequencer
 * down (the coop API goes with it) before opening the portal. The card is checked by typing
 * the backup code, in English and Nepali, and by scanning its QR code with a fake camera.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { generateLocalNetwork, WITNESSES } from "@saakshi/api/local-network";
import { start, type Running } from "@saakshi/api/runtime";
import { cardCodes, parseCardInput } from "@saakshi/shared";
import { formatPaisa, type Locale } from "../src/lib/money.ts";
import { writeQrVideo } from "./fake-camera.ts";
import { E2E_PORT, messages } from "./state.ts";
import { RS, Staff } from "./staff.ts";

const host = "127.0.0.1";
const witnessPort = (i: number) => E2E_PORT + 1 + i;
const sequencerPort = E2E_PORT + 4;
const sequencerUrl = `http://${host}:${String(sequencerPort)}`;
const regulatorUrl = `http://${host}:${String(witnessPort(0))}`;

// The fake camera's video must exist when the browser starts; the card is drawn into it later.
const camera = join(tmpdir(), `saakshi-card-${String(process.pid)}.y4m`);
writeQrVideo(camera, null);
test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${camera}`,
    ],
  },
});

const web = fileURLToPath(new URL("..", import.meta.url));
let dir = "";
const witnesses: Running[] = [];
let sequencer: Running | undefined;
let staff: { username: string; password: string }[] = [];
const keyFiles: Record<string, string> = {};

test.beforeAll(async () => {
  const net = generateLocalNetwork({
    mode: "compose",
    origin: sequencerUrl,
    witnessUrls: Object.fromEntries(
      WITNESSES.map((id, i) => [id, `http://${host}:${String(witnessPort(i))}`]),
    ),
  });
  staff = net.staff;
  dir = mkdtempSync(join(tmpdir(), "saakshi-e2e-portal-"));
  for (const [path, value] of Object.entries(net.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(value));
    const m = /^\.local\/keys\/(.+)\.json$/.exec(path);
    if (m?.[1] !== undefined) keyFiles[m[1]] = JSON.stringify(value);
  }
  const env: Record<string, string> = {
    NETWORK_CONFIG: join(dir, "config/network.json"),
    SECRETS_FILE: join(dir, ".local/secrets.json"),
    GENESIS_FILE: join(dir, ".local/genesis.json"),
    STAFF_FILE: join(dir, ".local/staff.json"),
    LOG_LEVEL: "silent",
    BATCH_INTERVAL_MS: "50",
    GOSSIP_INTERVAL_MS: "3600000",
    SECURE_COOKIES: "false",
    LOGIN_LIMIT_PER_IP: "10000",
    WEB_ROOT: join(web, "dist"),
    PORTAL_ROOT: join(web, "dist-portal"),
  };
  for (const [i, id] of WITNESSES.entries()) {
    const w = await start({
      ...env,
      MODE: "witness",
      WITNESS_ID: id,
      DATABASE_URL: "pglite:memory",
    });
    witnesses.push(w);
    await w.app.listen({ port: witnessPort(i), host });
  }
  sequencer = await start({ ...env, MODE: "sequencer", DATABASE_URL_COOP: "pglite:memory" });
  await sequencer.app.listen({ port: sequencerPort, host });
});

test.afterAll(async () => {
  await sequencer?.close();
  for (const w of witnesses) await w.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(camera, { force: true });
});

async function signIn(browser: Parameters<typeof Staff.signIn>[0], username: string) {
  const password = staff.find((s) => s.username === username)?.password;
  return Staff.signIn(browser, username, "en", {
    baseURL: sequencerUrl,
    ...(password === undefined ? {} : { password }),
    ...(keyFiles[username] === undefined ? {} : { keyFile: keyFiles[username] }),
  });
}

async function axe(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

/** Types the card code in the portal and checks the verdict and balance. */
async function checkCard(page: Page, locale: Locale, code: string): Promise<void> {
  const t = messages(locale);
  await page.getByLabel(t("portal.code")).fill(code);
  await page.getByRole("button", { name: t("portal.check") }).click();
  await expectVerified(page, locale);
}

async function expectVerified(page: Page, locale: Locale): Promise<void> {
  const t = messages(locale);
  const witnessesText = t("portal.and", {
    a: t("portal.witness.regulator"),
    b: t("portal.witness.auditor"),
  });
  await expect(page.getByTestId("verdict")).toHaveText(
    t("portal.verified", { witnesses: witnessesText }),
    { timeout: 20_000 },
  );
  await expect(page.getByTestId("account-status")).toHaveText(t("portal.status.OPEN"));
  await expect(page.getByTestId("portal-balance")).toHaveText(formatPaisa(RS(24_000), locale));
  await expect(page.getByTestId("portal-available")).toHaveText(formatPaisa(RS(24_000), locale));
}

test("a member verifies their balance with the coop API stopped", async ({ browser }) => {
  // The coop's side: register, open, deposit Rs 25,000, pay out Rs 1,000.
  let s = await signIn(browser, "teller1");
  let t = s.t;
  await s.nav("nav.newMember").click();
  await s.page.getByLabel(t("onboard.fullName")).fill(`Gita Portal ${String(Date.now())}`);
  await s.page.getByLabel(t("onboard.nid")).fill(`NID-${String(Math.floor(Math.random() * 1e9))}`);
  await s.page.getByLabel(t("onboard.kyc")).setInputFiles({
    name: "id.png",
    mimeType: "image/png",
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]),
  });
  await s.page.getByRole("button", { name: t("onboard.submit") }).click();
  const card = s.page.getByRole("region", { name: t("onboard.cardTitle") });
  const code = (await card.getByTestId("fallback-code").textContent()) ?? "";
  const memberNo = /M-\d{6}/.exec((await card.textContent()) ?? "")?.[0] ?? "";
  await s.witnessed();
  await s.close();

  s = await signIn(browser, "manager1");
  t = s.t;
  await s.nav("nav.members").click();
  await s.page.getByLabel(t("members.searchLabel")).fill(memberNo);
  await s.page.getByRole("link", { name: memberNo }).click();
  const shortRef = (await s.page.locator("code", { hasText: "…" }).first().textContent()) ?? "";
  await s.nav("nav.proposals").click();
  await s.act(shortRef, "approve");
  await s.page.getByRole("button", { name: t("proposals.execute") }).click();
  await expect(s.page.getByTestId("proposal-state")).toHaveText(t("proposals.state.executed"), {
    timeout: 20_000,
  });
  await s.close();

  s = await signIn(browser, "teller1");
  t = s.t;
  await s.nav("nav.deposit").click();
  await s.pickAccount(memberNo);
  await s.page.getByLabel(t("money.amount")).fill("25000");
  await s.page.getByRole("button", { name: t("deposit.submit") }).click();
  await s.witnessed();
  await s.nav("nav.withdraw").click();
  await s.pickAccount(memberNo);
  await s.page.getByLabel(t("money.amount")).fill("1000");
  await s.page.getByRole("button", { name: t("withdraw.submitDirect") }).click();
  await s.witnessed();
  await s.close();

  // Witnesses learn that a checkpoint is committed from the sequencer's broadcast; let the
  // last one arrive, then stop the coop: sequencer and API are one process.
  await expect
    .poll(
      async () => {
        const r = await fetch(`${regulatorUrl}/v1/checkpoint`);
        const head = (await r.json()) as { committed?: boolean };
        return head.committed;
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  await sequencer?.close();
  sequencer = undefined;
  await expect(fetch(`${sequencerUrl}/v1/health/live`)).rejects.toThrow();

  // The member's side: the portal from the regulator's witness.
  const context = await browser.newContext({ permissions: ["camera"] });
  const page = await context.newPage();
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(`${regulatorUrl}/portal/`);
  await expect(page.getByRole("heading", { name: messages("en")("portal.title") })).toBeVisible();
  await axe(page);
  await checkCard(page, "en", code);
  await axe(page);

  // Again in Nepali.
  const en = messages("en");
  await page.getByRole("button", { name: en("portal.another") }).click();
  await page
    .getByRole("button", { name: `${en("common.language")}: ${en("common.otherLanguage")}` })
    .click();
  await checkCard(page, "ne", code);
  await axe(page);

  // And by scanning the card's QR code with the (fake) camera.
  const secret = parseCardInput(code);
  if (secret === null) throw new Error(`not a card code: ${code}`);
  writeQrVideo(camera, cardCodes(secret).qrPayload);
  const ne = messages("ne");
  await page.getByRole("button", { name: ne("portal.another") }).click();
  await page.getByRole("button", { name: ne("portal.scan") }).click();
  await expectVerified(page, "ne");

  // Only witnesses were asked, and the card's code was never sent anywhere.
  expect(requests.length).toBeGreaterThan(0);
  for (const url of requests) {
    expect(new URL(url).port).not.toBe(String(sequencerPort));
    expect(url).not.toContain(code);
  }
  expect(requests.some((u) => u.startsWith(`http://${host}:${String(witnessPort(1))}`))).toBe(true);
  await context.close();
});
