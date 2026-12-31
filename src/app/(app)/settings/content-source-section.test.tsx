import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { saveContentSource, syncPortfolioNow } from "./content-source-actions";
import { ContentSourceSection } from "./content-source-section";

vi.mock("./content-source-actions", () => ({
  saveContentSource: vi.fn(async (input: { source: "dossier" | "git"; repo: string; branch: string; contentPath: string }) => ({
    ok: true,
    data: {
      source: input.source,
      repo: input.repo,
      branch: input.branch,
      contentPath: input.contentPath,
      tokenState: "set" as const,
      lastSyncedAt: null,
    },
    toast: "Content source saved.",
  })),
  syncPortfolioNow: vi.fn(async () => ({
    ok: true,
    data: {
      syncedAt: "2026-12-21T13:00:00.000Z",
      counts: { experience: 2, projects: 1, education: 1, achievements: 1, technologies: 4 },
      added: 9,
      updated: 0,
      removed: 0,
      warnings: [],
    },
    toast: "Synced from portfolio.",
  })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));

const initial = {
  source: "dossier" as const,
  repo: "",
  branch: "main",
  contentPath: "content",
  tokenState: "none" as const,
  lastSyncedAt: null as string | null,
};

beforeEach(() => vi.clearAllMocks());

describe("Settings → Content source (#22)", () => {
  it("defaults to Dossier Air and hides Git repository inputs until selected", async () => {
    const user = userEvent.setup();
    render(<ContentSourceSection initial={initial} />);

    expect(screen.getByRole("heading", { name: "Content source" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Dossier Air/i })).toBeChecked();
    expect(screen.queryByLabelText("Repository")).not.toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: /Git repository/i }));
    expect(screen.getByLabelText("Repository")).toBeInTheDocument();
    expect(screen.getByLabelText("Branch")).toHaveValue("main");
    expect(screen.getByLabelText("Content path")).toHaveValue("content");
    expect(screen.getByLabelText("Repository token")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sync from portfolio" })).toBeInTheDocument();
  });

  it("shows token saved state without exposing plaintext, and lets the Owner save settings and sync", async () => {
    const user = userEvent.setup();
    render(
      <ContentSourceSection
        initial={{
          source: "git",
          repo: "octocat/portfolio",
          branch: "main",
          contentPath: "content",
          tokenState: "set",
          lastSyncedAt: null,
        }}
      />,
    );

    expect(screen.getByText(/Token saved/i)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save content source" }));
    expect(saveContentSource).toHaveBeenCalledWith({
      source: "git",
      repo: "octocat/portfolio",
      branch: "main",
      contentPath: "content",
      token: { action: "keep" },
    });

    await user.click(screen.getByRole("button", { name: "Sync from portfolio" }));
    expect(syncPortfolioNow).toHaveBeenCalledWith({});
    expect(await screen.findByText(/2 experience, 1 project, 1 education, 1 achievement, 4 technologies/i)).toBeInTheDocument();
  });

  it("names each file the sync skipped and why, until the next sync (#93)", async () => {
    const user = userEvent.setup();
    const synced = await syncPortfolioNow({});
    if (!synced.ok) throw new Error("The mock should have synced.");
    const warnings = [
      "Skipped content/experience/acme.md: missing required role or company.",
      "Skipped content/technologies/go.json: invalid JSON.",
    ];
    vi.mocked(syncPortfolioNow).mockResolvedValueOnce({ ...synced, data: { ...synced.data, warnings } });
    render(<ContentSourceSection initial={{ ...initial, source: "git", repo: "octocat/portfolio", tokenState: "set" }} />);

    await user.click(screen.getByRole("button", { name: "Sync from portfolio" }));
    const list = await screen.findByRole("list", { name: "Sync warnings" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(warnings);

    // Fixed in the repository: the next sync is clean.
    await user.click(screen.getByRole("button", { name: "Sync from portfolio" }));
    expect(await screen.findByText(/2 experience/)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Sync warnings" })).not.toBeInTheDocument();
  });
});
