-- CreateTable
CREATE TABLE "VisitorRateLimit" (
    "ipHash" TEXT NOT NULL,
    "hits" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VisitorRateLimit_pkey" PRIMARY KEY ("ipHash")
);

-- CreateIndex
CREATE INDEX "VisitorRateLimit_updatedAt_idx" ON "VisitorRateLimit"("updatedAt");
