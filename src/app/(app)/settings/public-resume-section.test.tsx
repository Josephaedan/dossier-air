import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import { copyText } from "@/lib/copy-text";

import { addPublicOrigin, removePublicOrigin, renderLatestResumeNow, savePublicResume } from "./public-resume-actions";
import { PublicResumeSection } from "./public-resume-section";

vi.mock("./public-resume-actions", () => ({
  savePublicResume: vi.fn(async (change: { on?: boolean; budgetUsd?: number }) => ({
    ok: true,
    data: {
      on: change.on ?? true,
      budgetUsd: change.budgetUsd === undefined ? 5 : Math.round(change.budgetUsd * 100) / 100,
      renderedAt: "2026-12-21T10:00:00.000Z",
      spend: { spentUsd: 1.25, resetsAt: "2027-01-01T00:00:00.000Z" },
    },
  })),
  renderLatestResumeNow: vi.fn(async () => ({
    ok: true,
    data: { on: true, budgetUsd: 5, renderedAt: "2026-12-21T12:30:00.000Z", spend: { spentUsd: 1.25, resetsAt: "2027-01-01T00:00:00.000Z" } },
    toast: "The Latest resume is rendered again.",
  })),
  addPublicOrigin: vi.fn(async ({ origin }: { origin: string }) => ({ ok: true, data: { origins: [origin] } })),
  removePublicOrigin: vi.fn(async () => ({ ok: true, data: { origins: [] } })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));
vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn(async () => true) }));

const ADDRESS = "https://dossier.example/api/public/resume";
const EMBED_SNIPPET = '<script src="https://dossier.example/api/public/embed.js" async></script>';
const initial = {
  on: false,
  profileId: "first",
  profileMissing: false,
  profiles: [
    { id: "first", name: "Backend" },
    { id: "second", name: "Design" },
  ],
  fields: { email: true, phone: false, address: false, location: true, links: true },
  themeId: "editorial",
  themes: [
    { id: "editorial", name: "Editorial" },
    { id: "classic", name: "Classic" },
  ],
  origins: [] as string[],
  budgetUsd: 5,
  spend: { spentUsd: 1.25, resetsAt: "2027-01-01T00:00:00.000Z" },
  renderedAt: null as string | null,
};
const show = (changes: Partial<typeof initial> = {}) =>
  render(<PublicResumeSection initial={{ ...initial, ...changes }} address={ADDRESS} embedSnippet={EMBED_SNIPPET} />);

beforeEach(() => vi.clearAllMocks());

describe("Settings → Public resume (#15)", () => {
  it("is off until it's turned on, and shows no other option while it's off", async () => {
    const user = userEvent.setup();
    show();
    expect(screen.getByRole("heading", { name: "Public resume" })).toBeInTheDocument();
    const toggle = screen.getByRole("switch", { name: "Let Visitors get your resume" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByRole("combobox", { name: "Public profile" })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(savePublicResume).toHaveBeenCalledWith({ on: true });
    expect(screen.getByRole("combobox", { name: "Public profile" })).toBeInTheDocument();
    expect(screen.getByText(ADDRESS)).toBeInTheDocument();
  });

  it("puts the switch back when it can't be turned on", async () => {
    const user = userEvent.setup();
    show();
    vi.mocked(savePublicResume).mockResolvedValueOnce({ ok: false, error: "Saved, but the Latest resume couldn't render." });
    await user.click(screen.getByRole("switch", { name: "Let Visitors get your resume" }));
    expect(screen.getByRole("switch", { name: "Let Visitors get your resume" })).toHaveAttribute("aria-checked", "false");
  });

  it("chooses the Public profile and the Visitor theme", async () => {
    const user = userEvent.setup();
    show({ on: true });
    await user.selectOptions(screen.getByRole("combobox", { name: "Public profile" }), "second");
    expect(savePublicResume).toHaveBeenLastCalledWith({ profileId: "second" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Visitor theme" }), "classic");
    expect(savePublicResume).toHaveBeenLastCalledWith({ themeId: "classic" });
  });

  it("starts with the phone number and street address hidden, and shows them when they're ticked", async () => {
    const user = userEvent.setup();
    show({ on: true });
    const fields = within(screen.getByRole("group", { name: "Public fields" }));
    expect(fields.getByRole("checkbox", { name: "Phone number" })).not.toBeChecked();
    expect(fields.getByRole("checkbox", { name: "Street address" })).not.toBeChecked();
    expect(fields.getByRole("checkbox", { name: "Email address" })).toBeChecked();

    await user.click(fields.getByRole("checkbox", { name: "Phone number" }));
    expect(savePublicResume).toHaveBeenLastCalledWith({ fields: { email: true, phone: true, address: false, location: true, links: true } });
    expect(fields.getByRole("checkbox", { name: "Phone number" })).toBeChecked();
  });

  it("adds and removes the sites allowed to call it from a browser", async () => {
    const user = userEvent.setup();
    show({ on: true, origins: ["https://old.example"] });
    expect(screen.getByRole("list", { name: "Allowed sites" })).toHaveTextContent("https://old.example");

    await user.type(screen.getByLabelText("Site address"), "https://me.example");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(addPublicOrigin).toHaveBeenCalledWith({ origin: "https://me.example" });
    expect(screen.getByRole("list", { name: "Allowed sites" })).toHaveTextContent("https://me.example");
    expect(screen.queryByText("https://old.example")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Remove/ }));
    expect(removePublicOrigin).toHaveBeenCalledWith({ origin: "https://me.example" });
    expect(screen.queryByRole("list", { name: "Allowed sites" })).not.toBeInTheDocument();
  });

  it("saves the monthly Visitor budget when the Owner leaves the field", async () => {
    const user = userEvent.setup();
    show({ on: true });
    const budget = screen.getByLabelText("Monthly Visitor budget (US dollars)");
    expect(budget).toHaveValue(5);
    await user.clear(budget);
    await user.type(budget, "12.5");
    await user.tab();
    expect(savePublicResume).toHaveBeenLastCalledWith({ budgetUsd: 12.5 });
  });

  it("syncs rounded budgetUsd returned by the server so the paused state matches immediately", async () => {
    const user = userEvent.setup();
    vi.mocked(savePublicResume).mockResolvedValueOnce({
      ok: true,
      data: {
        on: true,
        budgetUsd: 4.99,
        renderedAt: "2026-12-21T10:00:00.000Z",
        spend: { spentUsd: 4.99, resetsAt: "2027-01-01T00:00:00.000Z" },
      },
    });
    show({ on: true, budgetUsd: 5, spend: { spentUsd: 4.99, resetsAt: "2027-01-01T00:00:00.000Z" } });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    const budget = screen.getByLabelText("Monthly Visitor budget (US dollars)");
    await user.clear(budget);
    await user.type(budget, "4.994");
    await user.tab();
    expect(savePublicResume).toHaveBeenLastCalledWith({ budgetUsd: 4.994 });
    expect(budget).toHaveValue(4.99);
    expect(screen.getByText(/\$4\.99 of \$4\.99 spent this month · resets 1 Jan/)).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(/Paused until 1 Jan/);
  });

  it("shows this month's Visitor spend, progress bar, and reset date", () => {
    show({ on: true, budgetUsd: 5, spend: { spentUsd: 1.25, resetsAt: "2027-01-01T00:00:00.000Z" } });
    expect(screen.getByText(/\$1\.25 of \$5\.00 spent this month · resets 1 Jan/)).toBeInTheDocument();
    const bar = screen.getByRole("progressbar", { name: "Monthly Visitor budget used" });
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar).toHaveAttribute("aria-valuenow", "25");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("shows a paused indicator when spend reaches the budget or when the budget is $0", () => {
    const { rerender } = show({ on: true, budgetUsd: 5, spend: { spentUsd: 5.2, resetsAt: "2027-01-01T00:00:00.000Z" } });
    expect(screen.getByRole("progressbar", { name: "Monthly Visitor budget used" })).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByRole("note")).toHaveTextContent(/Paused until 1 Jan/);

    rerender(
      <PublicResumeSection
        initial={{ ...initial, on: true, budgetUsd: 0, spend: { spentUsd: 0, resetsAt: "2027-01-01T00:00:00.000Z" } }}
        address={ADDRESS}
      />,
    );
    expect(screen.getByRole("progressbar", { name: "Monthly Visitor budget used" })).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByRole("note")).toHaveTextContent(/Paused until 1 Jan/);
  });

  it("copies the Latest resume's address, and renders it again on request", async () => {
    const user = userEvent.setup();
    show({ on: true, renderedAt: "2026-12-21T10:00:00.000Z" });
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(copyText).toHaveBeenCalledWith(ADDRESS);
    expect(toast).toHaveBeenCalledWith("Address copied.");

    await user.click(screen.getByRole("button", { name: "Render again" }));
    expect(renderLatestResumeNow).toHaveBeenCalledWith({});
  });

  it("warns, and asks for another profile, when the Public profile was deleted", async () => {
    const user = userEvent.setup();
    show({ on: true, profileId: "", profileMissing: true });
    expect(screen.getByRole("note")).toHaveTextContent("The profile you chose was deleted. Visitors get nothing until you choose another.");
    expect(screen.getByRole("combobox", { name: "Public profile" })).toHaveValue("");
    await user.selectOptions(screen.getByRole("combobox", { name: "Public profile" }), "second");
    expect(savePublicResume).toHaveBeenLastCalledWith({ profileId: "second" });
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
  });

  it("says edits to the profile are picked up by themselves", () => {
    show({ on: true });
    expect(screen.getByText(/a few seconds after you edit the profile/)).toBeInTheDocument();
    expect(screen.queryByText(/press Render again/)).not.toBeInTheDocument();
  });

  it("says when the Latest resume was rendered, or that it isn't yet", () => {
    show({ on: true });
    expect(screen.getByText("Not rendered yet.")).toBeInTheDocument();
  });

  it("shows the copyable embed snippet and reminds the Owner to add their site to Allowed sites", async () => {
    const user = userEvent.setup();
    show({ on: true });
    expect(screen.getByRole("heading", { name: "Embed on your site" })).toBeInTheDocument();
    expect(screen.getByText(EMBED_SNIPPET)).toBeInTheDocument();
    expect(screen.getByText(/Remember to add your site to/)).toHaveTextContent("Allowed sites");

    await user.click(screen.getByRole("button", { name: "Copy snippet" }));
    expect(copyText).toHaveBeenCalledWith(EMBED_SNIPPET);
    expect(toast).toHaveBeenCalledWith("Snippet copied.");
  });
});
