/** The entry page: says it is a concept, says what it solves, and shows a changed record caught. */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { landing } from "../src/i18n/landing.ts";
import { renderApp } from "./ui.tsx";

afterEach(() => {
  cleanup();
});

/** Every string in the entry page's text, except links and source names. */
function strings(v: unknown, key = ""): string[] {
  if (typeof v === "string") return key === "href" || key === "source" ? [] : [v];
  if (typeof v !== "object" || v === null) return [];
  return Object.entries(v).flatMap(([k, x]) => strings(x, k));
}

describe("entry page", () => {
  it("says it is a concept project and lists what it solves, above the sign-in", async () => {
    await renderApp();
    await screen.findByRole("heading", { name: "Staff sign in" });
    expect(screen.getByText(/built to showcase an idea\. It is not a real service/)).toBeDefined();
    const solves = screen.getByRole("region", { name: "What it solves" });
    expect(within(solves).getAllByRole("rowheader")).toHaveLength(4);
  });

  it("lets a visitor change the example record, and shows the witnesses no longer match", async () => {
    const { user } = await renderApp();
    const slip = await screen.findByRole("figure", { name: "Example record" });
    expect(within(slip).getAllByText("Signed")).toHaveLength(3);
    await user.click(within(slip).getByRole("button", { name: "Change this old record" }));
    expect(within(slip).getByText("Rs 9,00,000.00")).toBeDefined();
    expect(within(slip).getAllByText("No match")).toHaveLength(3);
    expect(within(slip).getByRole("status").textContent).toMatch(/^Caught/);
    await user.click(within(slip).getByRole("button", { name: "Put it back" }));
    expect(within(slip).getByText("Rs 5,000.00")).toBeDefined();
  });

  it("is complete in Nepali", () => {
    const ne = strings(landing.ne);
    expect(ne).toHaveLength(strings(landing.en).length);
    for (const s of ne) expect(s).toMatch(/[\u0900-\u097F]/);
  });
});
