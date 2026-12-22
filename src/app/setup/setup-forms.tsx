"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type ClipboardEvent, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { messages } from "@/lib/messages";
import { takePassword } from "@/lib/setup/connection";

import { enterSetup, finishSetup, testDatabase } from "./actions";
import { SIGN_IN_PASSWORD_MIN_LENGTH, setupMessages } from "./messages";

/** An action's error, or null when it worked. A lost connection is an error too. */
async function errorOf(call: Promise<{ ok: true } | { ok: false; error: string }>): Promise<string | null> {
  try {
    const result = await call;
    return result.ok ? null : result.error;
  } catch {
    return messages.offline;
  }
}

/** The temporary password from the deploy page. */
export function EnterSetupForm() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      const failed = await errorOf(enterSetup({ password }));
      setError(failed);
      if (!failed) router.refresh();
    });
  }

  return (
    // It posts, so a submit before the scripts have run can't put the password in the address.
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-5">
      <PasswordInput label="Temporary password" autoComplete="off" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} error={error} />
      <Button type="submit" size="lg" busy={pending} disabled={!password}>
        {pending ? "Checking…" : "Continue"}
      </Button>
    </form>
  );
}

const Outside = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">
    {children}
  </a>
);

const PROVIDERS = [
  {
    id: "neon",
    name: "Neon",
    steps: [
      <>Open <Outside href="https://console.neon.tech/app/projects">Neon</Outside> and sign in. The free plan is enough.</>,
      <>Create a project, or open one that&apos;s empty.</>,
      <>Press <strong>Connect</strong>, copy the connection string and paste it below. Its password is filled in for you.</>,
    ],
  },
  {
    id: "supabase",
    name: "Supabase",
    steps: [
      <>Open <Outside href="https://supabase.com/dashboard/projects">Supabase</Outside> and create a project. Keep the database password you choose there.</>,
      <>Press <strong>Connect</strong>, choose <strong>Session pooler</strong> and copy the string.</>,
      <>Paste it below as it is, and enter the database password in its own field.</>,
    ],
  },
  {
    id: "other",
    name: "Another database",
    steps: [
      <>Use an empty PostgreSQL database, version 14 or later, that accepts connections from the internet.</>,
      <>Paste its address below: <code className="font-mono text-label">postgresql://user:password@host/database</code></>,
    ],
  },
] as const;

type Database = { connection: string; databasePassword: string };

/** The database first; the sign-in password is asked for once that's connected, so the two can't be mixed up. Both are saved together. */
export function SetupForm({ hasDatabase }: { hasDatabase: boolean }) {
  const [database, setDatabase] = useState<Database>({ connection: "", databasePassword: "" });
  /** The server that answered. */
  const [connected, setConnected] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-9">
      <section aria-labelledby="setup-database" className="flex flex-col gap-4">
        <h2 id="setup-database" className="font-serif text-[22px] font-medium">
          1. Your database
        </h2>
        {hasDatabase ? (
          <p className="text-sm text-muted">Your deployment came with a database, so there&apos;s nothing to do here.</p>
        ) : connected ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 text-sm break-words text-muted">✓ Connected to {connected}</p>
            <Button type="button" variant="text" size="sm" onClick={() => setConnected(null)}>
              Change database
            </Button>
          </div>
        ) : (
          <DatabaseForm database={database} onChange={setDatabase} onConnected={setConnected} />
        )}
      </section>
      {(hasDatabase || connected) && <SignInPasswordForm database={database} />}
    </div>
  );
}

function DatabaseForm({ database, onChange, onConnected }: { database: Database; onChange: (database: Database) => void; onConnected: (host: string) => void }) {
  const [filledIn, setFilledIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  /** A whole string with its password in it: the password goes to its own field, and what's left can be shown. */
  function paste(event: ClipboardEvent<HTMLInputElement>) {
    const taken = takePassword(event.clipboardData.getData("text"));
    if (!taken) return;
    event.preventDefault();
    setError(null);
    setFilledIn(true);
    onChange({ connection: taken.connection, databasePassword: taken.password });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    startTransition(async () => {
      let host = "";
      const failed = await errorOf(
        testDatabase(database).then((result) => {
          if (result.ok) host = result.data.host;
          return result;
        }),
      );
      setError(failed);
      if (!failed) onConnected(host);
    });
  }

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-5">
      <Tabs defaultValue="neon">
        <TabsList aria-label="Database provider" variant="segmented">
          {PROVIDERS.map(({ id, name }) => (
            <TabsTrigger key={id} value={id}>
              {name}
            </TabsTrigger>
          ))}
        </TabsList>
        {PROVIDERS.map(({ id, steps }) => (
          <TabsContent key={id} value={id} className="pt-4">
            <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-sm leading-relaxed text-muted">
              {steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ol>
          </TabsContent>
        ))}
      </Tabs>
      <Input
        label="Connection string"
        type="text"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="postgresql://…"
        inputClassName="font-mono text-control"
        value={database.connection}
        onPaste={paste}
        onChange={(event) => {
          setError(null);
          onChange({ ...database, connection: event.target.value });
        }}
      />
      <PasswordInput
        label="Database password"
        autoComplete="off"
        hint={filledIn ? "It was filled in from the connection string." : "The one you chose where you made the database. If it's already in the string you paste, it's filled in for you."}
        value={database.databasePassword}
        onChange={(event) => {
          setError(null);
          setFilledIn(false);
          onChange({ ...database, databasePassword: event.target.value });
        }}
      />
      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      <Button type="submit" size="lg" busy={pending} disabled={!database.connection.trim()}>
        {pending ? "Connecting…" : "Connect"}
      </Button>
    </form>
  );
}

function SignInPasswordForm({ database }: { database: Database }) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [againError, setAgainError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const short = password.length < SIGN_IN_PASSWORD_MIN_LENGTH;
    setPasswordError(short ? setupMessages.shortPassword : null);
    setAgainError(!short && password !== again ? setupMessages.differentPasswords : null);
    setError(null);
    if (short || password !== again) return;
    startTransition(async () => {
      const failed = await errorOf(finishSetup({ ...database, password }));
      if (failed) return setError(failed);
      // A full load: everything so far was rendered for a deployment that wasn't set up.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    });
  }

  return (
    <section aria-labelledby="setup-password" className="flex flex-col gap-4 border-t border-line pt-8">
      <div className="flex flex-col gap-1.5">
        <h2 id="setup-password" className="font-serif text-[22px] font-medium">
          2. Choose your sign-in password
        </h2>
        <p className="text-sm leading-relaxed text-muted">This password keeps your site private. You&apos;ll enter it whenever you open your site in a new browser, or after you&apos;ve been signed out. The temporary password stops working once you finish.</p>
      </div>
      <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-5">
        <PasswordInput
          label="Dossier Air password"
          autoComplete="new-password"
          // It appears once the database is connected, as the next thing to do.
          autoFocus
          hint={`At least ${SIGN_IN_PASSWORD_MIN_LENGTH} characters. Keep it somewhere safe: it can't be reset in the app.`}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          error={passwordError}
        />
        <PasswordInput label="Same password again" autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} error={againError} />
        {error && (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" busy={pending}>
          {pending ? "Creating your tables… this can take a minute" : "Finish setup"}
        </Button>
      </form>
    </section>
  );
}
