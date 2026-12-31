import { publicSite, type SiteIcons } from "@minions/core";
import {
  Body,
  Controller,
  HttpCode,
  Injectable,
  Logger,
  Module,
  Post,
  UseGuards,
} from "@nestjs/common";
import { ArrayMaxSize, IsArray, IsString, MaxLength } from "class-validator";
import { Auth, type AuthContext } from "../common/auth-context";
import { VaultUnlockedGuard } from "../common/guards";
import { PrismaService } from "../common/prisma.service";
import { loadConfig } from "../config";
import { findIcon } from "./icon-fetch";

const DAY = 86_400_000;
const REFRESH_AFTER = 30 * DAY;
/** A site without an icon, or down at the time. */
const RETRY_AFTER = 3 * DAY;
/** Not asked for in this long: its items are gone. */
const FORGET_AFTER = 90 * DAY;
const AT_ONCE = 8;
const MAX_WAITING = 2000;

/**
 * Website icons for the vault, fetched once from each site and kept in the
 * database. The site sees this server, never the person or their address, and
 * no icon service is told what is in the vault. Kept per account: a shared
 * copy would let one account find out what others have saved.
 */
@Injectable()
export class SiteIconsService {
  private readonly logger = new Logger("SiteIcons");
  /** Replaced in tests. */
  find = findIcon;
  private readonly waiting = new Map<string, { userId: string; domain: string }>();
  private readonly running = new Set<string>();

  constructor(private readonly prisma: PrismaService) {}

  /** What is stored, at once; `pending` ones are being fetched, so ask again shortly. */
  async icons(userId: string, asked: string[]): Promise<SiteIcons> {
    const out: SiteIcons = { icons: {}, pending: [] };
    if (!loadConfig().siteIcons) return out;
    const domains = [...new Set(asked)].filter((d) => publicSite(d));
    const rows = await this.prisma.siteIcon.findMany({
      where: { userId, domain: { in: domains } },
    });
    const stored = new Map(rows.map((r) => [r.domain, r]));
    for (const domain of domains) {
      const row = stored.get(domain);
      if (row?.data && row.mime)
        out.icons[domain] = `data:${row.mime};base64,${Buffer.from(row.data).toString("base64")}`;
      const age = row ? Date.now() - row.fetchedAt.getTime() : Number.POSITIVE_INFINITY;
      if (age < (row?.data ? REFRESH_AFTER : RETRY_AFTER)) continue;
      const queued = this.enqueue(userId, domain);
      // An old icon is fine to show while a new one is fetched.
      if (queued && !row) out.pending.push(domain);
    }
    this.next();
    return out;
  }

  private enqueue(userId: string, domain: string): boolean {
    const id = `${userId} ${domain}`;
    if (this.running.has(id) || this.waiting.has(id)) return true;
    if (this.waiting.size >= MAX_WAITING) return false;
    this.waiting.set(id, { userId, domain });
    return true;
  }

  private next() {
    for (const [id, job] of this.waiting) {
      if (this.running.size >= AT_ONCE) return;
      this.waiting.delete(id);
      this.running.add(id);
      void this.fetch(job.userId, job.domain)
        // The account may be gone by now. Never log the site.
        .catch((e) =>
          this.logger.warn(`An icon was not saved: ${e instanceof Error ? e.name : ""}`),
        )
        .finally(() => {
          this.running.delete(id);
          this.next();
        });
    }
  }

  private async fetch(userId: string, domain: string) {
    const icon = await this.find(domain).catch(() => null);
    const now = { fetchedAt: new Date() };
    const found = icon ? { mime: icon.mime, data: new Uint8Array(icon.data) } : {};
    await this.prisma.siteIcon.upsert({
      where: { userId_domain: { userId, domain } },
      create: { userId, domain, ...found, ...now },
      // A site that is down today keeps the icon it had.
      update: { ...found, ...now },
    });
    await this.prisma.siteIcon.deleteMany({
      where: { userId, fetchedAt: { lt: new Date(Date.now() - FORGET_AFTER) } },
    });
  }
}

class SiteIconsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  domains!: string[];
}

@UseGuards(VaultUnlockedGuard)
@Controller("site-icons")
export class SiteIconsController {
  constructor(private readonly service: SiteIconsService) {}

  // In the body, not the address: request logs should not list someone's sites.
  @Post()
  @HttpCode(200)
  icons(@Auth() a: AuthContext, @Body() dto: SiteIconsDto) {
    return this.service.icons(a.userId, dto.domains);
  }
}

@Module({ controllers: [SiteIconsController], providers: [SiteIconsService] })
export class SiteIconsModule {}
