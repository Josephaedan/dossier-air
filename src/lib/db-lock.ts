import "server-only";

import type { Prisma } from "@/generated/prisma/client";

/**
 * Makes transactions that take the same key wait for each other (public PR
 * 61's job agent locks): a transaction-scoped advisory lock on PostgreSQL.
 */
export async function lockForTransaction(tx: Prisma.TransactionClient, key: number): Promise<void> {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(${key}::bigint)::text`;
}
