import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SavedSetup } from "./saved-setup";

const readSavedSetup = vi.hoisted(() => vi.fn<() => Promise<SavedSetup | null>>());
vi.mock("./saved-setup", async (original) => ({ ...(await original<typeof import("./saved-setup")>()), readSavedSetup }));

import { setupStatus } from "./state";
import { forgetSavedSetup, withSavedSetup } from "./values";

const saved: SavedSetup = { version: 1, passwordHash: "hash", secret: "s".repeat(43), databaseUrl: "postgresql://saved/db", directUrl: "postgresql://saved/db" };

beforeEach(() => {
  for (const name of ["DOSSIER_PASSWORD", "DOSSIER_SECRET", "DATABASE_URL", "BLOB_STORE_ID", "VERCEL_ENV"]) vi.stubEnv(name, "");
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "token");
  vi.spyOn(console, "error").mockImplementation(() => {});
  readSavedSetup.mockReset();
  forgetSavedSetup();
});
afterEach(() => {
  vi.unstubAllEnvs();
  forgetSavedSetup();
});

describe("setupStatus", () => {
  it("doesn't look at the store when the environment has everything", async () => {
    vi.stubEnv("DOSSIER_PASSWORD", "hash");
    vi.stubEnv("DOSSIER_SECRET", "secret");
    vi.stubEnv("DATABASE_URL", "postgresql://env/db");
    expect(await setupStatus()).toBe("ready");
    expect(readSavedSetup).not.toHaveBeenCalled();
  });

  it("notices a setup another instance finished, then stops asking", async () => {
    readSavedSetup.mockResolvedValueOnce(null).mockResolvedValue(saved);
    expect(await setupStatus()).toBe("needs-setup");
    expect(await setupStatus()).toBe("ready");
    expect(await setupStatus()).toBe("ready");
    expect(readSavedSetup).toHaveBeenCalledTimes(2);
  });

  it("stays closed when the store can't be read, rather than offering setup again", async () => {
    readSavedSetup.mockRejectedValue(new Error("down"));
    expect(await setupStatus()).toBe("storage-error");
  });

  it("still uses the saved setup once DOSSIER_PASSWORD replaces a forgotten password", async () => {
    vi.stubEnv("DOSSIER_PASSWORD", "new hash");
    readSavedSetup.mockResolvedValue(saved);
    expect(await setupStatus()).toBe("ready");
    expect(withSavedSetup(process.env)).toMatchObject({ DOSSIER_PASSWORD: "new hash", DOSSIER_SECRET: saved.secret, DATABASE_URL: saved.databaseUrl });
  });

  it.each(["preview", "development"])("never looks at production's setup from a %s deployment, which shares its store (#80)", async (environment) => {
    vi.stubEnv("VERCEL_ENV", environment);
    readSavedSetup.mockResolvedValue(saved);
    expect(await setupStatus()).toBe("preview");
    expect(readSavedSetup).not.toHaveBeenCalled();
  });

  it("runs a preview that has variables of its own", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("DOSSIER_PASSWORD", "hash");
    vi.stubEnv("DOSSIER_SECRET", "secret");
    vi.stubEnv("DATABASE_URL", "postgresql://preview/db");
    expect(await setupStatus()).toBe("ready");
  });

  it("reads the saved setup on the production deployment", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    readSavedSetup.mockResolvedValue(saved);
    expect(await setupStatus()).toBe("ready");
  });

  it("names missing variables when there's no store, or when the deployment is set up through variables", async () => {
    readSavedSetup.mockResolvedValue(null);
    vi.stubEnv("DOSSIER_PASSWORD", "hash");
    expect(await setupStatus()).toBe("missing-variables");
    vi.stubEnv("DOSSIER_PASSWORD", "");
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    expect(await setupStatus()).toBe("missing-variables");
  });
});

describe("withSavedSetup", () => {
  it("moves a site saved with Supabase's session string to transaction mode (#82)", () => {
    const session = "postgresql://postgres.abc:p%40ss@aws-0-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=no-verify";
    expect(withSavedSetup({}, { ...saved, databaseUrl: session }).DATABASE_URL).toBe(session.replace(":5432", ":6543"));
    expect(withSavedSetup({ DATABASE_URL: session }, saved).DATABASE_URL).toBe(session);
  });

  it("lets environment variables win", () => {
    expect(withSavedSetup({ DATABASE_URL: "postgresql://env/db", DOSSIER_SECRET: " " }, saved)).toMatchObject({ DATABASE_URL: "postgresql://env/db", DOSSIER_SECRET: saved.secret, DOSSIER_PASSWORD: "hash" });
  });
});
