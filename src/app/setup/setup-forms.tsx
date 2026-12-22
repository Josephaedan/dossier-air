"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition, type FormEvent, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { messages } from "@/lib/messages";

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
      <Input label="Temporary password" type="password" autoComplete="off" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} error={error} />
      <Button type="submit" size="lg" disabled={pending || !password}>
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
      <>Press <strong>Connect</strong> and copy the connection string.</>,
    ],
  },
  {
    id: "supabase",
    name: "Supabase",
    steps: [
      <>Open <Outside href="https://supabase.com/dashboard/projects">Supabase</Outside> and create a project. Keep the database password you choose.</>,
      <>Press <strong>Connect</strong>, choose <strong>Session pooler</strong> and copy the string.</>,
      <>Paste it below and replace <code className="font-mono text-label">[YOUR-PASSWORD]</code> with that password.</>,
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

/** The database and the sign-in password, saved together. */
export function SetupForm({ hasDatabase }: { hasDatabase: boolean }) {
  const [connection, setConnection] = useState("");
  const [database, setDatabase] = useState<{ state: "idle" | "works" } | { state: "failed"; error: string }>({ state: "idle" });
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [againError, setAgainError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, startTest] = useTransition();
  const [saving, startSave] = useTransition();
  const busy = testing || saving;

  function test() {
    startTest(async () => {
      const failed = await errorOf(testDatabase({ connection }));
      setDatabase(failed ? { state: "failed", error: failed } : { state: "works" });
    });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const short = password.length < SIGN_IN_PASSWORD_MIN_LENGTH;
    setPasswordError(short ? setupMessages.shortPassword : null);
    setAgainError(!short && password !== again ? setupMessages.differentPasswords : null);
    setError(null);
    if (short || password !== again) return;
    startSave(async () => {
      const failed = await errorOf(finishSetup({ connection, password }));
      if (failed) return setError(failed);
      // A full load: everything so far was rendered for a deployment that wasn't set up.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    });
  }

  return (
    <form method="post" onSubmit={submit} noValidate className="flex flex-col gap-9">
      <section aria-labelledby="setup-database" className="flex flex-col gap-4">
        <h2 id="setup-database" className="font-serif text-[22px] font-medium">
          1. Your database
        </h2>
        {hasDatabase ? (
          <p className="text-sm text-muted">Connected: your deployment came with a database, so there&apos;s nothing to do here.</p>
        ) : (
          <>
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
              // It holds the database's password.
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder="postgresql://…"
              value={connection}
              onChange={(event) => {
                setConnection(event.target.value);
                setDatabase({ state: "idle" });
              }}
              error={database.state === "failed" ? database.error : undefined}
            />
            <div className="flex items-center gap-3">
              <Button type="button" variant="secondary" size="sm" onClick={test} disabled={busy || !connection}>
                {testing ? "Testing…" : "Test connection"}
              </Button>
              <span role="status" className="text-label text-muted">
                {database.state === "works" && "Works. The database is ready to use."}
              </span>
            </div>
          </>
        )}
      </section>

      <section aria-labelledby="setup-password" className="flex flex-col gap-4">
        <h2 id="setup-password" className="font-serif text-[22px] font-medium">
          2. Your password
        </h2>
        <Input label="Password" type="password" autoComplete="new-password" hint={`At least ${SIGN_IN_PASSWORD_MIN_LENGTH} characters. It replaces the temporary one.`} value={password} onChange={(event) => setPassword(event.target.value)} error={passwordError} />
        <Input label="Password again" type="password" autoComplete="new-password" value={again} onChange={(event) => setAgain(event.target.value)} error={againError} />
      </section>

      <div className="flex flex-col gap-3">
        {error && (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" disabled={busy || (!hasDatabase && !connection)}>
          {saving ? "Creating your tables… this can take a minute" : "Finish setup"}
        </Button>
      </div>
    </form>
  );
}
