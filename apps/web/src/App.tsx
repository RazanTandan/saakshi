import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import type { i18n } from "i18next";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { BrowserRouter, Route, Routes, useLocation } from "react-router";
import type { EventFeed } from "./lib/intents.ts";
import { AccountPage } from "./pages/AccountPage.tsx";
import { CashCountPage, DepositPage, WithdrawPage } from "./pages/CashPages.tsx";
import { HomePage } from "./pages/HomePage.tsx";
import { KeyPage } from "./pages/KeyPage.tsx";
import { NewLoanPage } from "./pages/LoanPages.tsx";
import { LoginPage } from "./pages/LoginPage.tsx";
import { MemberPage, MembersPage } from "./pages/MembersPage.tsx";
import { NewMemberPage } from "./pages/NewMemberPage.tsx";
import { ProposalPage, ProposalsPage } from "./pages/ProposalsPage.tsx";
import { StaffKeysPage } from "./pages/StaffKeysPage.tsx";
import { SessionProvider, useSession } from "./session.tsx";
import { Loading } from "./ui/common.tsx";
import { EventsContext } from "./ui/intent.tsx";
import { Layout } from "./ui/Layout.tsx";

/** Remounts its page on every navigation, so following a nav link to the same page starts afresh. */
function Fresh({ children }: { children: ReactNode }) {
  return <div key={useLocation().key}>{children}</div>;
}

/** Server events are hints: refresh what they touch. */
function LiveRefresh({ events }: { events: EventFeed | undefined }) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (events === undefined) return;
    return events.subscribe((e) => {
      if (e.type === "witness.status") void queryClient.invalidateQueries({ queryKey: ["health"] });
      else {
        void queryClient.invalidateQueries({ queryKey: ["proposals"] });
        void queryClient.invalidateQueries({ queryKey: ["account"] });
      }
    });
  }, [events, queryClient]);
  return null;
}

function Shell() {
  const { phase, me, signer, storedKey, generation } = useSession();
  // Right after each sign-in, a staff member without a usable key here is shown the key screen
  // first; they may go back and browse without signing.
  const [dismissedAt, setDismissedAt] = useState(-1);
  const keyPromptDismissed = dismissedAt === generation;

  if (phase === "loading") return <Loading />;
  if (phase === "signed-out" || me === null) return <LoginPage />;
  const needsKey =
    signer === null &&
    !keyPromptDismissed &&
    (me.keyStatus !== "ACTIVE" || storedKey?.publicKey !== me.publicKey);
  if (needsKey) {
    return (
      <KeyPage
        onSkip={() => {
          setDismissedAt(generation);
        }}
      />
    );
  }
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="key" element={<KeyPage />} />
        <Route path="members" element={<MembersPage />} />
        <Route
          path="members/new"
          element={
            <Fresh>
              <NewMemberPage />
            </Fresh>
          }
        />
        <Route path="members/:id" element={<MemberPage />} />
        <Route path="accounts/:ref" element={<AccountPage />} />
        <Route
          path="deposit"
          element={
            <Fresh>
              <DepositPage />
            </Fresh>
          }
        />
        <Route
          path="withdraw"
          element={
            <Fresh>
              <WithdrawPage />
            </Fresh>
          }
        />
        <Route
          path="loans/new"
          element={
            <Fresh>
              <NewLoanPage />
            </Fresh>
          }
        />
        <Route
          path="cash-count"
          element={
            <Fresh>
              <CashCountPage />
            </Fresh>
          }
        />
        <Route path="staff-keys" element={<StaffKeysPage />} />
        <Route path="proposals" element={<ProposalsPage />} />
        <Route path="proposals/:seq" element={<ProposalPage />} />
      </Route>
    </Routes>
  );
}

export interface AppProps {
  i18n: i18n;
  /** Tests inject a fetch bound to their server, and a MemoryRouter. */
  fetch?: typeof fetch;
  events?: EventFeed;
  kdfIterations?: number;
  Router?: ComponentType<{ children: ReactNode }>;
}

export function App({ i18n, fetch, events, kdfIterations, Router = BrowserRouter }: AppProps) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { staleTime: 5_000, retry: 1, refetchOnWindowFocus: true } },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <SessionProvider
          {...(fetch === undefined ? {} : { fetch })}
          {...(kdfIterations === undefined ? {} : { kdfIterations })}
        >
          <EventsContext.Provider value={events}>
            <LiveRefresh events={events} />
            <Router>
              <Shell />
            </Router>
          </EventsContext.Provider>
        </SessionProvider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}
