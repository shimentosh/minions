-- CreateTable
CREATE TABLE "backup_buckets" (
    "userId" UUID NOT NULL,
    "endpoint" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "accessKeyId" TEXT NOT NULL,
    "secretEnc" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backup_buckets_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "site_icons" (
    "userId" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "mime" TEXT,
    "data" BYTEA,
    "fetchedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "site_icons_pkey" PRIMARY KEY ("userId","domain")
);

-- AddForeignKey
ALTER TABLE "backup_buckets" ADD CONSTRAINT "backup_buckets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "site_icons" ADD CONSTRAINT "site_icons_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
