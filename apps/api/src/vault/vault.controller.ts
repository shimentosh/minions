import type { VaultKeys } from "@minions/core";
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Module,
  Patch,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsString, IsUUID, Length, ValidateNested } from "class-validator";
import type { Request, Response } from "express";
import { ActivityService } from "../activity/activity.service";
import { AuthKeyDto, DeviceDto } from "../auth/auth.dto";
import { AuthService } from "../auth/auth.service";
import {
  Auth,
  type AuthContext,
  Client,
  type ClientInfo,
  DEVICE_COOKIE,
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
} from "../common/auth-context";
import { VaultUnlockedGuard } from "../common/guards";
import { PrismaService } from "../common/prisma.service";
import { hmac, newToken } from "../common/server-crypto";
import { loadConfig } from "../config";
import { SessionsService } from "../sessions/sessions.service";
import { backupSnapshot } from "./backup-snapshot";

class VaultNameDto {
  @IsString() @Length(1, 80) name!: string;
}

class ExistingDto {
  @IsArray() @ArrayMaxSize(5000) @IsUUID(4, { each: true }) itemIds!: string[];
  @IsArray() @ArrayMaxSize(5000) @IsUUID(4, { each: true }) noteIds!: string[];
}

class ExtensionLinkDto {
  @ValidateNested() @Type(() => DeviceDto) device!: DeviceDto;
}

@Injectable()
export class VaultService {
  constructor(
    readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly activity: ActivityService,
  ) {}

  async keys(ctx: Pick<AuthContext, "userId" | "vaultId">): Promise<VaultKeys> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: ctx.userId } });
    const vault = await this.prisma.vault.findFirstOrThrow({
      where: { id: ctx.vaultId, userId: ctx.userId },
    });
    return {
      userId: user.id,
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
      pendingProtectedVaultKey: vault.pendingProtectedKey,
      publicKey: user.publicKey,
      protectedPrivateKey: user.protectedPrivateKey,
      emailRecoveryNeeded: user.emailRecovery && !user.recoveryKeyEnc,
    };
  }

  async unlock(ctx: AuthContext, authKey: string) {
    try {
      await this.auth.verifyAuthKey(ctx, authKey);
    } catch (e) {
      await this.activity.log(ctx, "vault.unlock_failed");
      throw e;
    }
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: ctx.userId },
      select: { autoLockMinutes: true },
    });
    const until = new Date(Date.now() + Math.max(user.autoLockMinutes, 1) * 60_000);
    await this.prisma.session.update({
      where: { id: ctx.sessionId },
      data: { vaultUnlockedUntil: until },
    });
    await this.activity.log(ctx, "vault.unlocked");
    return { vaultUnlockedUntil: until.toISOString(), keys: await this.keys(ctx) };
  }

  async lock(ctx: AuthContext) {
    await this.prisma.session.update({
      where: { id: ctx.sessionId },
      data: { vaultUnlockedUntil: null },
    });
    await this.activity.log(ctx, "vault.locked");
  }

  /**
   * "Sign in with the Minions app": the web app, already signed in (with its
   * second factor) and unlocked, opens a session for the browser extension
   * beside it. The extension gets its own revocable session on its own device;
   * the vault key reaches it from the web app on this machine, never from here.
   */
  async linkExtension(ctx: AuthContext, device: DeviceDto, client: ClientInfo) {
    // The web app's cookie session only: a bearer token (an extension's or the
    // desktop app's) cannot mint more sessions for itself.
    if (ctx.bearer) throw new ForbiddenException("Only the web app can connect the extension");
    if (device.kind !== "extension") throw new BadRequestException("Not an extension");
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: ctx.userId },
      select: { autoLockMinutes: true },
    });
    const linked = await this.sessions.upsertDevice(ctx.userId, device, client);
    const { token, id } = await this.sessions.create(
      ctx.userId,
      linked.id,
      "ACTIVE",
      client,
      user.autoLockMinutes,
    );
    await this.activity.log(ctx, "device.linked", {
      metadata: { deviceName: linked.name, sessionId: id },
    });
    return { token };
  }

  /**
   * "Stay open on this device": the browser keeps its keys encrypted under
   * this value, which it must ask for each time it starts. It exists only for
   * this session (unlocked and not revoked), this vault key and this browser's
   * device cookie, so a copy of what the browser stored opens nothing without
   * all three. Nothing is stored here, and the keys themselves never arrive.
   */
  async deviceKey(ctx: AuthContext, deviceCookie: string) {
    const vault = await this.prisma.vault.findUniqueOrThrow({
      where: { id: ctx.vaultId },
      select: { protectedKey: true },
    });
    const context = ["device-key:v1", ctx.sessionId, deviceCookie, vault.protectedKey].join(":");
    return { key: hmac(loadConfig().serverEncryptionKey, context).toString("base64") };
  }

  async autoLock(ctx: AuthContext) {
    return this.prisma.user.findUniqueOrThrow({
      where: { id: ctx.userId },
      select: { autoLockMinutes: true },
    });
  }

  /** Revokes every session of the account, this one included. */
  async emergencyLock(ctx: AuthContext) {
    const count = await this.sessions.revokeAll(ctx, true);
    await this.activity.securityEvent(ctx, "emergency_lock", "critical", { count });
    return { revokedSessions: count };
  }

  /**
   * Before the web app writes every 2FA secret out in the clear: the master
   * password again, and a line in the activity log. The secrets themselves
   * are decrypted on the device and never come here.
   */
  async authorizeTotpExport(ctx: AuthContext, authKey: string) {
    await this.auth.verifyAuthKey(ctx, authKey);
    const count = await this.prisma.vaultItemField.count({
      where: { key: "totp", item: { vaultId: ctx.vaultId, deletedAt: null } },
    });
    await this.activity.log(ctx, "vault.totp_exported", { metadata: { count } });
  }

  /** The encrypted backup as one JSON download (without page files). */
  async exportEncrypted(ctx: AuthContext) {
    const backup = await backupSnapshot(this.prisma, ctx.vaultId, await this.keys(ctx));
    await this.activity.log(ctx, "vault.exported", {
      metadata: { count: backup.items.length, kind: "encrypted" },
    });
    return backup;
  }
}

@Controller("vault")
export class VaultController {
  constructor(private readonly vault: VaultService) {}

  /**
   * The KDF parameters needed to unlock. That is all a locked session gets:
   * the wrapped keys come back from a successful unlock, so a stolen session
   * token alone yields nothing to attack the master password with offline.
   */
  @Get("kdf")
  async kdf(@Auth() auth: AuthContext) {
    const { kdf } = await this.vault.keys(auth);
    return { kdf };
  }

  @UseGuards(VaultUnlockedGuard)
  @Get("keys")
  keys(@Auth() auth: AuthContext) {
    return this.vault.keys(auth);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post("unlock")
  @HttpCode(200)
  unlock(@Auth() auth: AuthContext, @Body() dto: AuthKeyDto) {
    return this.vault.unlock(auth, dto.authKey);
  }

  /**
   * Sent while the user is active, to slide the unlock window (the guard does
   * the sliding). Answers with the auto-lock setting, so the extension follows
   * a change made in the app.
   */
  @UseGuards(VaultUnlockedGuard)
  @Post("heartbeat")
  @HttpCode(200)
  heartbeat(@Auth() auth: AuthContext) {
    return this.vault.autoLock(auth);
  }

  @UseGuards(VaultUnlockedGuard)
  @Post("device-key")
  @HttpCode(200)
  deviceKey(
    @Auth() auth: AuthContext,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const sent = req.cookies?.[DEVICE_COOKIE] as unknown;
    const cookie = typeof sent === "string" && /^[\w-]{43}$/.test(sent) ? sent : newToken();
    // Set again each time, so it lasts as long as the browser is in use.
    res.cookie(DEVICE_COOKIE, cookie, { ...SESSION_COOKIE_OPTIONS, maxAge: 400 * 86_400_000 });
    return this.vault.deviceKey(auth, cookie);
  }

  @Post("lock")
  @HttpCode(204)
  async lock(@Auth() auth: AuthContext) {
    await this.vault.lock(auth);
  }

  /** Renames the personal vault (what the workspace switcher shows). Not secret. */
  @Patch("name")
  @HttpCode(204)
  async rename(@Auth() auth: AuthContext, @Body() dto: VaultNameDto) {
    const name = dto.name.trim();
    if (!name) throw new BadRequestException("Name is required");
    await this.vault.prisma.vault.updateMany({
      where: { id: auth.vaultId, userId: auth.userId },
      data: { name },
    });
  }

  @UseGuards(VaultUnlockedGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post("extension-link")
  @HttpCode(200)
  linkExtension(
    @Auth() auth: AuthContext,
    @Body() dto: ExtensionLinkDto,
    @Client() client: ClientInfo,
  ) {
    return this.vault.linkExtension(auth, dto.device, client);
  }

  @Post("emergency-lock")
  @HttpCode(200)
  async emergencyLock(@Auth() auth: AuthContext, @Res({ passthrough: true }) res: Response) {
    const result = await this.vault.emergencyLock(auth);
    res.clearCookie(SESSION_COOKIE, SESSION_COOKIE_OPTIONS);
    return result;
  }

  /** Which of these ids are already in this vault (restoring a backup skips them). */
  @UseGuards(VaultUnlockedGuard)
  @Post("existing")
  @HttpCode(200)
  async existing(@Auth() auth: AuthContext, @Body() dto: ExistingDto) {
    const [items, notes] = await Promise.all([
      this.vault.prisma.vaultItem.findMany({
        where: { vaultId: auth.vaultId, id: { in: dto.itemIds } },
        select: { id: true },
      }),
      this.vault.prisma.note.findMany({
        where: { vaultId: auth.vaultId, id: { in: dto.noteIds } },
        select: { id: true },
      }),
    ]);
    return { itemIds: items.map((i) => i.id), noteIds: notes.map((n) => n.id) };
  }

  @UseGuards(VaultUnlockedGuard)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post("totp-export")
  @HttpCode(204)
  async totpExport(@Auth() auth: AuthContext, @Body() dto: AuthKeyDto) {
    await this.vault.authorizeTotpExport(auth, dto.authKey);
  }

  @UseGuards(VaultUnlockedGuard)
  @Get("export")
  exportEncrypted(@Auth() auth: AuthContext) {
    return this.vault.exportEncrypted(auth);
  }
}

@Module({ controllers: [VaultController], providers: [VaultService] })
export class VaultModule {}
