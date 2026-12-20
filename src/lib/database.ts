import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";

// Dossier Air keeps its data in PostgreSQL alone (ADR-0004). DATABASE_URL is
// validated as a PostgreSQL connection string in src/lib/env.ts.

/** A client for the PostgreSQL database at `url`. */
export function createPrismaClient(url: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
}
