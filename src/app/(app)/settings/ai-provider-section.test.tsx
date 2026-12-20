import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "@/components/toast";
import type { AiSettingsView } from "@/lib/ai/provider-options";

import { listAiModels, listScoringAiModels, saveAiProvider, saveAiThinking, saveAiTimeout, saveApiKey, saveScoringAiProvider, saveScoringApiKey, testAiConnection, testScoringAiConnection } from "./actions";
import { AiProviderSection, ScoringProviderSwitch } from "./ai-provider-section";

vi.mock("./actions", () => ({
  saveAiProvider: vi.fn(),
  saveApiKey: vi.fn(),
  saveAiTimeout: vi.fn(),
  saveAiThinking: vi.fn(),
  listAiModels: vi.fn(),
  testAiConnection: vi.fn(),
  saveScoringAiProvider: vi.fn(),
  saveScoringApiKey: vi.fn(),
  listScoringAiModels: vi.fn(),
  testScoringAiConnection: vi.fn(),
}));
vi.mock("@/components/toast", () => ({ toast: vi.fn(), toastResult: (result: unknown) => result }));

const gateway: AiSettingsView = { provider: "AI_GATEWAY", baseUrl: "https://ai-gateway.vercel.sh/v1", model: "anthropic/claude-sonnet-5-5", keyState: "none", keyEnding: null, test: null, timeoutSeconds: null, envTimeoutSeconds: null };

beforeEach(() => {
  vi.mocked(saveScoringAiProvider).mockReset().mockResolvedValue({ ok: true, data: { keyState: "none", keyEnding: null } });
  vi.mocked(saveScoringApiKey).mockReset().mockResolvedValue({ ok: true, data: { keyState: "set", keyEnding: "3f9a" } });
  vi.mocked(listScoringAiModels).mockReset().mockResolvedValue({ ok: true, data: { models: ["scorer:7b"], problem: null } });
  vi.mocked(testScoringAiConnection).mockReset().mockResolvedValue({ ok: true, data: { connected: true, model: "scorer:7b", seconds: 0.8, at: "2026-11-17T10:00:00.000Z" } });
  vi.mocked(saveAiProvider).mockReset().mockResolvedValue({ ok: true, data: { keyState: "none", keyEnding: null } });
  vi.mocked(saveApiKey).mockReset().mockResolvedValue({ ok: true, data: { keyState: "set", keyEnding: "3f9a" } });
  vi.mocked(saveAiTimeout).mockReset().mockImplementation(async ({ seconds }) => ({ ok: true, data: { seconds } }));
  vi.mocked(listAiModels).mockReset().mockResolvedValue({ ok: true, data: { models: ["llama3.1:8b", "qwen2.5:3b"], problem: null } });
  vi.mocked(testAiConnection).mockReset().mockResolvedValue({ ok: true, data: { connected: true, model: "qwen2.5:3b", seconds: 1.4, at: "2026-11-17T10:00:00.000Z" } });
});

describe("AiProviderSection", () => {
  it("shows the providers as a radio group with where each runs, and the fields for the chosen one (SET-1, E34-4, ADR-0005)", async () => {
    render(<AiProviderSection initial={gateway} />);
    expect(screen.getByRole("heading", { name: "AI provider" })).toBeInTheDocument();
    expect(screen.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label"))).toEqual([
      "Vercel AI Gateway",
      "OpenAI-compatible",
      "Anthropic",
      "Mistral",
    ]);
    expect(screen.getByRole("radio", { name: "Vercel AI Gateway" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Vercel AI Gateway" })).toHaveAccessibleDescription(/^Hosted\./);
    expect(screen.getByRole("radio", { name: "OpenAI-compatible" })).toHaveAccessibleDescription(/^Hosted or yours, by its address\./);
    expect(screen.getByRole("radio", { name: "Anthropic" })).toHaveAccessibleDescription(/^Hosted\./);
    expect(screen.getByRole("radio", { name: "Mistral" })).toHaveAccessibleDescription(/^Hosted, in the EU\./);
    expect(screen.getByLabelText("Server address")).toHaveValue("https://ai-gateway.vercel.sh/v1");
    expect(await screen.findByRole("option", { name: "llama3.1:8b" })).toBeInTheDocument();
    expect(screen.getByLabelText("Model")).toHaveValue("anthropic/claude-sonnet-5-5");
    expect(screen.getByLabelText("AI Gateway API key")).toBeInTheDocument();
  });

  it("counts an OpenAI-compatible server on the local network as on your hardware (ST3)", () => {
    render(<AiProviderSection initial={{ ...gateway, provider: "OPENAI", baseUrl: "http://192.168.1.20:8080/v1" }} />);
    expect(screen.getByRole("radio", { name: "OpenAI-compatible" })).toHaveAccessibleDescription(/^On your hardware\./);
  });

  it("fills in a hosted provider's defaults and saves at once", async () => {
    render(<AiProviderSection initial={gateway} />);
    await userEvent.click(screen.getByRole("radio", { name: "Anthropic" }));
    expect(screen.getByLabelText("Server address")).toHaveValue("https://api.anthropic.com");
    expect(screen.getByLabelText("API key")).toHaveAttribute("placeholder", "Stored encrypted on your server");
    await waitFor(() =>
      expect(saveAiProvider).toHaveBeenCalledWith({ provider: "ANTHROPIC", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-5" }),
    );
  });

  it("fills in Mistral's address and model (#206)", async () => {
    render(<AiProviderSection initial={gateway} />);
    await userEvent.click(screen.getByRole("radio", { name: "Mistral" }));
    expect(screen.getByLabelText("Server address")).toHaveValue("https://api.mistral.ai/v1");
    expect(screen.getByLabelText("API key")).toBeInTheDocument();
    await waitFor(() =>
      expect(saveAiProvider).toHaveBeenCalledWith({ provider: "MISTRAL", baseUrl: "https://api.mistral.ai/v1", model: "mistral-small-2603" }),
    );
  });

  it("fills in Vercel AI Gateway's address and default model, and saves at once (ADR-0005)", async () => {
    render(<AiProviderSection initial={{ ...gateway, provider: "OPENAI", baseUrl: "https://llm.example/v1", model: "m" }} />);
    await userEvent.click(screen.getByRole("radio", { name: "Vercel AI Gateway" }));
    expect(screen.getByLabelText("Server address")).toHaveValue("https://ai-gateway.vercel.sh/v1");
    await waitFor(() =>
      expect(saveAiProvider).toHaveBeenCalledWith({ provider: "AI_GATEWAY", baseUrl: "https://ai-gateway.vercel.sh/v1", model: "anthropic/claude-sonnet-5-5" }),
    );
  });

  it("saves a key when you leave the field, then shows only its last four characters, with Replace (E6-2, ST4)", async () => {
    const user = userEvent.setup();
    render(<AiProviderSection initial={{ ...gateway, provider: "ANTHROPIC", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-5" }} />);
    await user.type(screen.getByLabelText("API key"), "sk-ant-secret-3f9a");
    await user.tab();
    expect(saveApiKey).toHaveBeenCalledWith({ provider: "ANTHROPIC", change: { action: "set", value: "sk-ant-secret-3f9a" } });
    const saved = await screen.findByRole("group", { name: "API key" });
    expect(saved).toHaveTextContent("••••••••Saved, ending in 3f9a");
    expect(screen.queryByLabelText("API key", { selector: "input" })).not.toBeInTheDocument();

    // Replace opens the field; Keep the saved key closes it again.
    await user.click(screen.getByRole("button", { name: "Replace" }));
    expect(screen.getByLabelText("API key")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Keep the saved key" }));
    expect(screen.getByRole("group", { name: "API key" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove saved key" }));
    expect(saveApiKey).toHaveBeenLastCalledWith({ provider: "ANTHROPIC", change: { action: "clear" } });
  });

  it("shows a key from DOSSIER_AI_KEY as that, with Replace to save one here", async () => {
    render(<AiProviderSection initial={{ ...gateway, provider: "ANTHROPIC", baseUrl: "https://api.anthropic.com", keyState: "env" }} />);
    expect(screen.getByRole("group", { name: "API key" })).toHaveTextContent("From DOSSIER_AI_KEY");
    expect(screen.queryByRole("button", { name: "Remove saved key" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Replace" }));
    expect(screen.getByLabelText("API key")).toHaveAttribute("placeholder", "Type the new key");
  });

  it("says when a saved key can't be read", () => {
    render(<AiProviderSection initial={{ ...gateway, provider: "OPENAI", keyState: "unreadable" }} />);
    expect(screen.getByText("Your saved API key can't be read. Please enter it again.")).toBeInTheDocument();
  });

  it("tests the connection and reports the latency, with Test again (SET-2, E34-4)", async () => {
    render(<AiProviderSection initial={gateway} />);
    expect(screen.getByRole("status")).toHaveTextContent("Not tested since your last change");
    await userEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/^✓Connected\. qwen2\.5:3b answered in 1\.4 s · tested (today at \d\d:\d\d|on 17 Nov)/);
    expect(screen.getByRole("button", { name: "Test again" })).toBeInTheDocument();
  });

  it("starts with the last test's result, kept on the server (E34-1)", () => {
    render(<AiProviderSection initial={{ ...gateway, test: { at: "2026-11-12T09:00:00.000Z", ok: false, seconds: null, error: "Anthropic rejected the key." } }} />);
    expect(screen.getByRole("status")).toHaveTextContent(/^!Anthropic rejected the key\. · tested on 12 Nov/);
    expect(screen.getByRole("button", { name: "Test again" })).toBeInTheDocument();
  });

  it("shows a failure in plain words, and forgets the result after any change", async () => {
    vi.mocked(testAiConnection).mockResolvedValue({ ok: true, data: { connected: false, message: "Couldn't reach the server. Check the address and that it's running.", at: "2026-11-17T10:00:00.000Z" } });
    render(<AiProviderSection initial={gateway} />);
    await userEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(/^Couldn't reach the server/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Server address"), "/");
    expect(screen.getByRole("status")).toHaveTextContent("Not tested since your last change");
  });

  it("says when a new address took the saved key (public PR 107)", async () => {
    vi.mocked(saveAiProvider).mockResolvedValue({ ok: true, data: { keyState: "none", keyEnding: null, keyRemoved: true } });
    render(<AiProviderSection initial={{ ...gateway, provider: "OPENAI", baseUrl: "https://openrouter.ai/api/v1", model: "", keyState: "set" }} />);
    await userEvent.clear(screen.getByLabelText("Server address"));
    await userEvent.type(screen.getByLabelText("Server address"), "https://api.deepseek.com");
    await userEvent.tab();
    await waitFor(() => expect(toast).toHaveBeenCalledWith("The saved key was for another server, so it's removed. Enter the key for this one."));
    expect(screen.getByLabelText("API key")).toHaveAttribute("placeholder", "Stored encrypted on your server");
  });

  it("takes a timeout in seconds, empty for the default, which follows the card (public issue 118)", async () => {
    render(<AiProviderSection initial={gateway} />);
    const field = screen.getByLabelText("Timeout, in seconds");
    expect(field).toHaveAttribute("placeholder", "120");
    expect(screen.getByText(/Empty uses 120, the default for a hosted model\./)).toBeInTheDocument();

    await userEvent.type(field, "900");
    await userEvent.tab();
    await waitFor(() => expect(saveAiTimeout).toHaveBeenCalledWith({ seconds: 900 }));

    await userEvent.clear(field);
    await userEvent.type(field, "2 minutes");
    await userEvent.tab();
    expect(await screen.findByText("A whole number of seconds, from 5 to 3,600, or empty for 120.")).toBeInTheDocument();
    expect(saveAiTimeout).toHaveBeenCalledTimes(1);

    await userEvent.clear(field);
    await userEvent.tab();
    await waitFor(() => expect(saveAiTimeout).toHaveBeenLastCalledWith({ seconds: null }));

    await userEvent.click(screen.getByRole("radio", { name: "Anthropic" }));
    expect(field).toHaveAttribute("placeholder", "120");
  });

  it("says when DOSSIER_AI_TIMEOUT_SECONDS sets the default", () => {
    render(<AiProviderSection initial={{ ...gateway, timeoutSeconds: 600, envTimeoutSeconds: 900 }} />);
    expect(screen.getByLabelText("Timeout, in seconds")).toHaveValue("600");
    expect(screen.getByText(/Empty uses 900, from DOSSIER_AI_TIMEOUT_SECONDS\./)).toBeInTheDocument();
  });

  it("lets you type a model that isn't listed", async () => {
    render(<AiProviderSection initial={gateway} />);
    await screen.findByRole("option", { name: "llama3.1:8b" });
    await userEvent.selectOptions(screen.getByLabelText("Model"), "Other model…");
    await userEvent.clear(screen.getByLabelText("Model name"));
    await userEvent.type(screen.getByLabelText("Model name"), "mistral-nemo:12b");
    await userEvent.tab();
    await waitFor(() => expect(saveAiProvider).toHaveBeenLastCalledWith(expect.objectContaining({ model: "mistral-nemo:12b" })));
  });

  it("explains why the model list is empty", async () => {
    vi.mocked(listAiModels).mockResolvedValue({ ok: true, data: { models: [], problem: "Couldn't reach the server. Check the address and that it's running." } });
    render(<AiProviderSection initial={{ ...gateway, model: "" }} />);
    expect(await screen.findByText(/^Couldn't list the models: Couldn't reach the server/)).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Choose a model" })).toBeInTheDocument();
  });

  it("the scoring one uses the scoring actions, has no intro or timeout, and doesn't move the main one (#170)", async () => {
    const user = userEvent.setup();
    render(<AiProviderSection initial={{ ...gateway, provider: "ANTHROPIC", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-5-5" }} scoring />);
    expect(screen.queryByRole("heading", { name: "AI provider" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Timeout, in seconds")).not.toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Scoring provider" })).toBeInTheDocument();
    expect(await screen.findByRole("option", { name: "scorer:7b" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("API key"), "sk-ant-secret-3f9a");
    await user.tab();
    await waitFor(() => expect(saveScoringApiKey).toHaveBeenCalledWith({ provider: "ANTHROPIC", change: { action: "set", value: "sk-ant-secret-3f9a" } }));
    await user.click(screen.getByRole("radio", { name: "Mistral" }));
    await waitFor(() => expect(saveScoringAiProvider).toHaveBeenCalledWith(expect.objectContaining({ provider: "MISTRAL" })));
    await user.click(screen.getByRole("button", { name: "Test connection" }));
    expect(await screen.findByText(/Connected\. scorer:7b answered/)).toBeInTheDocument();
    expect(saveApiKey).not.toHaveBeenCalled();
    expect(saveAiProvider).not.toHaveBeenCalled();
    expect(testAiConnection).not.toHaveBeenCalled();
  });
});

describe("Thinking (E37-7, public issue 181)", () => {
  const tested = { at: "2026-11-17T10:00:00.000Z", ok: true, seconds: 1.4, error: null };

  it("is Automatic to start, for an OpenAI-compatible server, and saves Off at once", async () => {
    const user = userEvent.setup();
    vi.mocked(saveAiThinking).mockReset().mockImplementation(async ({ thinking }) => ({ ok: true, data: { thinking } }));
    render(<AiProviderSection initial={{ ...gateway, provider: "OPENAI", baseUrl: "https://llm.example/v1", model: "m", test: tested }} />);
    const thinking = screen.getByLabelText("Thinking");
    expect(thinking).toHaveValue("auto");
    expect(within(thinking).getAllByRole("option").map((option) => option.textContent)).toEqual(["Automatic", "Off"]);
    expect(thinking).toHaveAccessibleDescription("As the server decides. Choose Off when a thinking model's answers get cut off, or take too long.");
    // The last test shows until something changes.
    expect(screen.getByText(/^Connected\./)).toBeInTheDocument();

    await user.selectOptions(thinking, "Off");
    expect(saveAiThinking).toHaveBeenCalledWith({ thinking: "off" });
    expect(thinking).toHaveValue("off");
    expect(thinking).toHaveAccessibleDescription("The model is asked to answer without thinking first. An instruction the server refuses is left out.");
    // The last connection test asked the other way: it no longer counts.
    expect(screen.queryByText(/^Connected\./)).not.toBeInTheDocument();
    expect(screen.getByText("Not tested since your last change")).toBeInTheDocument();
  });

  it("starts on what's saved, and goes back when the choice isn't", async () => {
    const user = userEvent.setup();
    vi.mocked(saveAiThinking).mockReset().mockResolvedValue({ ok: false, error: "Something went wrong on the server. Please try again." });
    render(<AiProviderSection initial={{ ...gateway, provider: "OPENAI", baseUrl: "https://llm.example/v1", model: "m", thinking: "off" }} />);
    const thinking = screen.getByLabelText("Thinking");
    expect(thinking).toHaveValue("off");
    await user.selectOptions(thinking, "Automatic");
    await waitFor(() => expect(thinking).toHaveValue("off"));
  });

  it("isn't offered where Dossier Air asks in the provider's own way, or for the scoring model, which shares it", () => {
    for (const provider of ["AI_GATEWAY", "ANTHROPIC", "MISTRAL"] as const) {
      const { unmount } = render(<AiProviderSection initial={{ ...gateway, provider, baseUrl: "https://example.com", model: "m" }} />);
      expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
      unmount();
    }
    render(<AiProviderSection initial={gateway} scoring />);
    expect(screen.queryByLabelText("Thinking")).not.toBeInTheDocument();
  });
});

describe("ScoringProviderSwitch (#170)", () => {
  it("is off with only the switch; turning it on saves Vercel AI Gateway's defaults and shows the scoring form, off clears it", async () => {
    const user = userEvent.setup();
    render(<ScoringProviderSwitch initial={null} />);
    const toggle = screen.getByRole("switch", { name: "Use a different model for scoring" });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();

    await user.click(toggle);
    expect(saveScoringAiProvider).toHaveBeenCalledWith(expect.objectContaining({ provider: "AI_GATEWAY" }));
    expect(await screen.findByRole("radiogroup", { name: "Scoring provider" })).toBeInTheDocument();

    await user.click(toggle);
    expect(saveScoringAiProvider).toHaveBeenLastCalledWith({ provider: null, baseUrl: "", model: "" });
    await waitFor(() => expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument());
  });

  it("starts on when a scoring provider is saved", () => {
    render(<ScoringProviderSwitch initial={gateway} />);
    expect(screen.getByRole("switch", { name: "Use a different model for scoring" })).toBeChecked();
    expect(screen.getByRole("radiogroup", { name: "Scoring provider" })).toBeInTheDocument();
  });
});
