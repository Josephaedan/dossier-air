import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";

// Dossier Air keeps its data in PostgreSQL alone (ADR-0004). DATABASE_URL is
// validated as a PostgreSQL connection string in src/lib/env.ts.

/** A client for the PostgreSQL database at `url`, or at the address `url` finds out when the client first connects. */
export function createPrismaClient(url: string | (() => Promise<string>)): PrismaClient {
  if (typeof url === "string") return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  return new PrismaClient({
    adapter: {
      provider: "postgres",
      adapterName: "@prisma/adapter-pg",
      connect: async () => new PrismaPg({ connectionString: await url() }).connect(),
    },
  });
}
