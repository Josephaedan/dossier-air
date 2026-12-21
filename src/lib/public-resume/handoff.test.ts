import { beforeEach, describe, expect, it, vi } from "vitest";

import { RENDER_HANDOFF_HEADER, verifyRenderHandoffToken } from "./handoff-token";
import { handOffLatestResume, RENDER_ROUTE_PATH } from "./handoff";

const env = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }));
vi.mock("@/lib/env", () => ({ env: new Proxy({}, { get: (_target, key: string) => (key === "DOSSIER_SECRET" ? "s".repeat(32) : env.current[key]) }) }));

const fetchMock = vi.fn<typeof fetch>();
const setEnv = (values: Record<string, string>) => (env.current = { VERCEL: "1", ...values });
const call = async () => {
  await handOffLatestResume("job-1");
  const [url, init] = fetchMock.mock.calls[0];
  return { url: String(url), headers: new Headers(init?.headers), init };
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal("fetch", fetchMock);
  env.current = {};
});

describe("where the Latest resume's render is handed off to (#62)", () => {
  it("does nothing off Vercel, so the job runs in-process", async () => {
    setEnv({});
    env.current.VERCEL = undefined;
    expect(await handOffLatestResume("job-1")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calls DOSSIER_PUBLIC_URL in production, which Deployment Protection leaves open", async () => {
    setEnv({ VERCEL_ENV: "production", DOSSIER_PUBLIC_URL: "https://dossier.example.com", VERCEL_PROJECT_PRODUCTION_URL: "x.vercel.app", VERCEL_URL: "x-abc.vercel.app", VERCEL_AUTOMATION_BYPASS_SECRET: "bypass" });
    const { url, headers } = await call();
    expect(url).toBe(`https://dossier.example.com${RENDER_ROUTE_PATH}`);
    expect(headers.has("x-vercel-protection-bypass")).toBe(false);
  });

  it("calls the production domain Vercel names when DOSSIER_PUBLIC_URL isn't set", async () => {
    setEnv({ VERCEL_ENV: "production", VERCEL_PROJECT_PRODUCTION_URL: "dossier.example.com", VERCEL_URL: "x-abc.vercel.app" });
    expect((await call()).url).toBe(`https://dossier.example.com${RENDER_ROUTE_PATH}`);
  });

  it("calls the preview's own deployment, with the bypass secret, on previews", async () => {
    setEnv({ VERCEL_ENV: "preview", DOSSIER_PUBLIC_URL: "https://dossier.example.com", VERCEL_PROJECT_PRODUCTION_URL: "dossier.example.com", VERCEL_URL: "x-abc.vercel.app", VERCEL_AUTOMATION_BYPASS_SECRET: "bypass" });
    const { url, headers } = await call();
    expect(url).toBe(`https://x-abc.vercel.app${RENDER_ROUTE_PATH}`);
    expect(headers.get("x-vercel-protection-bypass")).toBe("bypass");
  });

  it("falls back to DOSSIER_PUBLIC_URL on a preview with no bypass secret, as PDF printing does, and never sends a secret there", async () => {
    setEnv({ VERCEL_ENV: "preview", DOSSIER_PUBLIC_URL: "https://dossier.example.com", VERCEL_URL: "x-abc.vercel.app" });
    const { url, headers } = await call();
    expect(url).toBe(`https://dossier.example.com${RENDER_ROUTE_PATH}`);
    expect(headers.has("x-vercel-protection-bypass")).toBe(false);
  });

  it("calls the deployment's own address when nothing else is known", async () => {
    setEnv({ VERCEL_URL: "x-abc.vercel.app" });
    expect((await call()).url).toBe(`https://x-abc.vercel.app${RENDER_ROUTE_PATH}`);
  });

  it("says what to set when there is no address at all, without calling anything", async () => {
    setEnv({});
    await expect(handOffLatestResume("job-1")).rejects.toThrow(/DOSSIER_PUBLIC_URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("posts the job id with a token bound to it in a header, not the URL, and doesn't follow redirects", async () => {
    setEnv({ DOSSIER_PUBLIC_URL: "https://dossier.example.com" });
    const { url, headers, init } = await call();
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("manual");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init?.body))).toEqual({ jobId: "job-1" });
    const token = headers.get(RENDER_HANDOFF_HEADER);
    expect(verifyRenderHandoffToken(token, "job-1")).toBe(true);
    expect(url).not.toContain(token!);
  });

  it("never puts the token or the bypass secret in an error", async () => {
    setEnv({ VERCEL_ENV: "preview", VERCEL_URL: "x-abc.vercel.app", VERCEL_AUTOMATION_BYPASS_SECRET: "bypass-secret" });
    fetchMock.mockResolvedValue(new Response("login", { status: 401 }));
    const error = await handOffLatestResume("job-1").catch((e: Error) => e);
    expect((error as Error).message).toMatch(/401/);
    expect((error as Error).message).not.toContain("bypass-secret");
  });
});
