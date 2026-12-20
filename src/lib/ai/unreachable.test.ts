import { describe, expect, it, vi } from "vitest";

import { AiError } from "./errors";
import type { AIProvider } from "./provider";
import { namedWhenUnreachable, shownAddress, unreachableMessage } from "./unreachable";

describe("when the AI provider can't be reached (E37-2, public issue 184)", () => {
  it("names the provider and its address, and says where to change it", () => {
    expect(unreachableMessage("AI_GATEWAY", "https://ai-gateway.vercel.sh/v1/")).toBe(
      "Couldn't reach Vercel AI Gateway at https://ai-gateway.vercel.sh/v1. Check that Dossier Air's server can reach the internet, or pick another provider in Settings → AI provider.",
    );
    expect(unreachableMessage("OPENAI", "https://llm.example.com/v1")).toBe(
      "Couldn't reach the OpenAI-compatible server at https://llm.example.com/v1. Check the address and that the server is running, or pick another provider in Settings → AI provider.",
    );
    expect(unreachableMessage("ANTHROPIC", "https://api.anthropic.com")).toBe(
      "Couldn't reach Anthropic at https://api.anthropic.com. Check that Dossier Air's server can reach the internet, or pick another provider in Settings → AI provider.",
    );
    expect(unreachableMessage("MISTRAL", "https://api.mistral.ai/v1")).toMatch(/^Couldn't reach Mistral at https:\/\/api\.mistral\.ai\/v1\. /);
  });

  it("shows an address without a key, a password or a query in it", () => {
    expect(shownAddress("https://user:secret@llm.example.com/v1/?key=abc#x")).toBe("https://llm.example.com/v1");
    expect(shownAddress("http://localhost:11434///")).toBe("http://localhost:11434");
    // As typed, when it isn't an address at all.
    expect(shownAddress(" ollama ")).toBe("ollama");
  });

  const failing = (error: unknown): AIProvider => ({
    kind: "AI_GATEWAY",
    model: "qwen2.5:3b",
    complete: vi.fn(async () => {
      throw error;
    }) as unknown as AIProvider["complete"],
    listModels: vi.fn(async () => {
      throw error;
    }),
    test: vi.fn(async () => {
      throw error;
    }),
  });
  const request = { task: "score-posting" as const, system: "s", messages: [{ role: "user" as const, content: "m" }] };

  it("says so for everything a provider is asked: an answer, its models and the connection test", async () => {
    const provider = namedWhenUnreachable(failing(AiError.of("unreachable", "ECONNREFUSED")), "AI_GATEWAY", "https://ai-gateway.vercel.sh/v1");
    expect(provider).toMatchObject({ kind: "AI_GATEWAY", model: "qwen2.5:3b" });
    const expected = { kind: "unreachable", detail: "ECONNREFUSED", message: expect.stringMatching(/^Couldn't reach Vercel AI Gateway at https:\/\/ai-gateway\.vercel\.sh\/v1\. /) };
    await expect(provider.complete(request)).rejects.toMatchObject(expected);
    await expect(provider.listModels()).rejects.toMatchObject(expected);
    await expect(provider.test()).rejects.toMatchObject(expected);
  });

  it("never repeats the server's own words, and leaves every other failure as it is", async () => {
    // What the server, or the network, said stays out of the message: only the kind is taken.
    const spoken = new AiError("unreachable", "connect ECONNREFUSED 10.0.0.7:11434 (token sk-123)", "ECONNREFUSED");
    const message = await namedWhenUnreachable(failing(spoken), "AI_GATEWAY", "https://ai-gateway.vercel.sh/v1")
      .complete(request)
      .catch((error: AiError) => error.message);
    expect(message).not.toContain("sk-123");
    expect(message).not.toContain("10.0.0.7");

    const auth = AiError.of("auth");
    await expect(namedWhenUnreachable(failing(auth), "ANTHROPIC", "https://api.anthropic.com").complete(request)).rejects.toBe(auth);
    const other = new Error("boom");
    await expect(namedWhenUnreachable(failing(other), "ANTHROPIC", "https://api.anthropic.com").test()).rejects.toBe(other);
  });

  it("passes an answer through", async () => {
    const working: AIProvider = { kind: "AI_GATEWAY", model: "m", complete: (async () => "Hello") as unknown as AIProvider["complete"], listModels: async () => ["m"], test: async () => ({ model: "m", latencyMs: 12 }) };
    const provider = namedWhenUnreachable(working, "AI_GATEWAY", "https://ai-gateway.vercel.sh/v1");
    expect(await provider.complete(request)).toBe("Hello");
    expect(await provider.listModels()).toEqual(["m"]);
    expect(await provider.test()).toEqual({ model: "m", latencyMs: 12 });
  });
});
