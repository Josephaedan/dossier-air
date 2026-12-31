import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import JobsPage from "./page";

/** The background search, which finishes while the page is being read. */
const search = vi.hoisted(() => ({ kept: 2 }));

vi.mock("@/lib/prisma", () => ({ prisma: { postingSearch: { findFirst: async () => null }, profileField: { findMany: async () => [] }, experience: { findMany: async () => [] } } }));
vi.mock("@/lib/profiles", () => ({ listProfiles: async () => [] }));
vi.mock("@/lib/ai/config", () => ({ isAiUsable: async () => false }));
vi.mock("@/lib/connector/handoff", () => ({ handsOffToClaude: async () => false }));
vi.mock("@/lib/job-search/config", () => ({ loadJobSearchConfig: async () => ({}), enabledPortals: () => ["JSEARCH"] }));
vi.mock("@/lib/settings-data", () => ({ loadSettings: async () => ({ archiveAfterDays: 30 }) }));
vi.mock("@/lib/time-zone", () => ({ userTimeZone: async () => "UTC" }));
vi.mock("@/lib/library", () => ({ listLibrary: async () => ({ total: search.kept }), countLibrary: async () => ({ open: search.kept }) }));
vi.mock("@/lib/posting-searches", () => ({
  listSearches: async () => [],
  loadSearch: async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    search.kept = 3;
    return { query: null, portals: [{ id: "JSEARCH", status: "done", found: 3 }] };
  },
}));
vi.mock("./jobs-screen", () => ({
  JobsScreen: ({ library, counts, foundSearch }: { library: { total: number }; counts: { open: number }; foundSearch: { portals: { status: string }[] } }) => (
    <p>{`${foundSearch.portals[0].status}: ${library.total} listed, ${counts.open} open`}</p>
  ),
}));

it("lists everything a search found once it says the search is done (#102)", async () => {
  render(await JobsPage({ params: Promise.resolve({}), searchParams: Promise.resolve({ found: "cm-search" }) }));
  expect(screen.getByText("done: 3 listed, 3 open")).toBeInTheDocument();
});
