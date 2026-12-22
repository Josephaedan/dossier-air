import { describe, expect, it } from "vitest";

import { ConnectionProblem, forPrismaCli, parseConnection } from "./connection";

const NEON = "postgresql://me:pw@ep-calm-sky-123-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
const SUPABASE = "postgresql://postgres.abcdef:pw@aws-0-eu-west-1.pooler.supabase.com";

function problem(text: string): string {
  try {
    parseConnection(text);
  } catch (error) {
    expect(error).toBeInstanceOf(ConnectionProblem);
    return (error as Error).message;
  }
  throw new Error("Expected a problem");
}

describe("parseConnection", () => {
  it("uses Neon's pooler for the app and the direct address for migrations, both verified", () => {
    const { url, directUrl } = parseConnection(NEON);
    expect(new URL(url).hostname).toBe("ep-calm-sky-123-pooler.eu-central-1.aws.neon.tech");
    expect(new URL(directUrl).hostname).toBe("ep-calm-sky-123.eu-central-1.aws.neon.tech");
    expect(new URL(url).searchParams.get("sslmode")).toBe("verify-full");
    expect(new URL(directUrl).searchParams.get("sslmode")).toBe("verify-full");
  });

  it("encrypts a Supabase connection, and migrates in session mode", () => {
    const { url, directUrl } = parseConnection(`${SUPABASE}:6543/postgres?pgbouncer=true`);
    expect(new URL(url).port).toBe("6543");
    expect(new URL(directUrl).port).toBe("5432");
    expect(new URL(directUrl).searchParams.has("pgbouncer")).toBe(false);
    expect(new URL(url).searchParams.get("sslmode")).toBe("no-verify");
  });

  it("never sends a password unencrypted unless the string says so", () => {
    expect(new URL(parseConnection("postgresql://u:p@db.example.com/x").url).searchParams.get("sslmode")).toBe("verify-full");
    expect(new URL(parseConnection("postgresql://u:p@db.example.com/x?sslmode=disable").url).searchParams.get("sslmode")).toBe("disable");
    expect(new URL(parseConnection("postgresql://u:p@localhost:5432/x").url).searchParams.has("sslmode")).toBe(false);
  });

  it("takes the string as providers' consoles offer it", () => {
    const plain = parseConnection(NEON);
    for (const text of [`psql '${NEON}'`, `DATABASE_URL="${NEON}"`, `  ${NEON}\n`]) expect(parseConnection(text)).toEqual(plain);
  });

  it("says what to do about strings that can't work, without quoting them", () => {
    expect(problem("")).toContain("Paste");
    expect(problem("mysql://u:hunter2@h/x")).toContain("postgresql://");
    expect(problem(`${SUPABASE.replace(":pw@", ":[YOUR-PASSWORD]@")}:5432/postgres`)).toContain("Replace [YOUR-PASSWORD]");
    expect(problem("postgresql://postgres:hunter2@db.abcdefghij.supabase.co:5432/postgres")).toContain("Session pooler");
    expect(problem("postgresql://u:hunter2@host")).toContain("isn't complete");
    expect(problem("postgresql://u:hunter2@host")).not.toContain("hunter2");
  });
});

describe("forPrismaCli", () => {
  it("keeps the connection encrypted in the words Prisma's command line knows", () => {
    expect(new URL(forPrismaCli("postgresql://u:p@h/x?sslmode=no-verify")).searchParams.get("sslmode")).toBe("require");
    expect(new URL(forPrismaCli("postgresql://u:p@h/x?sslmode=disable")).searchParams.get("sslmode")).toBe("disable");
  });
});
