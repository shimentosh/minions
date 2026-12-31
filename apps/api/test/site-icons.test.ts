/** Website icons: what may be fetched, which icon is picked, and what is kept for whom. */
import type { INestApplication } from "@nestjs/common";
import type { PrismaService } from "../src/common/prisma.service";
import {
  allowedUrl,
  findIcon,
  iconLinks,
  imageType,
  isPublicAddress,
  type Load,
  loadPublic,
} from "../src/site-icons/icon-fetch";
import { SiteIconsService } from "../src/site-icons/site-icons.module";
import { createApp, registerUser, resetDb } from "./helpers";

const PNG = Buffer.from("\x89PNG\r\n\x1a\nrest", "latin1");

describe("what may be fetched", () => {
  it("refuses every private address", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.5",
      "192.168.0.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.1",
      "64:ff9b::a00:1",
      "2002:7f00:1::",
      "nonsense",
    ])
      expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["1.1.1.1", "172.15.0.1", "2606:4700:4700::1111"])
      expect(isPublicAddress(ip), ip).toBe(true);
  });

  it("refuses anything but https by name on the usual port", () => {
    for (const url of [
      "http://example.com/",
      "https://127.0.0.1/",
      "https://2130706433/",
      "https://0x7f.1/",
      "https://[::1]/",
      "https://localhost/",
      "https://example.com:8443/",
      "https://user:pw@example.com/",
      "file:///etc/passwd",
    ])
      expect(allowedUrl(url), url).toBeNull();
    expect(allowedUrl("/i.png", "https://example.com/a")?.href).toBe("https://example.com/i.png");
  });

  it("checks what a name resolves to when connecting", async () => {
    // "localhost." has a dot, so only the lookup stands in its way.
    await expect(loadPublic("https://localhost./", { limit: 10 })).rejects.toThrow(
      "Not a public address",
    );
  });
});

describe("picking an icon", () => {
  it("prefers one that is sharp in a small tile", () => {
    const html = `<link rel="icon" sizes="16x16" href="/16.png"><link rel=mask-icon href=/mask.svg>
      <link rel="icon" sizes="512x512" href="/512.png"><link href='/96.png?a=1&amp;b=2' sizes='96x96' rel='shortcut icon'>
      <link rel="stylesheet" href="/x.css"><link rel="icon" href="http://insecure.com/i.png">`;
    expect(iconLinks(html, "https://a.com/")).toEqual([
      "https://a.com/96.png?a=1&b=2",
      "https://a.com/512.png",
      "https://a.com/16.png",
    ]);
  });

  it("goes by the bytes, not by the name", async () => {
    expect(imageType(PNG)).toBe("image/png");
    expect(imageType(Buffer.from('<?xml version="1.0"?><svg xmlns="x"/>'))).toBe("image/svg+xml");
    expect(imageType(Buffer.from("<!doctype html><svg></svg>"))).toBeNull();
    const load: Load = async (url) => {
      if (url === "https://a.com/") throw new Error("HTTP 403");
      if (url === "https://a.com/favicon.ico")
        return { url, body: Buffer.from("<html>404</html>") };
      if (url === "https://www.a.com/")
        return { url, body: Buffer.from('<link rel="icon" href="i.png">') };
      return { url, body: PNG };
    };
    expect(await findIcon("a.com", load)).toEqual({ mime: "image/png", data: PNG });
  });
});

describe("POST /site-icons", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let service: SiteIconsService;
  let asked: string[];
  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    service = app.get(SiteIconsService);
  });
  afterAll(() => app.close());
  beforeEach(async () => {
    await resetDb(prisma);
    asked = [];
    service.find = async (d) => {
      asked.push(d);
      return d === "none.com" ? null : { mime: "image/png", data: PNG };
    };
  });

  it("fetches each site once and keeps it, for that account only", async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const domains = ["figma.com", "none.com", "192.168.0.1", "nas.local", "db.acme.internal"];
    const ask = async (u: typeof alice) =>
      (await u.agent.post("/site-icons").send({ domains }).expect(200)).body;
    expect((await ask(alice)).pending).toEqual(["figma.com", "none.com"]);
    await vi.waitFor(async () => expect(await prisma.siteIcon.count()).toBe(2));
    expect(await ask(alice)).toEqual({
      icons: { "figma.com": `data:image/png;base64,${PNG.toString("base64")}` },
      pending: [],
    });
    expect(asked).toEqual(["figma.com", "none.com"]);
    // Bob cannot tell that someone here has Figma.
    expect((await ask(bob)).icons).toEqual({});
    await vi.waitFor(async () => expect(await prisma.siteIcon.count()).toBe(4));
  });

  it("keeps the old icon when the site is down at refresh", async () => {
    const alice = await registerUser(app);
    const old = new Date(Date.now() - 40 * 86_400_000);
    await prisma.siteIcon.create({
      data: {
        userId: alice.userId,
        domain: "figma.com",
        mime: "image/png",
        data: PNG,
        fetchedAt: old,
      },
    });
    service.find = async () => null;
    const res = await alice.agent
      .post("/site-icons")
      .send({ domains: ["figma.com"] })
      .expect(200);
    expect(res.body.icons["figma.com"]).toBeTruthy();
    expect(res.body.pending).toEqual([]);
    await vi.waitFor(async () => {
      const row = await prisma.siteIcon.findFirstOrThrow();
      expect(row.fetchedAt.getTime()).toBeGreaterThan(old.getTime());
      expect(row.data).not.toBeNull();
    });
  });
});
