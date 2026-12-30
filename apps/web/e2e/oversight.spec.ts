/**
 * Milestone 7's proof: **a flagged loan is vetoed; an approver is rotated.**
 *
 * A separated network (each witness and the sequencer on its own port) with the default policy,
 * except that adding a key waits 20 seconds instead of 24 hours, so the rotation can finish
 * inside one test. The loan's 24-hour veto window is unchanged: the veto lands inside it.
 * Regulators, auditors and governors use the oversight app served by their own witness and
 * submit cross-origin to the sequencer; coop staff use the staff app served by the coop.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { DEFAULT_POLICY } from "@saakshi/shared";
import { formatPaisa, type Locale } from "../src/lib/money.ts";
import { LedgerClient } from "./ledger.ts";
import { SeparatedNetwork } from "./separated.ts";
import { E2E_PORT, messages } from "./state.ts";
import { RS, type Staff, WITNESSED } from "./staff.ts";

const GOV_TIMELOCK_SEC = 20;
let net: SeparatedNetwork;
let manager: LedgerClient;
/** Every browser context this spec opens, closed before the servers (open keep-alive
 * connections would otherwise hold the servers' close). */
const contexts: BrowserContext[] = [];
async function newContext(browser: Browser, baseURL?: string): Promise<BrowserContext> {
  const c = await browser.newContext(baseURL === undefined ? {} : { baseURL });
  contexts.push(c);
  return c;
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  net = await SeparatedNetwork.start(E2E_PORT + 10, {
    ...DEFAULT_POLICY,
    governance: { ...DEFAULT_POLICY.governance, timelockSec: GOV_TIMELOCK_SEC },
  });
  manager = await LedgerClient.open(
    net.sequencerUrl,
    net.keyFileOf("manager1"),
    "manager1",
    net.passwordOf("manager1"),
  );
});

test.afterAll(async () => {
  for (const c of contexts) await c.close().catch(() => undefined);
  await net.close();
});

const coop = (username: string) =>
  LedgerClient.open(net.sequencerUrl, net.keyFileOf(username), username, net.passwordOf(username));

async function axe(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

interface ProposalJson {
  seq: number;
  state: string;
  action: Record<string, unknown>;
}

/** The newest live proposal matching `pick`, from the sequencer's staff API. */
async function proposal(pick: (a: Record<string, unknown>) => boolean): Promise<ProposalJson> {
  const { items } = await manager.api.get<{ items: ProposalJson[] }>("/v1/proposals?limit=100");
  const found = items.filter((p) => pick(p.action)).sort((a, b) => b.seq - a.seq)[0];
  if (found === undefined) throw new Error("no such proposal");
  return found;
}

/** Opens the oversight app from a witness and signs in with a key file. */
async function oversight(
  browser: Browser,
  witness: "regulator" | "auditor" | "federation",
  personId: string,
  locale: Locale = "en",
): Promise<Page> {
  const page = await (await newContext(browser)).newPage();
  await page.goto(`${net.witnessUrls[witness]}/oversight/`);
  const en = messages("en");
  if (locale === "ne") {
    await page
      .getByRole("button", { name: `${en("common.language")}: ${en("common.otherLanguage")}` })
      .click();
    await expect(page.locator("html")).toHaveAttribute("lang", "ne");
  }
  const t = messages(locale);
  // A standalone witness shows its dashboard only to its own organisation: a wrong token, then
  // the right one.
  await expect(page.getByRole("heading", { name: t("oversight.tokenTitle") })).toBeVisible();
  await axe(page);
  const token = page.getByLabel(t("oversight.tokenLabel"));
  await token.fill("not-the-token");
  await page.getByRole("button", { name: t("oversight.tokenSubmit") }).click();
  await expect(page.getByRole("alert")).toHaveText(t("oversight.tokenRefused"));
  await token.fill(net.operatorTokens[witness]);
  await page.getByRole("button", { name: t("oversight.tokenSubmit") }).click();
  await expect(page.getByRole("heading", { name: t("oversight.signInTitle") })).toBeVisible();
  await axe(page);
  const form = page.locator("form", {
    has: page.getByRole("heading", { name: t("key.importTitle") }),
  });
  await form.getByLabel(t("key.importTitle")).setInputFiles({
    name: `${personId}.json`,
    mimeType: "application/json",
    buffer: Buffer.from(net.keyFileOf(personId)),
  });
  await form.getByLabel(t("oversight.newPassword")).fill("oversight-password");
  await form.getByRole("button", { name: t("key.importButton") }).click();
  await expect(page.getByTestId("who")).toContainText(personId);
  await axe(page);
  return page;
}

function card(page: Page, seq: number, locale: Locale = "en") {
  return page.getByRole("listitem", { name: messages(locale)("proposals.detail", { seq }) });
}

async function approveIn(page: Page, seq: number, locale: Locale = "en"): Promise<void> {
  const t = messages(locale);
  const c = card(page, seq, locale);
  await c.getByRole("button", { name: t("proposals.approve") }).click({ timeout: 20_000 });
  await expect(c.getByText(`✅ ${t("status.committed")}`)).toBeVisible(WITNESSED);
}

/** Opens a proposal from the staff app's list, with the given status filter. */
async function openProposal(s: Staff, status: string, seq: number): Promise<void> {
  await s.nav("nav.proposals").click();
  await s.page.getByLabel(s.t("proposals.filter")).selectOption(status);
  await s.page.getByRole("link", { name: s.t("proposals.detail", { seq }) }).click();
}

test("a flagged loan is visible to the regulator at once and vetoed", async ({ browser }) => {
  // Setup through the API: a borrower, and a cash count that does not match the vault.
  const teller = await coop("teller1");
  const member = await teller.openMember(manager, "Ramesh Related");
  const count = await teller.sign("PROPOSE", {
    action: { type: "CASH_COUNT", branchId: "ktm", countedPaisa: "123" },
  });
  await manager.sign("APPROVE", { proposalSeq: count });
  await teller.sign("EXECUTE", { proposalSeq: count });

  // A board member records that the borrower is the manager's spouse, then proposes a loan.
  const board = await net.signIn(browser, "board1");
  const t = board.t;
  await board.nav("nav.members").click();
  await board.page.getByLabel(t("members.searchLabel")).fill(member.memberNo);
  await board.page.getByRole("link", { name: member.memberNo }).click();
  const declare = board.page.locator("form", {
    has: board.page.getByRole("heading", { name: t("related.declare") }),
  });
  await declare
    .getByLabel(t("related.insider"))
    .selectOption({ label: `Hari Manager (${t("role.MANAGER")})` });
  await declare.getByLabel(t("related.relationshipLabel")).selectOption("SPOUSE");
  await declare.getByRole("button", { name: t("related.submit") }).click();
  await expect(board.page.getByTestId("related-parties")).toContainText("Hari Manager");
  await board.axe();
  await board.page.getByRole("link", { name: t("loan.title") }).click();
  await board.page.getByLabel(t("money.amount")).fill("300000");
  const flags = board.page.getByTestId("loan-flags");
  await expect(flags).toContainText(t("proposals.flag.RELATED_PARTY"));
  await expect(flags).toContainText(t("proposals.flag.LARGE"));
  await board.page.getByLabel(t("loan.collateral")).setInputFiles({
    name: "lalpurja.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("land ownership certificate (synthetic)"),
  });
  await board.axe();
  await board.page.getByRole("button", { name: t("loan.submit") }).click();
  await board.witnessed();
  const loan = await proposal(
    (a) => a["type"] === "LOAN_DISBURSE" && a["borrowerAccountRef"] === member.accountRef,
  );

  // The regulator, on their own witness's page, sees it flagged from the moment of proposal.
  const reg = await oversight(browser, "regulator", "regulator1");
  const c = card(reg, loan.seq);
  await expect(c).toContainText(t("proposals.flag.RELATED_PARTY"), { timeout: 20_000 });
  await expect(c).toContainText(t("proposals.flag.LARGE"));
  await expect(c.getByTestId("veto-window")).toBeVisible();
  await expect(reg.getByTestId("flagged-count")).not.toHaveText("0");
  await expect(reg.getByTestId("variances")).toContainText("ktm");
  await expect(reg.getByTestId("variances")).toContainText(formatPaisa(123n, "en"));
  await axe(reg);
  await c.getByLabel(t("oversight.vetoReason")).selectOption("RELATED_PARTY_CONCERN");
  await c.getByRole("button", { name: t("oversight.veto") }).click();
  await expect(c.getByText(`✅ ${t("status.committed")}`)).toBeVisible(WITNESSED);
  await expect(c.getByTestId("veto-delivery")).toHaveText(
    t("oversight.vetoDelivered", { count: 3, total: 3 }),
  );
  await expect(c.getByTestId("closed-status")).toHaveText(
    t("portal.proposalStatus.VETOED"),
    WITNESSED,
  );
  await axe(reg);

  // The coop sees the veto, and no money moved.
  await openProposal(board, "vetoed", loan.seq);
  await expect(board.page.getByTestId("proposal-state")).toHaveText(t("proposals.state.vetoed"));
  await expect(board.page.getByRole("button", { name: t("proposals.execute") })).toHaveCount(0);
  const account = await manager.api.get<{ balancePaisa: string; loans: unknown[] }>(
    `/v1/accounts/${member.accountRef}`,
  );
  expect(account).toMatchObject({ balancePaisa: "0", loans: [] });
  await board.close();
  await reg.context().close();
});

test("a fully approved large withdrawal alerts the auditor, who can still veto it", async ({
  browser,
}) => {
  const teller = await coop("teller1");
  const { accountRef } = await teller.openMember(manager, "Sita Large");
  await teller.sign("DEPOSIT", { accountRef, amountPaisa: "50000000", channel: "COUNTER" });
  const seq = await teller.sign("PROPOSE", {
    action: { type: "WITHDRAWAL", accountRef, amountPaisa: "40000000" },
  });
  await manager.sign("APPROVE", { proposalSeq: seq });
  await (await coop("board1")).sign("APPROVE", { proposalSeq: seq });

  const aud = await oversight(browser, "auditor", "auditor1", "ne");
  const t = messages("ne");
  const alert = aud
    .getByTestId("alerts")
    .getByRole("listitem")
    .filter({
      hasText: t("oversight.largeApproved"),
    });
  await expect(alert).toContainText(formatPaisa(40_000_000n, "ne"), { timeout: 20_000 });
  await axe(aud);
  await alert.getByRole("link").click();
  await expect(card(aud, seq, "ne")).toBeInViewport();
});

test("an approver is rotated: old key revoked at once, new key added after its time-lock, and it approves", async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const t = messages("en");
  const ne = messages("ne");

  // The manager proposes revoking board2's key (a lost laptop).
  const mgr = await net.signIn(browser, "manager1");
  await mgr.nav("nav.staffKeys").click();
  let row = mgr.page.getByRole("row", { name: "Maya Board" });
  await expect(row.getByTestId("key-status")).toContainText(t("keys.keyStatus.ACTIVE"));
  await mgr.axe();
  await row.getByLabel(t("keys.reason")).selectOption("KEY_COMPROMISED");
  await row.getByRole("button", { name: t("keys.proposeRevoke") }).click();
  await expect(row.getByText(`✅ ${t("status.committed")}`)).toBeVisible(WITNESSED);
  const revoke = await proposal((a) => a["type"] === "GOV_REVOKE_KEY" && a["keyId"] === "k_board2");

  // Two governors from different organisations approve, each on their own witness's page;
  // the auditor's governor works in Nepali.
  const govReg = await oversight(browser, "regulator", "gov_reg");
  const govAud = await oversight(browser, "auditor", "gov_aud", "ne");
  await approveIn(govReg, revoke.seq);
  await approveIn(govAud, revoke.seq, "ne");
  await axe(govAud);

  // No time-lock on a revocation: the manager executes at once.
  await openProposal(mgr, "ready", revoke.seq);
  await mgr.page.getByRole("button", { name: t("proposals.execute") }).click();
  await expect(mgr.page.getByTestId("proposal-state")).toHaveText(
    t("proposals.state.executed"),
    WITNESSED,
  );

  // board2 signs in on a new laptop: no key on the ledger, so they create one.
  const b2 = await (await newContext(browser, net.sequencerUrl)).newPage();
  await b2.goto("/");
  await b2.getByLabel(t("login.username")).fill("board2");
  await b2.getByLabel(t("login.password")).fill(net.passwordOf("board2"));
  await b2.getByRole("button", { name: t("login.submit") }).click();
  await expect(b2.getByText(t("key.noKey"))).toBeVisible();
  const create = b2.locator("form", {
    has: b2.getByRole("heading", { name: t("key.generateTitle") }),
  });
  await create.getByLabel(t("login.password")).fill(net.passwordOf("board2"));
  await create.getByRole("button", { name: t("key.generateButton") }).click();
  await expect(b2.getByRole("status").filter({ hasText: t("key.pending") })).toBeVisible();
  await axe(b2);

  // The manager proposes the enrolled key; the same two governors approve.
  await mgr.nav("nav.home").click();
  await mgr.nav("nav.staffKeys").click();
  row = mgr.page.getByRole("row", { name: "Maya Board" });
  await expect(row.getByTestId("key-status")).toContainText(t("keys.keyStatus.PENDING"));
  await row.getByRole("button", { name: t("keys.proposeAdd") }).click();
  await expect(row.getByText(`✅ ${t("status.committed")}`)).toBeVisible(WITNESSED);
  const add = await proposal((a) => a["type"] === "GOV_ADD_KEY" && a["personId"] === "board2");
  const newKeyId = String(add.action["keyId"]);
  await approveIn(govReg, add.seq);
  await approveIn(govAud, add.seq, "ne");
  await expect(card(govReg, add.seq).getByTestId("veto-window")).toBeVisible();

  // After the (test-shortened) time-lock the manager executes it.
  await expect
    .poll(async () => (await proposal((a) => a["keyId"] === newKeyId)).state, {
      timeout: (GOV_TIMELOCK_SEC + 15) * 1000,
    })
    .toBe("ready");
  await openProposal(mgr, "ready", add.seq);
  await mgr.page.getByRole("button", { name: t("proposals.execute") }).click();
  await expect(mgr.page.getByTestId("proposal-state")).toHaveText(
    t("proposals.state.executed"),
    WITNESSED,
  );

  // A loan for an unrelated borrower: proposed by the manager, approved by board1 and by
  // board2 with the new key.
  const teller = await coop("teller1");
  const member = await teller.openMember(manager, "Sunita Plain");
  await mgr.nav("nav.members").click();
  await mgr.page.getByLabel(t("members.searchLabel")).fill(member.memberNo);
  await mgr.page.getByRole("link", { name: member.memberNo }).click();
  await mgr.page.getByRole("link", { name: t("loan.title") }).click();
  await mgr.page.getByLabel(t("money.amount")).fill("100000");
  await expect(mgr.page.getByTestId("loan-flags")).toContainText(t("loan.unflagged"));
  await mgr.page.getByLabel(t("loan.collateral")).setInputFiles({
    name: "lease.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("shop lease (synthetic)"),
  });
  await mgr.page.getByRole("button", { name: t("loan.submit") }).click();
  await mgr.witnessed();
  const loan = await proposal(
    (a) => a["type"] === "LOAN_DISBURSE" && a["borrowerAccountRef"] === member.accountRef,
  );
  await (await coop("board1")).sign("APPROVE", { proposalSeq: loan.seq });

  // board2's browser: reloading picks up the new key, locked; unlock it with the password.
  await b2.reload();
  await b2.getByRole("link", { name: t("key.title") }).click();
  const unlock = b2.locator("form", {
    has: b2.getByRole("heading", { name: t("key.unlockTitle") }),
  });
  await unlock.getByLabel(t("login.password")).fill(net.passwordOf("board2"));
  await unlock.getByRole("button", { name: t("key.unlock") }).click();
  await expect(b2.getByRole("link", { name: newKeyId })).toBeVisible();
  await b2
    .getByRole("navigation")
    .getByRole("link", { name: t("nav.proposals") })
    .click();
  await b2.getByRole("link", { name: t("proposals.detail", { seq: loan.seq }) }).click();
  await b2.getByRole("button", { name: t("proposals.approve") }).click();
  await expect(b2.locator("strong", { hasText: `✅ ${t("status.committed")}` })).toBeVisible(
    WITNESSED,
  );
  await expect(b2.getByTestId("proposal-state")).toHaveText(t("proposals.state.ready"), WITNESSED);

  // The manager executes: the borrower is credited.
  await openProposal(mgr, "ready", loan.seq);
  await mgr.page.getByRole("button", { name: t("proposals.execute") }).click();
  await expect(mgr.page.getByTestId("proposal-state")).toHaveText(
    t("proposals.state.executed"),
    WITNESSED,
  );
  await mgr.page.getByRole("link", { name: t("account.title") }).click();
  await expect(mgr.page.getByTestId("balance")).toHaveText(formatPaisa(RS(100_000), "en"));
  // The old key is gone for good: the ledger lists it as revoked on every witness.
  for (const url of Object.values(net.witnessUrls)) {
    const k = (await (await fetch(`${url}/v1/keys/k_board2`)).json()) as { status: string };
    expect(k.status).toBe("REVOKED");
  }
  expect(ne("oversight.title")).toBe("साक्षी निगरानी");
  await mgr.close();
  await b2.context().close();
  await govReg.context().close();
  await govAud.context().close();
});
