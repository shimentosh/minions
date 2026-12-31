import type { VaultItemSummary } from "./api-types";
import {
  findProviderByHost,
  findProviderByName,
  findProviderInText,
  nameFromHost,
  type ProviderDef,
} from "./providers";
import { hostInText, mainDomain, normalizeHost, publicSite, registrableDomain } from "./url";

/**
 * Groups vault items by the platform they belong to, from safe metadata only:
 * every Figma account under Figma; Gmail, YouTube and Google Cloud under Google.
 */

export interface Platform {
  /** Stable id: "site:figma.com", or "name:city bank" when no site is known. */
  key: string;
  name: string;
}

type PlatformItem = Pick<VaultItemSummary, "type" | "name" | "host" | "provider">;

export interface PlatformGroup<T> {
  /** Null: items that belong to no platform (Wi-Fi codes, .env files, notes). */
  platform: Platform | null;
  items: T[];
}

/** Types whose name says which service they are for when nothing else does. */
const NAMED_AFTER_SERVICE = new Set([
  "LOGIN",
  "API_KEY",
  "TOTP",
  "RECOVERY_CODE",
  "SSH_KEY",
  "CLOUD",
]);

/** Short links and country sites of a platform, only for grouping: filling a login never uses these. */
const SAME_PLATFORM: Record<string, string> = {
  "fb.com": "facebook.com",
  "fb.me": "facebook.com",
  "instagr.am": "instagram.com",
  "ig.me": "instagram.com",
  "youtu.be": "youtube.com",
  "t.co": "x.com",
  "lnkd.in": "linkedin.com",
  "wa.me": "whatsapp.com",
  "t.me": "telegram.org",
  "telegram.me": "telegram.org",
  "goo.gl": "google.com",
  "notion.site": "notion.so",
  "discord.gg": "discord.com",
  "discordapp.com": "discord.com",
  "githubusercontent.com": "github.com",
};

/** google.com.bd and amazon.co.jp: these two own their name under every country. */
const COUNTRY_SITE = /^(google|amazon)\.(?:(?:com|co)\.)?[a-z]{2}$/;

function platformHost(host: string): string {
  const domain = registrableDomain(host);
  if (!domain) return host;
  const country = COUNTRY_SITE.exec(domain);
  return SAME_PLATFORM[domain] ?? (country ? `${country[1]}.com` : host);
}

const slug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

function fromProvider(p: ProviderDef): Platform {
  // Its hosts are under amazon.com, but it is not where you shop.
  if (p.name === "AWS") return { key: "site:aws.amazon.com", name: "AWS" };
  const domain = mainDomain(p.hosts[0]!) ?? p.hosts[0]!;
  return { key: `site:${domain}`, name: nameFromHost(domain) ?? p.name };
}

function fromHost(saved: string | null): Platform | null {
  // Saved hosts are already bare ("instagram.com" for https://www.instagram.com/me);
  // anything else is read the same way.
  const clean = normalizeHost(saved);
  if (!clean) return null;
  const host = platformHost(clean);
  const known = findProviderByHost(host);
  if (known) return fromProvider(known);
  const domain = mainDomain(host) ?? host;
  return { key: `site:${domain}`, name: nameFromHost(domain) ?? domain };
}

function fromName(name: string | null): Platform | null {
  // "www.instagram.com" or "https://instagram.com" typed as the name.
  const host = name ? hostInText(name) : null;
  if (host) return fromHost(host);
  const id = name ? slug(name) : "";
  return id ? { key: `name:${id}`, name: name!.trim() } : null;
}

/** The platform an item belongs to, or null when it is not about one. */
export function platformOf(item: PlatformItem): Platform | null {
  // A login is for its site. Anything else can point at a machine or an
  // endpoint of your own, so who provides it says more than its host.
  if (item.type === "LOGIN") {
    const site = fromHost(item.host);
    if (site) return site;
  }
  if (item.provider) {
    const known = findProviderByName(item.provider) ?? findProviderInText(item.provider);
    return known ? fromProvider(known) : fromName(item.provider);
  }
  if (item.host) return fromHost(item.host);
  if (!NAMED_AFTER_SERVICE.has(item.type)) return null;
  const site = hostInText(item.name);
  if (site) return fromHost(site);
  const known = findProviderInText(item.name);
  if (known) return fromProvider(known);
  return item.type === "LOGIN" ? fromName(item.name) : null;
}

/** The website of a platform, for its icon. Null when none is known or it is not public. */
export function platformSite(platform: Platform): string | null {
  const domain = platform.key.startsWith("site:") ? platform.key.slice(5) : "";
  return publicSite(domain) ? domain : null;
}

/**
 * Items by platform, in the order each platform first appears, so the list's
 * own sorting carries over. Items without a platform come last.
 */
export function groupByPlatform<T extends PlatformItem>(items: readonly T[]): PlatformGroup<T>[] {
  const found = items.map((item) => ({ item, platform: platformOf(item) }));

  // "BRAC Bank" on a card and a login at bracbank.com are the same platform,
  // as long as only one saved site could be meant.
  const sites = new Map<string, Platform | null>();
  for (const { platform } of found) {
    if (!platform?.key.startsWith("site:")) continue;
    const domain = platform.key.slice(5);
    if (registrableDomain(domain) !== domain) continue;
    const label = slug(domain.split(".")[0]!);
    const seen = sites.get(label);
    sites.set(label, seen === undefined || seen?.key === platform.key ? platform : null);
  }

  const groups = new Map<string, PlatformGroup<T>>();
  const rest: T[] = [];
  for (const { item, platform: own } of found) {
    if (!own) {
      rest.push(item);
      continue;
    }
    const site = own.key.startsWith("name:") ? sites.get(own.key.slice(5)) : undefined;
    const platform = site ?? own;
    const group = groups.get(platform.key);
    if (!group)
      groups.set(platform.key, { platform: { ...platform, name: own.name }, items: [item] });
    else {
      group.items.push(item);
      // "BRAC Bank" as someone wrote it reads better than "Bracbank" from the address.
      if (site) group.platform = { ...platform, name: own.name };
    }
  }
  const out = [...groups.values()];
  if (rest.length) out.push({ platform: null, items: rest });
  return out;
}
