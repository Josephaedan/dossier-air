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

/** Where a string that can be shown has its password, as Supabase writes it. */
export const PASSWORD_PLACEHOLDER = "[YOUR-PASSWORD]";

/** The string around its password, or null when it isn't a connection string with a user. The host starts after the last "@", so an unencoded password may have any character. */
function split(text: string): { before: string; password: string | null; after: string } | null {
  const [, before, , password, after] = /^(postgres(?:ql)?:\/\/[^:@/]+)(:(.*))?@([^@]*)$/.exec(text) ?? [];
  return before === undefined ? null : { before, password: password || null, after };
}

/** A password written in a string: null for a placeholder or a masked one. */
function writtenPassword(password: string | null): string | null {
  if (!password || /^\[?YOUR[-_ ]PASSWORD\]?$/i.test(password) || /^[*•]+$/.test(password)) return null;
  try {
    return decodeURIComponent(password);
  } catch {
    return password; // Put in as it is, with a "%" of its own.
  }
}

/** Takes the password out of a pasted string, so that the string can be shown: null when there's none in it. */
export function takePassword(pasted: string): { connection: string; password: string } | null {
  const parts = split(unwrap(pasted));
  const password = writtenPassword(parts?.password ?? null);
  return parts && password ? { connection: `${parts.before}:${PASSWORD_PLACEHOLDER}@${parts.after}`, password } : null;
}

const SUPABASE_POOLER = /\.pooler\.supabase\.com$/i;

/**
 * `url` for the running app. Supabase's pooler has two modes on one host, by
 * port: in session mode (5432) each open connection holds one of 15 places,
 * which two busy instances use up, so the app takes transaction mode (6543).
 */
export function appUrl(url: string): string {
  const parsed = new URL(url);
  if (!SUPABASE_POOLER.test(parsed.hostname) || !["", "5432"].includes(parsed.port)) return url;
  parsed.port = "6543";
  return parsed.toString();
}

/** `url` for work that needs one connection throughout, such as migrations and session locks: past Neon's pooler, or Supabase's in session mode. */
export function sessionUrl(url: string): string {
  const parsed = new URL(url);
  // Neon's pooler is the same address with "-pooler" after the endpoint.
  if (/\.neon\.tech$/i.test(parsed.hostname)) parsed.hostname = parsed.hostname.replace(/^([^.]+)-pooler\./, "$1.");
  if (SUPABASE_POOLER.test(parsed.hostname) && parsed.port === "6543") parsed.port = "5432";
  parsed.searchParams.delete("pgbouncer");
  return parsed.toString();
}

/** The connection `pasted` describes, with `password` (as it is, not encoded) in it; without one, the string's own. */
export function parseConnection(pasted: string, password = ""): DatabaseConnection {
  const text = unwrap(pasted);
  if (!text) throw new ConnectionProblem("Paste your database's connection string.");
  if (!/^postgres(ql)?:\/\//.test(text)) throw new ConnectionProblem("The connection string should start with postgresql://.");

  const incomplete = "That connection string isn't complete. It needs a user, a host and a database name: postgresql://user:password@host/database.";
  const parts = split(text);
  if (!parts) throw new ConnectionProblem(incomplete);
  const secret = password.trim() || writtenPassword(parts.password);
  let url: URL;
  try {
    url = new URL(`${parts.before}${secret ? `:${encodeURIComponent(secret)}` : ""}@${parts.after}`);
  } catch {
    throw new ConnectionProblem(incomplete);
  }
  if (!url.hostname || !url.username || url.pathname.length < 2) {
    throw new ConnectionProblem(incomplete);
  }
  if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(url.hostname)) {
    throw new ConnectionProblem("That's Supabase's direct connection, which usually can't be reached from Vercel. In Supabase, press Connect and copy the Session pooler string instead.");
  }

  if (!secret && !LOCAL_HOSTS.has(url.hostname)) throw new ConnectionProblem("Enter the database's password. If you don't have it, you can reset it where you made the database.");

  const supabase = SUPABASE_POOLER.test(url.hostname);
  if (!LOCAL_HOSTS.has(url.hostname)) {
    const mode = url.searchParams.get("sslmode");
    // Supabase signs its certificates itself, so they can't be checked against the usual authorities: encrypted, not verified.
    if (supabase && (mode === null || mode === "require" || mode === "prefer")) url.searchParams.set("sslmode", "no-verify");
    else if (mode === null || mode === "require" || mode === "prefer") url.searchParams.set("sslmode", "verify-full");
  }

  return { url: appUrl(url.toString()), directUrl: sessionUrl(url.toString()) };
}

/** `url` for Prisma's own command line, which only knows sslmode disable, prefer and require. */
export function forPrismaCli(url: string): string {
  const parsed = new URL(url);
  if (["no-verify", "verify-full", "verify-ca"].includes(parsed.searchParams.get("sslmode") ?? "")) parsed.searchParams.set("sslmode", "require");
  return parsed.toString();
}
