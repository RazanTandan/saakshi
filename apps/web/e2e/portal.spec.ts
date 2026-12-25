/**
 * Milestone 6's proof (Spec 01 J9): a member verifies their balance in the portal served by
 * the regulator's witness **with the coop's API stopped**.
 *
 * This spec runs its own separated network (3 witnesses and the sequencer on their own ports,
 * as in a real deployment), makes a member through the staff app, then shuts the sequencer
 * down (the coop API goes with it) before opening the portal. The card is checked by typing
 * the backup code, in English and Nepali, and by scanning its QR code with a fake camera.
 */
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { cardCodes, parseCardInput } from "@saakshi/shared";
import { formatPaisa, type Locale } from "../src/lib/money.ts";
import { writeQrVideo } from "./fake-camera.ts";
import { SeparatedNetwork } from "./separated.ts";
import { E2E_PORT, messages } from "./state.ts";
import { RS } from "./staff.ts";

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

let net: SeparatedNetwork;
let regulatorUrl = "";
let sequencerUrl = "";

test.beforeAll(async () => {
  net = await SeparatedNetwork.start(E2E_PORT);
  regulatorUrl = net.witnessUrls.regulator;
  sequencerUrl = net.sequencerUrl;
});

test.afterAll(async () => {
  await net.close();
  rmSync(camera, { force: true });
});

const signIn = (browser: Parameters<SeparatedNetwork["signIn"]>[0], username: string) =>
  net.signIn(browser, username);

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
  await net.stopSequencer();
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
    expect(new URL(url).origin).not.toBe(sequencerUrl);
    expect(url).not.toContain(code);
  }
  expect(requests.some((u) => u.startsWith(net.witnessUrls.auditor))).toBe(true);
  await context.close();
});
