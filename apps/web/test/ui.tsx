/** Renders the real app against the test server and drives it like a staff member would. */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { inject } from "vitest";
import { App } from "../src/App.tsx";
import { createI18n } from "../src/i18n/index.ts";
import { keyFileOf, serverFetch } from "./client.ts";

export async function renderApp(path = "/", locale: "en" | "ne" = "en") {
  const i18n = await createI18n(locale);
  const fetchImpl = serverFetch();
  const Router = ({ children }: { children: ReactNode }) => (
    <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
  );
  const user = userEvent.setup();
  const view = render(<App i18n={i18n} fetch={fetchImpl} kdfIterations={1_000} Router={Router} />);
  return { user, view, i18n, fetch: fetchImpl };
}

export function passwordOf(username: string): string {
  const s = inject("staff").find((x) => x.username === username);
  if (s === undefined) throw new Error(`unknown staff ${username}`);
  return s.password;
}

type User = ReturnType<typeof userEvent.setup>;

/** Signs in; on first use imports the person's key file and encrypts it with the password. */
export async function signIn(user: User, username: string): Promise<void> {
  await user.type(await screen.findByLabelText("Username"), username);
  await user.type(screen.getByLabelText("Password"), passwordOf(username));
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  // Either the key screen (first time in this browser) or the app with its key indicator.
  const landed = await waitFor(
    () => {
      const el =
        screen.queryByRole("heading", { name: "Import your key file" }) ??
        screen.queryByRole("link", { name: /^(k_\w+|Your signing key)$/ });
      if (el === null) throw new Error("still signing in");
      return el;
    },
    { timeout: 10_000 },
  );
  if (landed.tagName === "H2") {
    const form = landed.closest("form");
    if (form === null) throw new Error("import form missing");
    const file = new File([keyFileOf(username)], `${username}.json`, { type: "application/json" });
    await user.upload(within(form).getByLabelText("Import your key file"), file);
    await user.type(within(form).getByLabelText("Password"), passwordOf(username));
    await user.click(within(form).getByRole("button", { name: "Import and encrypt" }));
  }
  await screen.findByRole("link", { name: `k_${username}` }, { timeout: 10_000 });
}

/** A tiny valid PNG (magic bytes checked by the API). */
export function pngFile(): File {
  const bytes = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);
  return new File([bytes], "id.png", { type: "image/png" });
}

export const randomNid = (): string => `NID-${String(Math.floor(Math.random() * 1e9))}`;
