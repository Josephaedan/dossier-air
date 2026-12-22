import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import type { ProposalView } from "@/lib/content-source/proposals";

import { sendProposedChanges } from "../settings/content-source-actions";

import { EntryCard } from "./entry-card";
import { ProposedChangesBanner, ProposedChangesProvider } from "./proposed-changes";

vi.mock("../settings/content-source-actions", () => ({ sendProposedChanges: vi.fn(async () => ({ ok: true, data: { status: "pushed", pullRequest: null } })) }));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: <T,>(result: T) => result }));

const view = (change: Partial<ProposalView> = {}): ProposalView => ({
  marks: { e1: "EDITED" },
  counts: { added: 0, edited: 1, deleted: 0 },
  pullRequest: { number: 7, url: "https://github.com/octocat/portfolio/pull/7" },
  error: null,
  ...change,
});

describe("ProposedChangesBanner (#24)", () => {
  it("counts the Proposed changes and links to the pull request", () => {
    render(<ProposedChangesBanner proposals={view({ counts: { added: 1, edited: 2, deleted: 1 } })} />);
    expect(screen.getByRole("region", { name: "Proposed changes" })).toHaveTextContent("4 Proposed changes");
    expect(screen.getByText("2 edited · 1 added · 1 removed")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /Pull request #7/ });
    expect(link).toHaveAttribute("href", "https://github.com/octocat/portfolio/pull/7");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("says it's sending while there's no pull request yet", () => {
    render(<ProposedChangesBanner proposals={view({ pullRequest: null })} />);
    expect(screen.getByText(/Sending to GitHub/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("shows why GitHub couldn't be reached, and sends again on request", async () => {
    const user = userEvent.setup();
    render(<ProposedChangesBanner proposals={view({ pullRequest: null, error: "GitHub rejected the token. Check that it's valid and not expired." })} />);
    expect(screen.getByRole("alert")).toHaveTextContent("GitHub rejected the token");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(sendProposedChanges).toHaveBeenCalledWith({}));
    expect(toast).not.toHaveBeenCalled();
  });

  it("shows nothing when there's nothing proposed", () => {
    const { container } = render(<ProposedChangesBanner proposals={view({ marks: {}, counts: { added: 0, edited: 0, deleted: 0 }, pullRequest: null })} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("marks on entries (#24)", () => {
  it("marks an entry that is a Proposed change", () => {
    render(
      <ProposedChangesProvider value={{ e1: "EDITED", e2: "ADDED" }}>
        <EntryCard title="Senior Engineer" subtitle="Acme" proposed="EDITED" open={false} onToggle={() => {}} onRemove={() => {}}>
          form
        </EntryCard>
        <EntryCard title="Fresh" subtitle="Newco" open={false} onToggle={() => {}} onRemove={() => {}}>
          form
        </EntryCard>
      </ProposedChangesProvider>,
    );
    expect(screen.getAllByText("Proposed change")).toHaveLength(1);
  });
});
