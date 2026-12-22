import { describe, expect, it } from "vitest";

import { ConnectionProblem, forPrismaCli, parseConnection, takePassword } from "./connection";

const NEON = "postgresql://me:pw@ep-calm-sky-123-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require";
const SUPABASE = "postgresql://postgres.abcdef:pw@aws-0-eu-west-1.pooler.supabase.com";

function problem(text: string, password?: string): string {
  try {
    parseConnection(text, password);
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

  it("runs the app in transaction mode from Supabase's session string too, which allows only 15 connections (#82)", () => {
    for (const address of [`${SUPABASE}:5432/postgres`, `${SUPABASE}/postgres`]) {
      const { url, directUrl } = parseConnection(address);
      expect(new URL(url).port).toBe("6543");
      expect(new URL(directUrl).port || "5432").toBe("5432");
      expect(new URL(url).password).toBe("pw");
    }
  });

  it("leaves another server's port alone", () => {
    const { url, directUrl } = parseConnection("postgresql://u:p@db.example.com:5432/x");
    expect(new URL(url).port).toBe("5432");
    expect(directUrl).toBe(url);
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
    expect(problem(`${SUPABASE.replace(":pw@", ":[YOUR-PASSWORD]@")}:5432/postgres`)).toContain("Enter the database's password");
    expect(problem("postgresql://u@db.example.com/x")).toContain("Enter the database's password");
    expect(problem("postgresql://u:****@db.example.com/x")).toContain("Enter the database's password");
    expect(problem("postgresql://postgres:hunter2@db.abcdefghij.supabase.co:5432/postgres")).toContain("Session pooler");
    expect(problem("postgresql://u:hunter2@host")).toContain("isn't complete");
    expect(problem("postgresql://u:hunter2@host")).not.toContain("hunter2");
  });
});

describe("the database's password", () => {
  const PLACEHOLDER = `${SUPABASE.replace(":pw@", ":[YOUR-PASSWORD]@")}:5432/postgres`;
  const passwordOf = (url: string) => decodeURIComponent(new URL(url).password);

  it("fills the placeholder with a password entered as it is, whatever characters it has", () => {
    for (const password of ["simple", "p@ss/w#rd?&", "100%", "%41bc", "a:b c", "$&$1"]) {
      const { url, directUrl } = parseConnection(PLACEHOLDER, password);
      expect(passwordOf(url)).toBe(password);
      expect(passwordOf(directUrl)).toBe(password);
      expect(new URL(url).hostname).toBe("aws-0-eu-west-1.pooler.supabase.com");
    }
  });

  it("fills in a string without a password, and wins over one that's in it", () => {
    expect(passwordOf(parseConnection("postgresql://u@db.example.com/x", "mine").url)).toBe("mine");
    expect(passwordOf(parseConnection("postgresql://u:old@db.example.com/x", "mine").url)).toBe("mine");
  });

  it("takes the password out of a pasted string, so the string can be shown", () => {
    expect(takePassword("postgresql://u:hunter2@db.example.com/x?a=b")).toEqual({ connection: "postgresql://u:[YOUR-PASSWORD]@db.example.com/x?a=b", password: "hunter2" });
    expect(takePassword(`psql '${NEON}'`)).toEqual({ connection: NEON.replace(":pw@", ":[YOUR-PASSWORD]@"), password: "pw" });
    // Encoded by the provider, or put in by hand as it is.
    expect(takePassword("postgresql://u:p%40ss@h.example.com/x")?.password).toBe("p@ss");
    expect(takePassword("postgresql://u:p@ss/w#rd@h.example.com/x")?.password).toBe("p@ss/w#rd");
  });

  it("finds nothing to take in a string with a placeholder, or without a password", () => {
    for (const text of [PLACEHOLDER, "postgresql://u@h.example.com/x", "postgresql://u:****@h.example.com/x", "h.example.com", ""]) expect(takePassword(text), text).toBeNull();
  });
});

describe("forPrismaCli", () => {
  it("keeps the connection encrypted in the words Prisma's command line knows", () => {
    expect(new URL(forPrismaCli("postgresql://u:p@h/x?sslmode=no-verify")).searchParams.get("sslmode")).toBe("require");
    expect(new URL(forPrismaCli("postgresql://u:p@h/x?sslmode=disable")).searchParams.get("sslmode")).toBe("disable");
  });
});
