-- CreateEnum
CREATE TYPE "PortfolioEntryKind" AS ENUM ('EXPERIENCE', 'PROJECT', 'EDUCATION', 'ACHIEVEMENT', 'TECHNOLOGY');

-- CreateTable
CREATE TABLE "PortfolioEntry" (
    "id" TEXT NOT NULL,
    "profileId" TEXT NOT NULL,
    "kind" "PortfolioEntryKind" NOT NULL,
    "path" TEXT NOT NULL,
    "entryId" TEXT NOT NULL,
    "meta" JSONB NOT NULL DEFAULT '{}',
    "sha" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PortfolioEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PortfolioEntry_profileId_idx" ON "PortfolioEntry"("profileId");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioEntry_profileId_path_key" ON "PortfolioEntry"("profileId", "path");

-- CreateIndex
CREATE UNIQUE INDEX "PortfolioEntry_profileId_kind_entryId_key" ON "PortfolioEntry"("profileId", "kind", "entryId");

-- AddForeignKey
ALTER TABLE "PortfolioEntry" ADD CONSTRAINT "PortfolioEntry_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
