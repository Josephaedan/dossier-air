import { beforeEach, describe, expect, it, vi } from "vitest";

// The serverless Chromium build: its brotli-packed binary is unpacked to /tmp
// the first time it's asked for, so the test only fakes where it lands.
const serverless = vi.hoisted(() => ({
  args: ["--serverless-flag"],
  executablePath: vi.fn(async () => "/tmp/chromium"),
}));

vi.mock("@sparticuz/chromium", () => ({ default: serverless }));

const fakeEnv = vi.hoisted(() => ({ VERCEL: undefined as string | undefined }));
vi.mock("@/lib/env", () => ({ env: fakeEnv }));

const { browserLaunchOptions } = await import("./browser-launch");

beforeEach(() => {
  fakeEnv.VERCEL = undefined;
  serverless.executablePath.mockClear();
});

describe("browserLaunchOptions", () => {
  it("on Vercel, launches the serverless Chromium at its extracted path with its own args", async () => {
    fakeEnv.VERCEL = "1";
    expect(await browserLaunchOptions()).toEqual({
      executablePath: "/tmp/chromium",
      args: ["--serverless-flag"],
      headless: true,
    });
  });

  it("elsewhere, launches the installed Chromium and never unpacks the serverless build", async () => {
    expect(await browserLaunchOptions()).toEqual({ args: ["--disable-dev-shm-usage"] });
    expect(serverless.executablePath).not.toHaveBeenCalled();
  });
});
