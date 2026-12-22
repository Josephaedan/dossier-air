// What an Owner pastes as their database's address, made usable: providers show
// it in several forms, some of which can't work from Vercel.

export type DatabaseConnection = {
  /** For the app. */
  url: string;
  /** The same database without a transaction pooler: migrations hold a lock for the whole session. */
  directUrl: string;
};

/** A problem with what was pasted, written for the Owner. Never quotes it: it holds a password. */
export class ConnectionProblem extends Error {
  override name = "ConnectionProblem";
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Unwraps `psql 'postgresql://…'` and `DATABASE_URL="postgresql://…"`, as consoles offer them for copying. */
function unwrap(pasted: string): string {
  return pasted
    .trim()
    .replace(/^psql\s+/i, "")
    .replace(/^(?:export\s+)?[A-Z][A-Z0-9_]*=/, "")
    .trim()
    .replace(/^(['"])([^]*)\1$/, "$2")
    .trim();
}

export function parseConnection(pasted: string): DatabaseConnection {
  const text = unwrap(pasted);
  if (!text) throw new ConnectionProblem("Paste your database's connection string.");
  if (/\[?YOUR[-_ ]PASSWORD\]?/i.test(text)) {
    throw new ConnectionProblem("Replace [YOUR-PASSWORD] with your database password. If you don't remember it, you can reset it in Supabase's database settings.");
  }
  if (!/^postgres(ql)?:\/\//.test(text)) throw new ConnectionProblem("The connection string should start with postgresql://.");

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ConnectionProblem("That connection string isn't complete. If the password has characters such as @, # or /, they need to be URL-encoded.");
  }
  if (!url.hostname || !url.username || url.pathname.length < 2) {
    throw new ConnectionProblem("That connection string isn't complete. It needs a user, a host and a database name: postgresql://user:password@host/database.");
  }
  if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(url.hostname)) {
    throw new ConnectionProblem("That's Supabase's direct connection, which usually can't be reached from Vercel. In Supabase, press Connect and copy the Session pooler string instead.");
  }

  const supabase = /\.pooler\.supabase\.com$/i.test(url.hostname);
  if (!LOCAL_HOSTS.has(url.hostname)) {
    const mode = url.searchParams.get("sslmode");
    // Supabase signs its certificates itself, so they can't be checked against the usual authorities: encrypted, not verified.
    if (supabase && (mode === null || mode === "require" || mode === "prefer")) url.searchParams.set("sslmode", "no-verify");
    else if (mode === null || mode === "require" || mode === "prefer") url.searchParams.set("sslmode", "verify-full");
  }

  const direct = new URL(url);
  // Neon's pooler is the same address with "-pooler" after the endpoint; Supabase's is the same host on another port.
  if (/\.neon\.tech$/i.test(direct.hostname)) direct.hostname = direct.hostname.replace(/^([^.]+)-pooler\./, "$1.");
  if (supabase && direct.port === "6543") direct.port = "5432";
  direct.searchParams.delete("pgbouncer");

  return { url: url.toString(), directUrl: direct.toString() };
}

/** `url` for Prisma's own command line, which only knows sslmode disable, prefer and require. */
export function forPrismaCli(url: string): string {
  const parsed = new URL(url);
  if (["no-verify", "verify-full", "verify-ca"].includes(parsed.searchParams.get("sslmode") ?? "")) parsed.searchParams.set("sslmode", "require");
  return parsed.toString();
}
