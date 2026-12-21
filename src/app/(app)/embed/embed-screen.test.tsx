import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import { copyText } from "@/lib/copy-text";
import { DEFAULT_EMBED_APPEARANCE } from "@/lib/public-resume/embed-appearance";

import { saveEmbedAppearance } from "./embed-actions";
import { EmbedScreen } from "./embed-screen";

vi.mock("./embed-actions", () => ({
  saveEmbedAppearance: vi.fn(async (appearance: unknown) => ({ ok: true, data: appearance, toast: "Appearance saved." })),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));
vi.mock("@/lib/copy-text", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("next/link", () => ({ default: ({ href, ...props }: ComponentProps<"a">) => <a href={href} {...props} /> }));
// The preview has its own tests; here it shows what it was given.
vi.mock("./embed-preview", () => ({
  EmbedPreview: ({ appearance, sample }: { appearance: unknown; sample: string }) => (
    <div role="region" aria-label="Preview of the widget" data-sample={sample} data-appearance={JSON.stringify(appearance)} />
  ),
}));

const SNIPPET = '<script src="https://dossier.example/api/public/embed.js" async></script>';
const SETTINGS_PUBLIC = "/settings?section=public";
const custom = { mode: "custom", accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "serif", radius: 16 } as const;

const show = (props: Partial<ComponentProps<typeof EmbedScreen>> = {}) =>
  render(<EmbedScreen on snippet={SNIPPET} origins={[]} initial={DEFAULT_EMBED_APPEARANCE} {...props} />);
const previewed = () => JSON.parse(screen.getByRole("region", { name: "Preview of the widget" }).getAttribute("data-appearance")!);

beforeEach(() => vi.clearAllMocks());

describe("Embed → the snippet (#21 review)", () => {
  it("shows the snippet, and copies it", async () => {
    show();
    expect(screen.getByText(SNIPPET)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Copy snippet" }));
    expect(copyText).toHaveBeenCalledWith(SNIPPET);
    expect(toast).toHaveBeenCalledWith("Snippet copied.");
  });

  it("says when it couldn't copy", async () => {
    vi.mocked(copyText).mockResolvedValueOnce(false);
    show();
    await userEvent.click(screen.getByRole("button", { name: "Copy snippet" }));
    expect(toast).toHaveBeenCalledWith("Couldn't copy it. Select the snippet and copy it instead.");
  });

  it("reminds the Owner to add their site to Allowed sites, with a link there, and says which are allowed", () => {
    show({ origins: ["https://me.example", "http://localhost:4321"] });
    expect(screen.getByRole("link", { name: "Allowed sites" })).toHaveAttribute("href", SETTINGS_PUBLIC);
    const list = screen.getByRole("list", { name: "Allowed sites" });
    expect(within(list).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["https://me.example", "http://localhost:4321"]);
  });

  it("says no site is allowed yet, so the Owner knows the embed will be refused", () => {
    show({ origins: [] });
    expect(screen.getByText(/No sites are allowed yet/)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Allowed sites" })).not.toBeInTheDocument();
  });

  it("explains that the Public resume is off, with a link to turn it on in Settings", () => {
    show({ on: false });
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent(/Public resume is off/);
    expect(within(notice).getByRole("link", { name: /Turn it on in Settings/ })).toHaveAttribute("href", SETTINGS_PUBLIC);
  });

  it("doesn't say so while it's on", () => {
    show({ on: true });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByText(/Public resume is off/)).not.toBeInTheDocument();
  });
});

describe("Embed → Appearance (#21 review)", () => {
  it("starts on Match my site, with no colour controls, and says what it reads", () => {
    show();
    expect(screen.getByRole("radio", { name: "Match my site" })).toBeChecked();
    expect(screen.queryByLabelText("Accent colour")).not.toBeInTheDocument();
    expect(screen.getByText(/reads your page's font, text colour, background and accent/i)).toBeInTheDocument();
    expect(previewed()).toMatchObject({ mode: "match" });
  });

  it("shows the Custom controls when Custom is chosen: accent, background, text, font and corner radius", async () => {
    show();
    await userEvent.click(screen.getByRole("radio", { name: "Custom" }));
    for (const label of ["Accent colour", "Background colour", "Text colour", "Accent hex", "Background hex", "Text hex"]) expect(screen.getByLabelText(label)).toBeInTheDocument();
    const font = screen.getByRole("combobox", { name: "Font" });
    expect(within(font).getAllByRole("option").map((option) => option.textContent)).toEqual(["Inherit from my site", "System sans-serif", "Serif", "Monospace"]);
    expect(screen.getByRole("slider", { name: "Corner radius" })).toHaveValue("10");
    expect(previewed()).toMatchObject({ mode: "custom" });
  });

  it("shows the Owner's saved Custom look", () => {
    show({ initial: custom });
    expect(screen.getByRole("radio", { name: "Custom" })).toBeChecked();
    expect(screen.getByLabelText("Accent colour")).toHaveValue("#38bdf8");
    expect(screen.getByLabelText("Background hex")).toHaveValue("#111318");
    expect(screen.getByRole("combobox", { name: "Font" })).toHaveValue("serif");
    expect(screen.getByRole("slider", { name: "Corner radius" })).toHaveValue("16");
  });

  it("shows unsaved changes in the preview as they're made, and saves nothing yet", async () => {
    show({ initial: custom });
    fireEvent.change(screen.getByLabelText("Accent colour"), { target: { value: "#c2410c" } });
    expect(previewed()).toMatchObject({ accent: "#c2410c" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Font" }), "mono");
    expect(previewed()).toMatchObject({ font: "mono" });
    fireEvent.change(screen.getByRole("slider", { name: "Corner radius" }), { target: { value: "4" } });
    expect(previewed()).toMatchObject({ radius: 4 });
    expect(screen.getByText("4 px")).toBeInTheDocument();
    expect(saveEmbedAppearance).not.toHaveBeenCalled();
    expect(screen.getByText(/shows what you've changed, before you save/i)).toBeInTheDocument();
  });

  it("takes a colour typed as hex once it's complete, and puts the last good one back if it isn't", async () => {
    show({ initial: custom });
    const hex = screen.getByLabelText("Accent hex");
    await userEvent.clear(hex);
    await userEvent.type(hex, "#c2410");
    expect(previewed().accent).toBe("#38bdf8");
    expect(hex).toHaveAttribute("aria-invalid", "true");
    await userEvent.type(hex, "c");
    expect(previewed().accent).toBe("#c2410c");
    expect(screen.getByLabelText("Accent colour")).toHaveValue("#c2410c");
    expect(hex).not.toHaveAttribute("aria-invalid");
    await userEvent.type(hex, "{backspace}{backspace}");
    await userEvent.tab();
    expect(hex).toHaveValue("#c2410c");
  });

  it("takes a three-digit shorthand when the field is left", async () => {
    show({ initial: custom });
    const hex = screen.getByLabelText("Background hex");
    await userEvent.clear(hex);
    await userEvent.type(hex, "#abc");
    expect(previewed().background).toBe("#111318");
    await userEvent.tab();
    expect(previewed().background).toBe("#aabbcc");
    expect(hex).toHaveValue("#aabbcc");
  });

  it("starts the colours from Light or Dark, leaving the font and corner radius as chosen", async () => {
    show({ initial: { ...custom, background: "#ffffff", text: "#1a1a18", font: "mono", radius: 3 } });
    await userEvent.click(screen.getByRole("button", { name: "Start from Dark" }));
    expect(previewed()).toMatchObject({ accent: "#38bdf8", background: "#111318", text: "#f3f4f6", font: "mono", radius: 3 });
    await userEvent.click(screen.getByRole("button", { name: "Start from Light" }));
    expect(previewed()).toMatchObject({ accent: "#1f4e5f", background: "#ffffff", text: "#1a1a18", font: "mono", radius: 3 });
  });

  it("previews on a light or a dark sample site", async () => {
    show();
    expect(screen.getByRole("region", { name: "Preview of the widget" })).toHaveAttribute("data-sample", "light");
    await userEvent.click(screen.getByRole("radio", { name: "Dark site" }));
    expect(screen.getByRole("region", { name: "Preview of the widget" })).toHaveAttribute("data-sample", "dark");
    await userEvent.click(screen.getByRole("radio", { name: "Light site" }));
    expect(screen.getByRole("region", { name: "Preview of the widget" })).toHaveAttribute("data-sample", "light");
  });

  it("saves the appearance, normalised, and then has nothing left to save", async () => {
    show({ initial: custom });
    const save = screen.getByRole("button", { name: "Save appearance" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Accent colour"), { target: { value: "#c2410c" } });
    expect(save).toBeEnabled();
    await userEvent.click(save);
    expect(saveEmbedAppearance).toHaveBeenCalledWith({ ...custom, accent: "#c2410c" });
    expect(await screen.findByRole("button", { name: "Save appearance" })).toBeDisabled();
  });

  it("saves Match my site too", async () => {
    show({ initial: custom });
    await userEvent.click(screen.getByRole("radio", { name: "Match my site" }));
    await userEvent.click(screen.getByRole("button", { name: "Save appearance" }));
    expect(saveEmbedAppearance).toHaveBeenCalledWith({ ...custom, mode: "match" });
  });

  it("keeps the changes, and the Save button, when saving fails", async () => {
    vi.mocked(saveEmbedAppearance).mockResolvedValueOnce({ ok: false, error: "Nope." });
    show({ initial: custom });
    fireEvent.change(screen.getByLabelText("Accent colour"), { target: { value: "#c2410c" } });
    await userEvent.click(screen.getByRole("button", { name: "Save appearance" }));
    expect(previewed().accent).toBe("#c2410c");
    expect(screen.getByRole("button", { name: "Save appearance" })).toBeEnabled();
  });

  it("goes back to what was saved on Discard changes", async () => {
    show({ initial: custom });
    expect(screen.getByRole("button", { name: "Discard changes" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Accent colour"), { target: { value: "#c2410c" } });
    await userEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(previewed()).toEqual(custom);
    expect(screen.getByLabelText("Accent colour")).toHaveValue("#38bdf8");
    expect(screen.getByRole("button", { name: "Save appearance" })).toBeDisabled();
  });
});
