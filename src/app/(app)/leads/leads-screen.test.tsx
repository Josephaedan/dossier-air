import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LeadRow } from "@/lib/leads-data";

import { markAllLeadsSeen, removeLead, turnLeadIntoApplication } from "./actions";
import { LeadsScreen } from "./leads-screen";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/leads" }));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));
vi.mock("./actions", () => ({
  turnLeadIntoApplication: vi.fn(async () => ({ ok: true, data: { applicationId: "app-42", created: true } })),
  removeLead: vi.fn(async ({ id }: { id: string }) => ({ ok: true, data: { id } })),
  markAllLeadsSeen: vi.fn(async () => ({ ok: true, data: { count: 1 } })),
}));

const sampleLead = (overrides: Partial<LeadRow> = {}): LeadRow => ({
  id: "lead-1",
  company: "Northwind",
  role: "Senior Backend Engineer",
  title: "Senior Backend Engineer · Northwind",
  location: "Amsterdam",
  mode: "Hybrid",
  salary: "€80k–€95k",
  postingText: "Senior Backend Engineer at Northwind\n- 5+ years TypeScript",
  matchSummary: { band: "Strong fit", hit: 4, total: 5 },
  requests: 2,
  seenAt: null,
  applicationId: null,
  createdAt: new Date("2026-12-21T09:00:00Z"),
  updatedAt: new Date("2026-12-21T15:00:00Z"),
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("LeadsScreen (#20)", () => {
  it("renders a clean empty state when there are no Leads", () => {
    render(<LeadsScreen leads={[]} timeZone="UTC" />);
    expect(screen.getByRole("heading", { level: 1, name: "Leads" })).toBeInTheDocument();
    expect(screen.getByText(/No leads yet/i)).toBeInTheDocument();
    expect(markAllLeadsSeen).not.toHaveBeenCalled();
  });

  it("displays Lead details, unseen badge, folded request count, match summary, and marks unseen Leads seen on arrival", async () => {
    const unseen = sampleLead();
    const seen = sampleLead({
      id: "lead-2",
      company: "Contoso",
      role: "Staff Designer",
      title: "Staff Designer · Contoso",
      requests: 1,
      seenAt: new Date("2026-12-20T12:00:00Z"),
      matchSummary: null,
    });
    render(<LeadsScreen leads={[unseen, seen]} timeZone="UTC" />);

    const [firstCard, secondCard] = screen.getAllByRole("listitem");
    expect(within(firstCard).getByText("Northwind")).toBeInTheDocument();
    expect(within(firstCard).getByText("Senior Backend Engineer")).toBeInTheDocument();
    expect(within(firstCard).getByText("New")).toBeInTheDocument();
    expect(within(firstCard).getByText("2 requests")).toBeInTheDocument();
    expect(within(firstCard).getByText("Strong fit · 4/5")).toBeInTheDocument();
    expect(within(firstCard).getByText(/Amsterdam · Hybrid · €80k–€95k/)).toBeInTheDocument();

    expect(within(secondCard).getByText("Contoso")).toBeInTheDocument();
    expect(within(secondCard).queryByText("New")).not.toBeInTheDocument();
    expect(within(secondCard).queryByText(/requests/)).not.toBeInTheDocument();

    // Unseen badge remains visible during arrival while markAllLeadsSeen clears only rendered unseen ids.
    await waitFor(() => expect(markAllLeadsSeen).toHaveBeenCalledTimes(1));
    expect(markAllLeadsSeen).toHaveBeenCalledWith({ ids: ["lead-1"] });
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("turns a Lead into an Application in one step and opens it", async () => {
    const user = userEvent.setup();
    render(<LeadsScreen leads={[sampleLead({ seenAt: new Date("2026-12-21T10:00:00Z") })]} timeZone="UTC" />);

    await user.click(screen.getByRole("button", { name: "Turn into application" }));
    expect(turnLeadIntoApplication).toHaveBeenCalledWith({ id: "lead-1" });
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/applications/app-42"));
  });

  it("links to the Application when a Lead has already been converted", () => {
    render(
      <LeadsScreen
        leads={[sampleLead({ seenAt: new Date("2026-12-21T10:00:00Z"), applicationId: "app-99" })]}
        timeZone="UTC"
      />,
    );
    expect(screen.queryByRole("button", { name: "Turn into application" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open application" })).toHaveAttribute("href", "/applications/app-99");
  });

  it("deletes a Lead when Delete is clicked and expands the posting text", async () => {
    const user = userEvent.setup();
    render(<LeadsScreen leads={[sampleLead({ seenAt: new Date("2026-12-21T10:00:00Z") })]} timeZone="UTC" />);

    await user.click(screen.getByText("View posting"));
    expect(screen.getByText(/5\+ years TypeScript/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    expect(removeLead).toHaveBeenCalledWith({ id: "lead-1" });
    await waitFor(() => expect(screen.queryByText("Northwind")).not.toBeInTheDocument());
  });

  it("shows a Lead is being turned into an Application, on that button only (#86)", async () => {
    vi.mocked(turnLeadIntoApplication).mockReturnValueOnce(new Promise(() => {}));
    render(<LeadsScreen leads={[sampleLead({ seenAt: new Date("2026-12-21T10:00:00Z") })]} timeZone="UTC" />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Turn into application" }));
    expect(screen.getByRole("button", { name: "Turning it into an application…" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete" })).not.toHaveAttribute("aria-busy");
  });
});
