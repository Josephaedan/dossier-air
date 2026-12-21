// The database URL that migrations and the seed use (prisma7.config.ts). A
// pooled URL can't run every migration, so the direct one is preferred:
// DIRECT_URL, then Neon's DATABASE_URL_UNPOOLED, then DATABASE_URL.

export function migrationDatabaseUrl(env: Record<string, string | undefined>): string | undefined {
  return env.DIRECT_URL || env.DATABASE_URL_UNPOOLED || env.DATABASE_URL || undefined;
}
