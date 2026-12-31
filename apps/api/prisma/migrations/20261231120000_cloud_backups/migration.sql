-- CreateTable
CREATE TABLE "cloud_backups" (
    "userId" UUID NOT NULL,
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastKey" TEXT,
    "lastSize" BIGINT,
    "lastError" TEXT,

    CONSTRAINT "cloud_backups_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "cloud_backups" ADD CONSTRAINT "cloud_backups_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
