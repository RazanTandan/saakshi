/**
 * Step 9.4: the public demo's screens against a real DEMO_MODE server (test/global-setup.ts):
 * the persona picker and banner, the demo key offered again after a reload, the oversight app
 * signing a persona in from its link, and the demo cards in the member portal.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { inject } from "vitest";
import { App } from "../src/App.tsx";
import { createI18n } from "../src/i18n/index.ts";
import { fetchDemo } from "../src/lib/demo.ts";
import { OversightApp } from "../src/oversight/OversightApp.tsx";
import { PortalApp } from "../src/portal/PortalApp.tsx";
import { serverFetch } from "./client.ts";

afterEach(() => {
  cleanup();
});

const SLOW = { timeout: 20_000 };
const BANNER = /Demo with synthetic data/;

async function renderStaff(fetchImpl = serverFetch(inject("demoBase"))) {
  const i18n = await createI18n("en");
  const Router = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={["/"]}>{children}</MemoryRouter>
  );
  render(<App i18n={i18n} fetch={fetchImpl} kdfIterations={1_000} Router={Router} />);
  return { user: userEvent.setup(), fetchImpl };
}

describe("public demo screens (step 9.4)", () => {
  it("signs a persona in from the picker, and offers the demo key again after a reload", async () => {
    const { user, fetchImpl } = await renderStaff();
    expect((await screen.findByRole("note", {}, SLOW)).textContent).toMatch(BANNER);
    expect(screen.queryByLabelText("Password")).toBeNull();
    const codes = screen.getAllByRole("listitem").filter((li) => li.querySelector("code"));
    expect(codes).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Sign in as Sita Teller (Teller)" }));
    await screen.findByRole("link", { name: "🔑 k_teller1" }, SLOW);
    expect(screen.getByRole("note").textContent).toMatch(BANNER);
    cleanup();

    // A reload: the session cookie resumes, the in-memory key is gone.
    const again = await renderStaff(fetchImpl);
    await again.user.click(
      await screen.findByRole("button", { name: "Use the demo key for Sita Teller" }, SLOW),
    );
    await screen.findByRole("link", { name: "🔑 k_teller1" }, SLOW);
  });

  it("opens the oversight app as the persona named in its link", async () => {
    const i18n = await createI18n("en");
    render(
      <OversightApp
        i18n={i18n}
        pageUrl={`${inject("demoBase")}/w/regulator/oversight/?persona=regulator1`}
        kdfIterations={1_000}
        pollMs={300}
      />,
    );
    expect((await screen.findByTestId("who", {}, SLOW)).textContent).toContain("regulator1");
    expect(screen.getByRole("note").textContent).toMatch(BANNER);
  });

  it("offers the oversight personas of this witness as buttons", async () => {
    const i18n = await createI18n("en");
    render(
      <OversightApp
        i18n={i18n}
        pageUrl={`${inject("demoBase")}/w/auditor/oversight/`}
        kdfIterations={1_000}
        pollMs={300}
      />,
    );
    const demo = (await screen.findByRole("heading", { name: "Try the demo" }, SLOW)).closest(
      "section",
    ) as HTMLElement;
    const names = within(demo)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names).toEqual([
      "Sign in as Governor (Auditor) (Governor)",
      "Sign in as Auditor One (Auditor)",
    ]);
    await userEvent.setup().click(within(demo).getByRole("button", { name: /Auditor One/ }));
    expect((await screen.findByTestId("who", {}, SLOW)).textContent).toContain("auditor1");
  });

  it("shows the demo cards in the member portal", async () => {
    const i18n = await createI18n("en");
    render(<PortalApp i18n={i18n} pageUrl={`${inject("demoBase")}/w/regulator/portal/`} />);
    expect(
      (
        await screen.findByText("Demo cards: type one of these backup codes below.", {}, SLOW)
      ).parentElement?.querySelectorAll("code"),
    ).toHaveLength(2);
    expect(screen.getByRole("note").textContent).toMatch(BANNER);
  });

  it("shows no demo UI when the server is not the demo, or cannot be reached", async () => {
    expect(await fetchDemo(inject("apiBase"))).toBeNull();
    expect(await fetchDemo("http://127.0.0.1:1")).toBeNull();
    expect((await fetchDemo(inject("demoBase")))?.personas).toHaveLength(11);
  });
});
