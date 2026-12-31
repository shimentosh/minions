import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CloudBackupFile, CloudBackupStatus } from "@minions/core";
import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
  Post,
  Put,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { IsString, Length } from "class-validator";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";
import { ActivityService } from "../activity/activity.service";
import { Auth, type AuthContext } from "../common/auth-context";
import { VaultUnlockedGuard } from "../common/guards";
import { PrismaService } from "../common/prisma.service";
import { serverDecrypt, serverEncrypt } from "../common/server-crypto";
import { type BackupTarget, loadConfig } from "../config";
import { Mailer } from "../mail/mailer";
import { backupSnapshot } from "../vault/backup-snapshot";
import { Bucket, BucketError } from "./bucket";

const HOUR = 3_600_000;
const EVERY = 7 * 24 * HOUR;
/** After a failure, and against two API instances doing the same backup. */
const RETRY_AFTER = 6 * HOUR;
/** Weekly backups kept per account; about three months. */
const KEEP = 12;
/** Zip offsets are 32-bit, and one upload has to stay reasonable. */
const MAX_FILE_BYTES = 2 * 1024 ** 3;

const BACKUP_NAME = /^minions-backup-(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z\.zip$/;

const secretContext = (userId: string) => `backup-bucket:${userId}`;

/**
 * The R2 address for what someone pasted: an account ID, or the S3 API address
 * with or without the bucket. Only Cloudflare's: this server connects to it.
 */
export function r2Endpoint(input: string): string | null {
  const value = input.trim();
  if (/^[0-9a-f]{32}$/i.test(value))
    return `https://${value.toLowerCase()}.r2.cloudflarestorage.com`;
  const m =
    /^(?:https:\/\/)?([0-9a-f]{32}(?:\.(?:eu|fedramp))?\.r2\.cloudflarestorage\.com)(?:\/.*)?$/i.exec(
      value,
    );
  if (m) return `https://${m[1]!.toLowerCase()}`;
  // The stand-in bucket of the tests.
  if (loadConfig().env === "test" && /^http:\/\/127\.0\.0\.1:\d+$/.test(value)) return value;
  return null;
}

/** A failure whose message is fit to show the owner. */
class BackupProblem extends Error {}

/**
 * Weekly backups to a bucket outside this server, so losing the server does
 * not lose the vaults: the bucket the account connected in Settings, else the
 * server's own (BACKUP_R2_*). Each is a zip the web app restores with the master
 * password (Settings > Backup): the same end-to-end encrypted export as the
 * download, plus the encrypted page files. The server cannot read the secrets
 * in it, so neither can whoever holds the bucket.
 */
@Injectable()
export class CloudBackupService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("CloudBackup");
  private readonly running = new Set<string>();
  private timers: NodeJS.Timeout[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly mailer: Mailer,
    private readonly activity: ActivityService,
  ) {}

  onModuleInit() {
    const cfg = loadConfig();
    if (cfg.cloudBackup.missing.length)
      this.logger.warn(`Cloud backups are off: set ${cfg.cloudBackup.missing.join(", ")}`);
    if (cfg.env === "test") return;
    const run = () =>
      void this.runDue().catch((e) =>
        this.logger.error(`Backup run failed: ${e instanceof Error ? e.name : "error"}`),
      );
    // Hourly, against the last success in the database: restarts and deploys never skip a week.
    this.timers = [setTimeout(run, 60_000), setInterval(run, HOUR)];
    for (const t of this.timers) t.unref();
  }

  onModuleDestroy() {
    for (const t of this.timers) clearTimeout(t);
  }

  async status(userId: string): Promise<CloudBackupStatus> {
    const [row, own] = await Promise.all([
      this.prisma.cloudBackup.findUnique({ where: { userId } }),
      this.prisma.backupBucket.findUnique({
        where: { userId },
        select: { endpoint: true, bucket: true, accessKeyId: true },
      }),
    ]);
    const automatic = !!own || this.serverRunsWeekly();
    const due = Math.max(
      row?.lastSuccessAt ? row.lastSuccessAt.getTime() + EVERY : 0,
      row?.lastAttemptAt ? row.lastAttemptAt.getTime() + RETRY_AFTER : 0,
    );
    return {
      configured: !!own || !!loadConfig().cloudBackup.target,
      own,
      automatic,
      nextAt: automatic && due > Date.now() ? new Date(due).toISOString() : null,
      keep: KEEP,
      running: this.running.has(userId),
      lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
      lastSize: row?.lastSize == null ? null : Number(row.lastSize),
      lastKey: row?.lastKey ?? null,
      lastError: row?.lastError ?? null,
    };
  }

  /**
   * The server's bucket is for everyone, except in development: that database
   * is full of test accounts. A bucket someone connected always runs.
   */
  private serverRunsWeekly() {
    const cfg = loadConfig();
    return !!cfg.cloudBackup.target && cfg.env !== "development";
  }

  private async target(userId: string): Promise<BackupTarget | null> {
    const own = await this.prisma.backupBucket.findUnique({ where: { userId } });
    if (!own) return loadConfig().cloudBackup.target;
    try {
      const secretAccessKey = serverDecrypt(own.secretEnc, secretContext(userId));
      const { endpoint, bucket, accessKeyId } = own;
      return { endpoint, bucket, accessKeyId, secretAccessKey };
    } catch {
      throw new BackupProblem("The saved R2 key can no longer be read. Connect the bucket again.");
    }
  }

  /** Saves the account's own bucket once it is proven to work, and makes the first backup. */
  async connect(a: AuthContext, target: BackupTarget) {
    try {
      await new Bucket(target).check();
    } catch (e) {
      throw new BadRequestException(
        e instanceof BucketError ? e.message : "The bucket could not be checked.",
      );
    }
    const { userId } = a;
    const { secretAccessKey, ...rest } = target;
    const data = { ...rest, secretEnc: serverEncrypt(secretAccessKey, secretContext(userId)) };
    await this.prisma.$transaction([
      this.prisma.backupBucket.upsert({
        where: { userId },
        create: { userId, ...data },
        update: data,
      }),
      // What the last bucket holds says nothing about this one.
      this.prisma.cloudBackup.deleteMany({ where: { userId } }),
    ]);
    await this.activity.log(a, "backup.connected", { metadata: { to: target.bucket } });
    void this.backUp(userId);
  }

  /** Forgets the bucket and its key. The backups in it stay. */
  async disconnect(a: AuthContext) {
    const { userId } = a;
    const [gone] = await this.prisma.$transaction([
      this.prisma.backupBucket.deleteMany({ where: { userId } }),
      this.prisma.cloudBackup.deleteMany({ where: { userId } }),
    ]);
    if (gone.count) await this.activity.log(a, "backup.disconnected");
  }

  /** The account's backups that are in the bucket now, newest first. */
  async files(userId: string): Promise<CloudBackupFile[]> {
    try {
      const target = await this.target(userId);
      if (!target) return [];
      const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
      return (await this.own(new Bucket(target), `backups/${user.email}/`)).reverse();
    } catch (e) {
      if (e instanceof BucketError || e instanceof BackupProblem)
        throw new BadGatewayException(e.message);
      throw e;
    }
  }

  /** Starts a backup now; its result shows up in `status`. */
  async start(userId: string) {
    const own = await this.prisma.backupBucket.count({ where: { userId } });
    if (!own && !loadConfig().cloudBackup.target)
      throw new ServiceUnavailableException("Connect a bucket first");
    void this.backUp(userId);
  }

  /** Backs up every account whose last backup is a week old. Vaults with nothing in them are left out. */
  async runDue(now = new Date()) {
    const due = await this.prisma.user.findMany({
      where: {
        ...(this.serverRunsWeekly() ? {} : { backupBucket: { isNot: null } }),
        vaults: {
          some: { OR: [{ items: { some: {} } }, { notes: { some: {} } }, { pages: { some: {} } }] },
        },
        OR: [
          { cloudBackup: null },
          {
            cloudBackup: {
              AND: [
                {
                  OR: [
                    { lastSuccessAt: null },
                    { lastSuccessAt: { lte: new Date(now.getTime() - EVERY) } },
                  ],
                },
                {
                  OR: [
                    { lastAttemptAt: null },
                    { lastAttemptAt: { lte: new Date(now.getTime() - RETRY_AFTER) } },
                  ],
                },
              ],
            },
          },
        ],
      },
      select: { id: true },
    });
    for (const { id } of due) if (await this.claim(id, now)) await this.backUp(id);
  }

  /** With several API instances, only one gets to make this week's backup. */
  private async claim(userId: string, now: Date): Promise<boolean> {
    await this.prisma.cloudBackup.createMany({ data: [{ userId }], skipDuplicates: true });
    const r = await this.prisma.cloudBackup.updateMany({
      where: {
        userId,
        OR: [
          { lastAttemptAt: null },
          { lastAttemptAt: { lte: new Date(now.getTime() - RETRY_AFTER) } },
        ],
      },
      data: { lastAttemptAt: now },
    });
    return r.count === 1;
  }

  /** Never throws: the outcome is recorded, and a new failure is mailed to the owner. */
  async backUp(userId: string): Promise<void> {
    if (this.running.has(userId)) return;
    this.running.add(userId);
    try {
      const { key, size } = await this.upload(userId);
      const done = {
        lastAttemptAt: new Date(),
        lastSuccessAt: new Date(),
        lastKey: key,
        lastSize: size,
        lastError: null,
      };
      await this.prisma.cloudBackup.upsert({
        where: { userId },
        create: { userId, ...done },
        update: done,
      });
      this.logger.log(`Backed up one account (${size} bytes)`);
    } catch (e) {
      const known = e instanceof BucketError || e instanceof BackupProblem;
      this.logger.error(
        `A backup failed: ${known ? e.message : e instanceof Error ? e.name : "error"}`,
      );
      await this.failed(userId, known ? e.message : "Something went wrong on the server.").catch(
        () => undefined,
      );
    } finally {
      this.running.delete(userId);
    }
  }

  private async failed(userId: string, message: string) {
    const before = await this.prisma.cloudBackup.findUnique({
      where: { userId },
      include: { user: { select: { email: true } } },
    });
    const now = { lastAttemptAt: new Date(), lastError: message };
    await this.prisma.cloudBackup.upsert({
      where: { userId },
      create: { userId, ...now },
      update: now,
    });
    // Once per streak of failures, and only for the automatic ones: by hand, the page says so.
    if (!before || before.lastError || loadConfig().env === "development") return;
    await this.mailer.send({
      to: before.user.email,
      subject: "Your Minions backup did not run",
      text: `The weekly backup of your vault failed:\n\n${message}\n\nIt is tried again every few hours. Your vault itself is fine, and earlier backups are kept. You can also download a backup in Settings > Backup.\n\n${loadConfig().mail.publicWebUrl}/settings?tab=data`,
    });
  }

  private async upload(userId: string): Promise<{ key: string; size: number }> {
    const target = await this.target(userId);
    if (!target) throw new BackupProblem("No bucket is connected.");
    const bucket = new Bucket(target);
    const { email, backup } = await this.snapshot(userId);

    const dir = await mkdtemp(join(tmpdir(), "minions-backup-"));
    try {
      const path = join(dir, "backup.zip");
      const sha256 = await this.writeZip(path, backup);
      const body = await openAsBlob(path);
      // By email, so the owner finds it in the bucket when this server is gone.
      const prefix = `backups/${email}/`;
      const stamp = new Date().toISOString().replace(/\.\d+/, "").replace(/:/g, "");
      const key = `${prefix}minions-backup-${stamp}.zip`;
      await bucket.put(key, body, sha256);
      await this.prune(bucket, prefix);
      return { key, size: body.size };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Everything as of one moment, so the backup never mixes two states of the vault. */
  private snapshot(userId: string) {
    return this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
        const vault = await tx.vault.findFirstOrThrow({ where: { userId } });
        // Half the vault is under each key then; a backup of that could not be opened.
        if (vault.pendingProtectedKey)
          throw new BackupProblem(
            "A vault key change is not finished. Finish it in Settings > Security, then back up again.",
          );
        const keys = {
          userId,
          vaultId: vault.id,
          kdf: {
            type: "argon2id",
            memory: user.kdfMemory,
            iterations: user.kdfIterations,
            parallelism: user.kdfParallelism,
            salt: user.kdfSalt,
          },
          protectedUserKey: user.protectedUserKey,
          protectedVaultKey: vault.protectedKey,
        };
        return { email: user.email, backup: await backupSnapshot(tx, vault.id, keys) };
      },
      { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 5 * 60_000 },
    );
  }

  /** backup.json, then files/<id> for each page file, one in memory at a time. Returns the SHA-256. */
  private async writeZip(
    path: string,
    backup: Awaited<ReturnType<typeof backupSnapshot>>,
  ): Promise<string> {
    if (backup.files.reduce((n, f) => n + f.size, 0) > MAX_FILE_BYTES)
      throw new BackupProblem(
        "The files in your pages are over 2 GB, too large for a cloud backup.",
      );
    const out = await open(path, "wx", 0o600);
    try {
      const hash = createHash("sha256");
      let ready: Uint8Array[] = [];
      let broken: Error | null = null;
      const zip = new Zip((err, chunk) => {
        if (err) broken = err;
        else ready.push(chunk);
      });
      const flush = async () => {
        if (broken) throw broken;
        for (const chunk of ready) {
          hash.update(chunk);
          await out.writeFile(chunk);
        }
        ready = [];
      };

      const json = new ZipDeflate("backup.json", { level: 6 });
      zip.add(json);
      const bytes = Buffer.from(JSON.stringify(backup));
      const step = 1024 * 1024;
      for (let i = 0; i < bytes.length; i += step) {
        json.push(bytes.subarray(i, i + step), i + step >= bytes.length);
        await flush();
      }
      for (const { id } of backup.files) {
        // Deleted since the snapshot: the restore reports it as missing.
        const file = await this.prisma.pageFile.findUnique({
          where: { id },
          select: { data: true },
        });
        if (!file) continue;
        const entry = new ZipPassThrough(`files/${id}`);
        zip.add(entry);
        entry.push(file.data, true);
        await flush();
      }
      zip.end();
      await flush();
      return hash.digest("hex");
    } finally {
      await out.close();
    }
  }

  /** Backups this service made under a prefix, oldest first. */
  private async own(bucket: Bucket, prefix: string): Promise<CloudBackupFile[]> {
    return (await bucket.list(prefix))
      .flatMap(({ key, size }) => {
        const m = key.startsWith(prefix) ? BACKUP_NAME.exec(key.slice(prefix.length)) : null;
        if (!m) return [];
        return [{ key, size, createdAt: `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z` }];
      })
      .sort((a, b) => (a.key < b.key ? -1 : 1));
  }

  /** Drops the oldest beyond KEEP. Only files this service named, and never a reason to fail. */
  private async prune(bucket: Bucket, prefix: string) {
    try {
      const own = await this.own(bucket, prefix);
      for (const { key } of own.slice(0, -KEEP)) await bucket.delete(key);
    } catch {
      this.logger.warn("Old backups could not be cleaned up");
    }
  }
}

class ConnectBucketDto {
  @IsString() @Length(1, 300) endpoint!: string;
  @IsString() @Length(3, 63) bucket!: string;
  @IsString() @Length(1, 200) accessKeyId!: string;
  @IsString() @Length(1, 200) secretAccessKey!: string;
}

@UseGuards(VaultUnlockedGuard)
@Controller("vault/cloud-backup")
export class CloudBackupController {
  constructor(private readonly backups: CloudBackupService) {}

  @Get() status(@Auth() a: AuthContext) {
    return this.backups.status(a.userId);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post()
  @HttpCode(202)
  async start(@Auth() a: AuthContext) {
    await this.backups.start(a.userId);
    return this.backups.status(a.userId);
  }

  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get("files")
  files(@Auth() a: AuthContext) {
    return this.backups.files(a.userId);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Put("bucket")
  async connect(@Auth() a: AuthContext, @Body() dto: ConnectBucketDto) {
    const endpoint = r2Endpoint(dto.endpoint);
    if (!endpoint)
      throw new BadRequestException(
        "That is not an R2 address. Paste the account ID, or https://<account id>.r2.cloudflarestorage.com",
      );
    const bucket = dto.bucket.trim();
    if (!/^[a-z0-9][a-z0-9-]+$/.test(bucket))
      throw new BadRequestException("That is not a bucket name");
    await this.backups.connect(a, {
      endpoint,
      bucket,
      accessKeyId: dto.accessKeyId.trim(),
      secretAccessKey: dto.secretAccessKey.trim(),
    });
    return this.backups.status(a.userId);
  }

  @Delete("bucket")
  async disconnect(@Auth() a: AuthContext) {
    await this.backups.disconnect(a);
    return this.backups.status(a.userId);
  }
}

@Module({ controllers: [CloudBackupController], providers: [CloudBackupService] })
export class CloudBackupModule {}
