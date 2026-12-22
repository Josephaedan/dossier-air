import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { BrandMark } from "@/components/brand-mark";
import { SETUP_PASSWORD_MIN_LENGTH, setupIsOpen, setupPassword } from "@/lib/setup/access";
import { setupStatus } from "@/lib/setup/state";
import { REQUIRED_VARIABLES } from "@/lib/setup/values";

import { EnterSetupForm, SetupForm } from "./setup-forms";

export const metadata: Metadata = { title: "Set up" };
// Creating the tables in a far-away database takes a while.
export const maxDuration = 300;

const Code = ({ children }: { children: ReactNode }) => <code className="font-mono text-label text-ink">{children}</code>;

function Frame({ title, lead, children }: { title: string; lead: ReactNode; children?: ReactNode }) {
  return (
    <div className="min-h-screen bg-surface">
      <main id="main" className="mx-auto flex max-w-[640px] flex-col gap-8 px-4 py-10 sm:px-8">
        <div className="flex items-center gap-3">
          <BrandMark className="size-8" />
          <span className="font-serif text-[22px] font-medium">Dossier Air</span>
        </div>
        <div className="flex flex-col gap-2">
          <h1 className="font-serif text-[34px] leading-tight font-medium tracking-[-0.01em]">{title}</h1>
          <div className="text-[15px] leading-relaxed text-pretty text-muted">{lead}</div>
        </div>
        {children}
      </main>
    </div>
  );
}

/**
 * Onboarding for a new deployment: the temporary password from the deploy page,
 * then a database and the sign-in password. The proxy sends every address here
 * until it's done. Shows nothing private, and what's missing when it can't go on.
 */
export default async function SetupPage() {
  const status = await setupStatus();
  if (status === "ready") redirect("/");

  if (status === "preview") {
    return (
      <Frame
        title="This is a preview"
        lead={
          <>
            Previews don&apos;t use your site&apos;s data, so there&apos;s nothing to set up here. To try this one with data, set <Code>DOSSIER_PASSWORD</Code>, <Code>DOSSIER_SECRET</Code> and <Code>DATABASE_URL</Code> for the Preview environment in your Vercel project, with a database made for it, then redeploy.
          </>
        }
      />
    );
  }
  if (status === "storage-error") {
    return <Frame title="Can't reach the file storage" lead="Dossier Air keeps its setup in this project's Blob store, which isn't answering. Reload the page in a minute. If it goes on, check the store under Storage in your Vercel project." />;
  }
  if (status === "missing-variables") {
    const missing = REQUIRED_VARIABLES.filter((name) => !process.env[name]?.trim());
    return process.env.DOSSIER_PASSWORD?.trim() ? (
      <Frame
        title="Some settings are missing"
        lead={
          <>
            Add {missing.map((name, index) => <span key={name}>{index > 0 && " and "}<Code>{name}</Code></span>)} to your Vercel project&apos;s environment variables, then redeploy.
          </>
        }
      />
    ) : (
      <Frame title="File storage is missing" lead="Dossier Air needs a private Blob store. In your Vercel project, open Storage, create a Blob store with private access, connect it to this project, then redeploy." />
    );
  }

  const password = setupPassword();
  if (!password.ok) {
    return (
      <Frame
        title={password.problem === "missing" ? "Set a temporary password" : "Your temporary password is too short"}
        lead={
          <>
            In your Vercel project&apos;s environment variables, set <Code>SETUP_PASSWORD</Code> to at least {SETUP_PASSWORD_MIN_LENGTH} characters, then redeploy. It keeps everyone else out until you&apos;ve finished setting up.
          </>
        }
      />
    );
  }

  if (!(await setupIsOpen())) {
    return (
      <Frame title="Let's set up Dossier Air" lead={<>Enter the temporary password you chose on Vercel&apos;s deploy page (<Code>SETUP_PASSWORD</Code>). You&apos;ll only need it this once.</>}>
        <EnterSetupForm />
      </Frame>
    );
  }
  return (
    <Frame title="Two things and you're in" lead="Connect the database your data will live in, then choose a password to sign in with.">
      <SetupForm hasDatabase={Boolean(process.env.DATABASE_URL?.trim())} />
    </Frame>
  );
}
