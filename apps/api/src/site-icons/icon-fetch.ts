import { lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";

/**
 * Finds a website's own icon, asking only that website. The address comes from
 * what people save, so nothing here may reach this server's own network:
 * https on port 443 only, by name only, and every address a name resolves to
 * is checked at the moment of connecting, on every redirect.
 */

const MAX_ICON_BYTES = 100 * 1024;
/** Icons are named in the head; the rest of a large page is not read. */
const MAX_PAGE_BYTES = 512 * 1024;
const REQUEST_MS = 6_000;
const MAX_REDIRECTS = 4;

export interface SiteIcon {
  mime: string;
  data: Buffer;
}

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  blocked.addSubnet(net, bits, "ipv4");
// Tunnels that can carry a private IPv4 address, and documentation.
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  blocked.addSubnet(net, bits, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

/** An address on the public internet, not this machine or its network. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, "ipv4");
  return family === 6 && globalV6.check(ip, "ipv6") && !blocked.check(ip, "ipv6");
}

const publicLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { family: options.family, hints: options.hints, all: true }, (err, found) => {
    if (err) return done(err, "", 0);
    // One private address is enough to refuse: a public one beside it proves nothing.
    if (!found.length || !found.every((a) => isPublicAddress(a.address)))
      return done(new Error("Not a public address"), "", 0);
    if (options.all) return done(null, found);
    done(null, found[0]!.address, found[0]!.family);
  });
};

export interface Fetched {
  /** After redirects, for relative links. */
  url: string;
  body: Buffer;
}
export type Load = (url: string, opts: { limit: number; page?: boolean }) => Promise<Fetched>;

/** The URL when it may be asked for at all, else null. */
export function allowedUrl(value: string, base?: string): URL | null {
  try {
    const url = new URL(value, base);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    // Bare addresses would skip the lookup, and so the check.
    if (isIP(host) || host.startsWith("[") || !host.includes(".")) return null;
    return url;
  } catch {
    return null;
  }
}

function once(url: URL, limit: number, page: boolean) {
  return new Promise<{ redirect: string } | { body: Buffer }>((resolve, reject) => {
    const req = request(
      url,
      {
        lookup: publicLookup,
        // No shared connections: each one is checked.
        agent: false,
        signal: AbortSignal.timeout(REQUEST_MS),
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; site-icon)",
          accept: page ? "text/html,*/*;q=0.5" : "image/*,*/*;q=0.5",
          "accept-encoding": "identity",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.destroy();
          return resolve({ redirect: res.headers.location });
        }
        if (status !== 200) {
          res.destroy();
          return reject(new Error(`HTTP ${status}`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const finish = () => {
          try {
            const raw = Buffer.concat(chunks);
            resolve({ body: decode(raw, res.headers["content-encoding"]) });
          } catch (e) {
            reject(e);
          }
        };
        res.on("data", (c: Buffer) => {
          chunks.push(c);
          size += c.length;
          if (size <= limit) return;
          res.destroy();
          if (page) finish();
          else reject(new Error("Too large"));
        });
        res.on("end", finish);
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Some servers compress whatever they are asked for. */
function decode(body: Buffer, encoding: string | undefined): Buffer {
  const opts = { maxOutputLength: 4 * 1024 * 1024 };
  if (encoding === "gzip") return gunzipSync(body, opts);
  if (encoding === "br") return brotliDecompressSync(body, opts);
  if (encoding === "deflate") return inflateSync(body, opts);
  return body;
}

export const loadPublic: Load = async (start, { limit, page = false }) => {
  let url = allowedUrl(start);
  for (let i = 0; url && i <= MAX_REDIRECTS; i++) {
    const res = await once(url, limit, page);
    if ("body" in res) return { url: url.href, body: res.body };
    url = allowedUrl(res.redirect, url.href);
  }
  throw new Error("Not reachable");
};

/** What the bytes are, whatever the server called them. Null: not an image browsers show. */
export function imageType(b: Buffer): string | null {
  const head = b.subarray(0, 12).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF8")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return "image/webp";
  if (head.startsWith("\0\0\x01\0")) return "image/x-icon";
  const text = b.subarray(0, 1024).toString("utf8").trimStart();
  if (/^(<\?xml|<!--|<!doctype svg|<svg)/i.test(text) && /<svg[\s>]/i.test(b.toString("utf8")))
    return "image/svg+xml";
  return null;
}

/** Icon addresses a page names, the best one for a small tile first. */
export function iconLinks(html: string, base: string): string[] {
  const found: { href: string; score: number }[] = [];
  for (const [tag] of html.matchAll(/<link\b[^>]{0,2000}>/gi)) {
    const attr = (name: string) => {
      const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
      return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").replace(/&amp;/g, "&").trim();
    };
    const rel = attr("rel").toLowerCase().split(/\s+/);
    const touch = rel.some((r) => r.startsWith("apple-touch-icon"));
    if (!touch && !rel.includes("icon")) continue;
    const href = allowedUrl(attr("href"), base)?.href;
    if (!href) continue;
    const size = Number(/(\d+)x\d+/i.exec(attr("sizes"))?.[1] ?? 0) || (touch ? 180 : 0);
    const svg = /svg/i.test(attr("type")) || /\.svg(\?|$)/i.test(href);
    // Sharp at 28px on a dense screen, without being a poster.
    const score = svg ? 900 : size >= 56 ? 1000 - Math.min(size, 800) : size || 40;
    found.push({ href, score });
  }
  found.sort((a, b) => b.score - a.score);
  return [...new Set(found.map((f) => f.href))];
}

/** The icon of a site, from its front page or /favicon.ico. Null when it has none to give. */
export async function findIcon(domain: string, load: Load = loadPublic): Promise<SiteIcon | null> {
  const tryIcon = async (url: string): Promise<SiteIcon | null> => {
    try {
      const { body } = await load(url, { limit: MAX_ICON_BYTES });
      const mime = imageType(body);
      return mime ? { mime, data: body } : null;
    } catch {
      return null;
    }
  };
  for (const host of [domain, `www.${domain}`]) {
    let links: string[] = [];
    try {
      const page = await load(`https://${host}/`, { limit: MAX_PAGE_BYTES, page: true });
      links = iconLinks(page.body.toString("utf8"), page.url);
    } catch {
      // Many sites turn away anything but a browser, yet still serve the icon.
    }
    for (const url of [...links.slice(0, 3), `https://${host}/favicon.ico`]) {
      const icon = await tryIcon(url);
      if (icon) return icon;
    }
  }
  return null;
}
