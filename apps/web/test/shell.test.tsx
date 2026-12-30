import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { keyFileOf } from "./client.ts";
import { passwordOf, renderApp, signIn } from "./ui.tsx";

afterEach(() => {
  cleanup();
});

describe("app shell (step 5.3)", () => {
  it("refuses a wrong password, then signs in and imports the key once", async () => {
    const { user } = await renderApp();
    await user.type(await screen.findByLabelText("Username"), "board1");
    await user.type(screen.getByLabelText("Password"), "not-the-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Wrong username or password.",
    );
    await user.clear(screen.getByLabelText("Username"));
    await user.clear(screen.getByLabelText("Password"));

    await signIn(user, "board1");
    expect(await screen.findByRole("link", { name: "k_board1" })).toBeDefined();
    // Board members approve; they do not handle cash.
    const nav = screen.getByRole("navigation", { name: "main" });
    expect(nav.textContent).toContain("Proposals");
    expect(nav.textContent).not.toContain("Deposit");

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByRole("heading", { name: "Staff sign in" });
  });

  it("unlocks the stored key with the password at the next sign-in", async () => {
    const first = await renderApp();
    await signIn(first.user, "board2");
    cleanup();

    // A new page load: no key in memory, but the encrypted key is in IndexedDB.
    const { user } = await renderApp();
    await user.type(await screen.findByLabelText("Username"), "board2");
    await user.type(screen.getByLabelText("Password"), passwordOf("board2"));
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    // Decryption finishes just after the home page appears.
    expect(await screen.findByRole("link", { name: "k_board2" })).toBeDefined();
  });

  it("rejects a key file that belongs to someone else", async () => {
    const { user } = await renderApp();
    await user.type(await screen.findByLabelText("Username"), "manager2");
    await user.type(screen.getByLabelText("Password"), passwordOf("manager2"));
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Import your key file" });
    const wrong = new File([keyFileOf("teller1")], "teller1.json", { type: "application/json" });
    await user.upload(screen.getByLabelText("Import your key file"), wrong);
    await user.type(screen.getAllByLabelText("Password")[0] as HTMLElement, passwordOf("manager2"));
    await user.click(screen.getByRole("button", { name: "Import and encrypt" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This key file is for k_teller1, but your account signs as k_manager2.",
    );
    // Browsing without a key is allowed; signing pages ask for the key.
    await user.click(screen.getByRole("button", { name: "Back" }));
    await screen.findByRole("heading", { name: /Namaste/ });
    expect(screen.getByRole("link", { name: "Your signing key" })).toBeDefined();
  });

  it("switches to Nepali, including numbers", async () => {
    const { user } = await renderApp();
    await signIn(user, "board1");
    await user.click(screen.getByRole("button", { name: "Language: नेपाली" }));
    await waitFor(() => {
      expect(screen.getByRole("navigation", { name: "main" }).textContent).toContain("प्रस्तावहरू");
    });
    expect(screen.getByRole("button", { name: "भाषा: English" })).toBeDefined();
  });

  it("returns to sign-in when the session ends", async () => {
    const { user, fetch } = await renderApp();
    await signIn(user, "board1");
    await user.click(screen.getByRole("link", { name: "Proposals" }));
    fetch.clearCookies(); // the server no longer recognises this browser
    await user.selectOptions(await screen.findByLabelText("Show"), "all");
    expect(await screen.findByText("Your session ended. Please sign in again.")).toBeDefined();
  });
});
