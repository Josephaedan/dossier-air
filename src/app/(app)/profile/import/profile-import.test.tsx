import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import { messages } from "@/lib/messages";
import type { ActionResult } from "@/lib/action";
import { LanguageLevel } from "@/generated/prisma/enums";
import { useJob } from "@/hooks/use-job";
import type { ImportedProfile } from "@/lib/profile-import";

import { buttonClassName } from "@/components/ui/button";
import type { ImportChanges } from "@/lib/profile-import-changes";

import { applyProfileImport, discardProfileImport, profileImportChanges } from "../actions";

import { ProfileImport } from "./profile-import";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => null }));
vi.mock("@/hooks/use-job", () => ({ useJob: vi.fn(() => null) }));
vi.mock("@/lib/jobs/actions", () => ({ retry: vi.fn() }));
vi.mock("../actions", () => ({
  applyProfileImport: vi.fn(async () => ({ ok: true, data: null })),
  discardProfileImport: vi.fn(async () => ({ ok: true, data: null })),
  profileImportChanges: vi.fn(async () => ({ ok: true, data: null })),
}));
vi.mock("@/components/toast", () => {
  const toast = vi.fn();
  return {
    toast,
    toastResult: <T,>(result: ActionResult<T>) => {
      if (!result.ok) toast(result.error);
      return result;
    },
  };
});

const profile: ImportedProfile = {
  leftOut: [],
  levels: null,
  basics: { name: "John Doe", city: "Utrecht" },
  links: [],
  skills: [
    { name: "Figma", found: true },
    { name: "Service design", found: false },
  ],
  languages: [{ name: "German", level: LanguageLevel.B2, levelGiven: false }],
  experience: [
    {
      role: "Design Lead",
      company: "Acme Payments",
      location: "Utrecht",
      descriptor: "Payouts for online marketplaces",
      volunteering: false,
      bullets: "Led the redesign\nSet up the design system",
      skills: ["Figma"],
      startYear: 2021,
      startMonth: 3,
      endYear: null,
      endMonth: null,
      current: true,
      unverified: ["Acme Payments"],
    },
  ],
  projects: [],
  education: [],
  certifications: [],
  publications: [],
  references: [],
};
const done = { id: "job-1", type: "import-profile", status: "DONE", step: null, error: null, result: { profile, readWith: "extract-profile@1" } } as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(useJob).mockReturnValue(null);
});

const none = { added: [], changed: [], missing: [], cleared: [], related: [] };
const nothingElse = { headline: "", summary: "", skills: [], order: [] };

describe("ProfileImport (E4-10)", () => {
  it("says where a hosted provider sends the resume, and needs a provider at all", () => {
    const { unmount } = render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="ANTHROPIC" initialJobId={null} />);
    expect(screen.getByRole("note")).toHaveTextContent("contact details included, is sent to Anthropic");
    expect(screen.getByText(/The file's text is deleted once you've chosen, or after 24 hours if you don't\./)).toBeInTheDocument();
    unmount();
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady={false} provider="AI_GATEWAY" initialJobId={null} />);
    expect(screen.getByRole("note")).toHaveTextContent("No AI provider is set up yet");
    expect(screen.getByRole("button", { name: "Read my resume →" })).toHaveAttribute("aria-disabled", "true");
  });

  it("sends the chosen file and follows the reading in the address", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ jobId: "job-1" }));
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId={null} />);
    const file = new File(["%PDF-"], "resume.pdf", { type: "application/pdf" });
    await user.upload(screen.getByLabelText("Your resume, as PDF, Word (.docx) or Markdown (.md)"), file);
    await user.click(screen.getByRole("button", { name: "Read my resume →" }));
    expect(fetch).toHaveBeenCalledWith("/api/profile/import", expect.objectContaining({ method: "POST", body: file }));
    expect(router.replace).toHaveBeenCalledWith("/profile/import?profile=p1&job=job-1");
    expect(screen.getByRole("heading", { name: "Reading your resume…" })).toBeInTheDocument();
  });

  it("reads a Google Doc from its link, through the same import as a file (D1)", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ jobId: "job-2" }));
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady googleConnected provider="AI_GATEWAY" initialJobId={null} />);
    await user.type(screen.getByLabelText("Or a Google Docs link"), "https://docs.google.com/document/d/1AbC_def-GHI2345jklMNOP6789qrstUVWX/edit");
    await user.click(screen.getByRole("button", { name: "Read my resume →" }));
    expect(fetch).toHaveBeenCalledWith(
      "/api/profile/import/google-doc",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ link: "https://docs.google.com/document/d/1AbC_def-GHI2345jklMNOP6789qrstUVWX/edit" }) }),
    );
    expect(router.replace).toHaveBeenCalledWith("/profile/import?profile=p1&job=job-2");
  });

  it("suggests the PDF download when Google isn't connected (D1)", () => {
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady googleConnected={false} provider="AI_GATEWAY" initialJobId={null} />);
    expect(screen.getByLabelText("Or a Google Docs link")).toHaveAccessibleDescription(/File → Download → PDF/);
  });

  it("links to allowing Google Docs when the server asks for that permission (D1)", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      Response.json({ error: "Dossier Air needs permission to read Google Docs. Allow it, then paste the link again.", allow: "docs" }, { status: 409 }),
    );
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady googleConnected provider="AI_GATEWAY" initialJobId={null} />);
    await user.type(screen.getByLabelText("Or a Google Docs link"), "https://docs.google.com/document/d/1AbC_def-GHI2345jklMNOP6789qrstUVWX/edit");
    await user.click(screen.getByRole("button", { name: "Read my resume →" }));
    expect(screen.getByRole("link", { name: "Allow reading Google Docs" })).toHaveAttribute(
      "href",
      "/api/google/connect?scopes=docs&return=%2Fprofile%2Fimport%3Fprofile%3Dp1",
    );
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("brings the Owner back to the setup guide when the import runs there (D1)", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: "Allow it.", allow: "docs" }, { status: 409 }));
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady googleConnected inGuide provider="AI_GATEWAY" initialJobId={null} />);
    await user.type(screen.getByLabelText("Or a Google Docs link"), "https://docs.google.com/document/d/1AbC_def-GHI2345jklMNOP6789qrstUVWX/edit");
    await user.click(screen.getByRole("button", { name: "Read my resume →" }));
    expect(screen.getByRole("link", { name: "Allow reading Google Docs" })).toHaveAttribute("href", "/api/google/connect?scopes=docs&return=%2Fwelcome%3Fstep%3Dprofile");
  });

  it("refuses a file and a link given together, and reads neither (D1)", async () => {
    const user = userEvent.setup();
    const fetch = vi.spyOn(globalThis, "fetch");
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady googleConnected provider="AI_GATEWAY" initialJobId={null} />);
    await user.upload(screen.getByLabelText("Your resume, as PDF, Word (.docx) or Markdown (.md)"), new File(["%PDF-"], "resume.pdf", { type: "application/pdf" }));
    await user.type(screen.getByLabelText("Or a Google Docs link"), "https://docs.google.com/document/d/1AbC_def-GHI2345jklMNOP6789qrstUVWX/edit");
    await user.click(screen.getByRole("button", { name: "Read my resume →" }));
    expect(toast).toHaveBeenCalledWith("Choose either your resume file or a Google Docs link, not both.");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows why a file can't be read", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: "Choose a PDF, a Word (.docx) or a Markdown (.md) file." }, { status: 400 }));
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId={null} />);
    await user.upload(screen.getByLabelText("Your resume, as PDF, Word (.docx) or Markdown (.md)"), new File(["x"], "resume.pdf"));
    await user.click(screen.getByRole("button", { name: "Read my resume →" }));
    expect(toast).toHaveBeenCalledWith("Choose a PDF, a Word (.docx) or a Markdown (.md) file.");
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("previews what was found, marking what isn't in the file, and merges", async () => {
    const user = userEvent.setup();
    vi.mocked(useJob).mockReturnValue(done as never);
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);
    expect(screen.getByRole("heading", { name: "Here's what your resume says" })).toBeInTheDocument();
    expect(screen.getByText(/^1 role, 0 projects, 0 degrees, 2 skills, 1 language, 0 references\./)).toBeInTheDocument();
    expect(screen.getByText("John Doe")).toBeInTheDocument();
    expect(screen.getByText("Service design")).toHaveTextContent("Service design check: not in the file");
    expect(screen.getByText("Design Lead · Acme Payments")).toHaveTextContent("check: “Acme Payments” not in the file");
    expect(screen.getByText("Payouts for online marketplaces")).toBeInTheDocument();
    expect(screen.getByText(/^German/)).toHaveTextContent("(no level given; change it any time)");

    await user.click(screen.getByRole("button", { name: "Merge into my profile" }));
    expect(applyProfileImport).toHaveBeenCalledWith({ profileId: "p1", jobId: "job-1", mode: "merge" });
    expect(router.push).toHaveBeenCalledWith("/profile?profile=p1");
  });

  it.each([
    { mode: "merge", start: "Merge into my profile", busy: "Merging…", other: "Replace my profile…", says: "Adding what was read to your profile" },
    { mode: "replace", start: "Replace my profile…", busy: "Replacing…", other: "Merge into my profile", says: "Clearing your profile and filling it from the resume" },
  ])("shows a $mode is under way, and holds the import's other buttons until it ends (#86)", async ({ mode, start, busy, other, says }) => {
    const user = userEvent.setup();
    vi.mocked(useJob).mockReturnValue(done as never);
    let finish!: (result: ActionResult<null>) => void;
    vi.mocked(applyProfileImport).mockReturnValueOnce(new Promise((resolve) => (finish = resolve)) as never);
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);

    await user.click(screen.getByRole("button", { name: start }));
    if (mode === "replace") await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Replace my profile" }));

    expect(await screen.findByRole("button", { name: busy })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("status")).toHaveTextContent(says);
    await user.click(screen.getByRole("button", { name: busy }));
    await user.click(screen.getByRole("button", { name: other }));
    await user.click(screen.getByRole("button", { name: "Choose another file" }));
    expect(applyProfileImport).toHaveBeenCalledOnce();
    expect(applyProfileImport).toHaveBeenCalledWith(expect.objectContaining({ mode }));
    expect(discardProfileImport).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    // A failure gives the buttons back, to try again.
    await act(async () => finish({ ok: false, error: "That didn't work." }));
    expect(screen.getByRole("button", { name: start })).not.toHaveAttribute("aria-busy");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("stays under way until the profile opens (#86)", async () => {
    vi.mocked(useJob).mockReturnValue(done as never);
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Merge into my profile" }));
    expect(router.push).toHaveBeenCalledWith("/profile?profile=p1");
    expect(screen.getByRole("button", { name: "Merging…" })).toHaveAttribute("aria-busy", "true");
  });

  it("gives the buttons back when the connection drops (#86)", async () => {
    vi.mocked(useJob).mockReturnValue(done as never);
    vi.mocked(applyProfileImport).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Merge into my profile" }));
    expect(toast).toHaveBeenCalledWith(messages.offline);
    expect(screen.getByRole("button", { name: "Merge into my profile" })).not.toHaveAttribute("aria-busy");
  });

  it("shows what the import would change against the profile, entry by entry (D2)", async () => {
    vi.mocked(useJob).mockReturnValue(done as never);
    const changes: ImportChanges = {
      experience: {
        added: ["Design Lead · Acme Payments"],
        changed: [{ title: "Product Designer · Fieldnote", fields: [{ label: "Bullets", before: "My own bullets", after: "Led the redesign" }] }],
        missing: ["Senior Designer · Northwind"],
        cleared: [],
        related: [],
      },
      projects: none,
      education: none,
      certifications: none,
      publications: none,
      references: none,
      replaceAlso: nothingElse,
    };
    vi.mocked(profileImportChanges).mockResolvedValue({ ok: true, data: changes });
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);

    const heading = await screen.findByRole("heading", { name: "What would change in your profile" });
    expect(profileImportChanges).toHaveBeenCalledWith({ profileId: "p1", jobId: "job-1" });
    const card = within(heading.parentElement!.parentElement!);
    // A count per kind, then each entry marked like a diff.
    expect(card.getByText("1 new")).toBeInTheDocument();
    expect(card.getByText("1 changed")).toBeInTheDocument();
    expect(card.getByText("1 kept, not in the resume")).toBeInTheDocument();
    expect(card.getByText("Design Lead · Acme Payments").closest("li")).toHaveTextContent("New:");
    expect(card.getByText("Product Designer · Fieldnote").closest("li")).toHaveTextContent("Changed:");
    // What a merge keeps is folded into one row, so it doesn't crowd out what changes.
    expect(card.getByText("1 not in the resume · stays as it is")).toBeInTheDocument();
    expect(card.getByText("Senior Designer · Northwind").closest("li")).toHaveTextContent("Kept:");
    // The profile's value beside the resume's, the words that differ marked on each side.
    expect(card.getByRole("columnheader", { name: "In your profile" })).toBeInTheDocument();
    expect(card.getByRole("columnheader", { name: "From the resume" })).toBeInTheDocument();
    expect(card.getByText("My own bullets", { selector: "del" })).toBeInTheDocument();
    expect(card.getByText("Led the redesign", { selector: "ins" })).toBeInTheDocument();
  });

  it("previews what a replace would remove", async () => {
    const user = userEvent.setup();
    vi.mocked(useJob).mockReturnValue(done as never);
    const changes: ImportChanges = {
      experience: { ...none, missing: ["Senior Designer · Northwind"] },
      projects: none,
      education: none,
      certifications: none,
      publications: none,
      references: none,
      replaceAlso: nothingElse,
    };
    vi.mocked(profileImportChanges).mockResolvedValue({ ok: true, data: changes });
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="ANTHROPIC" initialJobId="job-1" />);

    const card = within((await screen.findByRole("heading", { name: "What would change in your profile" })).parentElement!.parentElement!);
    await user.click(card.getByRole("button", { name: "Replace", pressed: false }));
    expect(card.getByText("1 removed")).toBeInTheDocument();
    expect(card.getByText("Senior Designer · Northwind").closest("li")).toHaveTextContent("Removed:");
    // The buttons at the end follow the preview: what's previewed is offered first.
    expect(screen.getByRole("button", { name: "Replace my profile…" })).toHaveClass(buttonClassName("primary"));
    await user.click(card.getByRole("button", { name: "Merge", pressed: false }));
    expect(card.getByText("Senior Designer · Northwind").closest("li")).toHaveTextContent("Kept:");
    expect(screen.getByRole("button", { name: "Merge into my profile" })).toHaveClass(buttonClassName("primary"));
  });

  it("previews everything a replace clears: fields the resume leaves blank, and the headline, skills and order it doesn't keep", async () => {
    const user = userEvent.setup();
    vi.mocked(useJob).mockReturnValue(done as never);
    const changes: ImportChanges = {
      experience: { ...none, cleared: [{ title: "Product Designer · Fieldnote", fields: [{ label: "Location", before: "Amsterdam", after: "" }] }] },
      projects: none,
      education: none,
      certifications: none,
      publications: none,
      references: none,
      replaceAlso: { headline: "Senior Product Designer", summary: "", skills: ["Workshops", "Figma"], order: ["Experience"] },
    };
    vi.mocked(profileImportChanges).mockResolvedValue({ ok: true, data: changes });
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="ANTHROPIC" initialJobId="job-1" />);

    const card = within((await screen.findByRole("heading", { name: "What would change in your profile" })).parentElement!.parentElement!);
    // A merge keeps all of it, so there's nothing to show until the switch is on Replace.
    expect(card.queryByText("Product Designer · Fieldnote")).not.toBeInTheDocument();
    expect(card.getByRole("group", { name: "Preview" })).toBeInTheDocument();
    await user.click(card.getByRole("button", { name: "Replace", pressed: false }));
    expect(card.getByText("Product Designer · Fieldnote").closest("li")).toHaveTextContent("Changed:");
    expect(card.getByText("Amsterdam", { selector: "del" })).toBeInTheDocument();
    expect(card.getByText("Also cleared by a replace")).toBeInTheDocument();
    expect(card.getByText("Headline").closest("li")).toHaveTextContent("Removed:Headline");
    expect(card.getByText("Senior Product Designer")).toBeInTheDocument();
    expect(card.getByText("Workshops, Figma")).toBeInTheDocument();
    expect(card.getByText("Experience order")).toBeInTheDocument();
  });

  it("hides the switch when a replace would do just what a merge does", async () => {
    vi.mocked(useJob).mockReturnValue(done as never);
    const changes: ImportChanges = {
      experience: { ...none, added: ["Design Lead · Acme Payments"] },
      projects: none,
      education: none,
      certifications: none,
      publications: none,
      references: none,
      replaceAlso: nothingElse,
    };
    vi.mocked(profileImportChanges).mockResolvedValue({ ok: true, data: changes });
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="ANTHROPIC" initialJobId="job-1" />);

    const card = within((await screen.findByRole("heading", { name: "What would change in your profile" })).parentElement!.parentElement!);
    expect(card.getByText(/Merge and Replace would do the same here\./)).toBeInTheDocument();
    expect(card.queryByRole("group", { name: "Preview" })).not.toBeInTheDocument();
  });

  it("points out a new role at the company of one the resume lacks, which a merge keeps beside it", async () => {
    vi.mocked(useJob).mockReturnValue(done as never);
    const changes: ImportChanges = {
      experience: {
        ...none,
        added: ["Senior Product Designer · Fieldnote"],
        missing: ["Product Designer · Fieldnote"],
        related: [{ added: "Senior Product Designer · Fieldnote", missing: "Product Designer · Fieldnote" }],
      },
      projects: none,
      education: none,
      certifications: none,
      publications: none,
      references: none,
      replaceAlso: nothingElse,
    };
    vi.mocked(profileImportChanges).mockResolvedValue({ ok: true, data: changes });
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="ANTHROPIC" initialJobId="job-1" />);

    const card = within((await screen.findByRole("heading", { name: "What would change in your profile" })).parentElement!.parentElement!);
    expect(card.getByText("Senior Product Designer · Fieldnote").closest("li")).toHaveTextContent(
      "Same company as “Product Designer · Fieldnote”, which isn't in the resume. A merge keeps both",
    );
  });

  it("keeps the plain preview for a profile with no entries yet", async () => {
    vi.mocked(useJob).mockReturnValue(done as never);
    vi.mocked(profileImportChanges).mockResolvedValueOnce({ ok: true, data: null });
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);
    await waitFor(() => expect(profileImportChanges).toHaveBeenCalledWith({ profileId: "p1", jobId: "job-1" }));
    await act(async () => {});
    expect(screen.getByRole("heading", { name: "Here's what your resume says" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "What would change in your profile" })).not.toBeInTheDocument();
  });

  it("deletes the reading when another file is chosen", async () => {
    const user = userEvent.setup();
    vi.mocked(useJob).mockReturnValue(done as never);
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);
    await user.click(screen.getByRole("button", { name: "Choose another file" }));
    expect(discardProfileImport).toHaveBeenCalledWith({ jobId: "job-1" });
    expect(router.replace).toHaveBeenCalledWith("/profile/import?profile=p1");
  });

  it("asks before replacing the profile", async () => {
    const user = userEvent.setup();
    vi.mocked(useJob).mockReturnValue(done as never);
    render(<ProfileImport profileId="p1" keptFor="24 hours" aiReady provider="AI_GATEWAY" initialJobId="job-1" />);
    await user.click(screen.getByRole("button", { name: "Replace my profile…" }));
    expect(applyProfileImport).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Replace my profile" }));
    expect(applyProfileImport).toHaveBeenCalledWith({ profileId: "p1", jobId: "job-1", mode: "replace" });
  });
});
