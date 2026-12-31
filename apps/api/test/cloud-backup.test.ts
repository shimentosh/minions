/**
 * Weekly backups to an S3-compatible bucket: what is in the zip, when one is
 * due, which old ones go, and what a failure does. The bucket is a stand-in
 * that checks the upload's SHA-256, as R2 does.
 */
import { createHash, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  decryptBlob,
  encryptBlob,
  encryptString,
  generateKey,
  pageAad,
  unwrapKey,
  wrapKey,
} from "@minions/core";
import type { INestApplication } from "@nestjs/common";
import { strFromU8, unzipSync } from "fflate";
import { CloudBackupService, r2Endpoint } from "../src/cloud-backup/cloud-backup.module";
import type { PrismaService } from "../src/common/prisma.service";
import { resetConfig } from "../src/config";
import { testOutbox } from "../src/mail/mailer";
import { buildItem, createApp, registerUser, resetDb, type TestUser } from "./helpers";

let app: INestApplication;
let prisma: PrismaService;
let backups: CloudBackupService;
let server: Server;
const objects = new Map<string, Buffer>();
let refuse = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url!, "http://bucket");
    const key = decodeURIComponent(url.pathname.replace(/^\/vaults\/?/, ""));
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      if (refuse || !req.headers.authorization?.startsWith("AWS4-HMAC-SHA256 Credential=key-id/"))
        return res.writeHead(refuse || 403).end();
      if (req.method === "PUT") {
        const sha = createHash("sha256").update(body).digest("hex");
        if (req.headers["x-amz-content-sha256"] !== sha) return res.writeHead(400).end();
        objects.set(key, body);
        return res.end();
      }
      if (req.method === "DELETE") {
        objects.delete(key);
        return res.writeHead(204).end();
      }
      if (req.method === "HEAD")
        return res.writeHead(200, { "content-length": objects.get(key)?.length ?? 0 }).end();
      const prefix = url.searchParams.get("prefix")!;
      res.end(
        [...objects.keys()]
          .filter((k) => k.startsWith(prefix))
          .map(
            (k) =>
              `<Contents><Key>${encodeURIComponent(k)}</Key><Size>${objects.get(k)!.length}</Size></Contents>`,
          )
          .join(""),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.BACKUP_R2_ENDPOINT = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.BACKUP_R2_BUCKET = "vaults";
  process.env.BACKUP_R2_ACCESS_KEY_ID = "key-id";
  process.env.BACKUP_R2_SECRET_ACCESS_KEY = "secret";
  resetConfig();
  ({ app, prisma } = await createApp());
  backups = app.get(CloudBackupService);
});
afterAll(async () => {
  await app.close();
  server.close();
  for (const k of Object.keys(process.env)) if (k.startsWith("BACKUP_R2_")) delete process.env[k];
  resetConfig();
});
beforeEach(async () => {
  await resetDb(prisma);
  objects.clear();
  refuse = 0;
});

const DAY = 86_400_000;
const later = (days: number) => new Date(Date.now() + days * DAY);

async function withLogin(email?: string): Promise<TestUser> {
  const user = await registerUser(app, email);
  const item = await buildItem(user, "LOGIN", "Figma", {
    url: "https://figma.com",
    password: "Very-Secret-1",
  });
  await user.agent.post("/vault/items").send(item).expect(201);
  return user;
}

describe("cloud backup", () => {
  it("uploads the encrypted vault with its page files, and no secret in the clear", async () => {
    const alice = await withLogin("alice+home@example.com");
    const pageId = randomUUID();
    const fileId = randomUUID();
    const key = generateKey();
    await alice.agent
      .post("/pages")
      .send({
        id: pageId,
        parentId: null,
        position: "a0",
        kind: "page",
        protectedKey: await wrapKey(alice.vaultKey, key, pageAad.key(alice.vaultId, pageId)),
        metaEnc: await encryptString(key, "{}", pageAad.meta(pageId)),
        contentEnc: null,
      })
      .expect(201);
    const picture = new Uint8Array(3_000_000).fill(7);
    await alice.agent
      .put(`/pages/${pageId}/files/${fileId}`)
      .set("content-type", "application/octet-stream")
      .set("x-minions-file-meta", await encryptString(key, "{}", pageAad.fileMeta(pageId, fileId)))
      .send(Buffer.from(await encryptBlob(key, picture, pageAad.file(pageId, fileId))))
      .expect(204);

    await backups.runDue();

    expect(objects.size).toBe(1);
    const [[name, body]] = [...objects] as [[string, Buffer]];
    expect(name).toMatch(/^backups\/alice\+home@example\.com\/minions-backup-.*\.zip$/);
    const zip = unzipSync(body);
    const json = strFromU8(zip["backup.json"]!);
    expect(json).not.toContain("Very-Secret-1");
    const backup = JSON.parse(json);
    expect(backup.items[0].name).toBe("Figma");
    expect(backup.keys.protectedVaultKey).toMatch(/^v1\./);
    // The page's file opens with keys that come from the backup itself.
    const pageKey = await unwrapKey(
      alice.vaultKey,
      backup.pages[0].protectedKey,
      pageAad.key(alice.vaultId, pageId),
    );
    const file = new Uint8Array(zip[`files/${fileId}`]!);
    expect(await decryptBlob(pageKey, file, pageAad.file(pageId, fileId))).toEqual(picture);

    const status = (await alice.agent.get("/vault/cloud-backup").expect(200)).body;
    expect(status).toMatchObject({ configured: true, lastError: null, lastSize: body.length });
  });

  it("runs once a week, and leaves empty vaults out", async () => {
    await withLogin();
    await registerUser(app);
    await backups.runDue();
    await backups.runDue();
    await backups.runDue(later(6));
    expect(objects.size).toBe(1);
    objects.clear();
    await backups.runDue(later(8));
    expect(objects.size).toBe(1);
  });

  it("keeps the newest twelve and never touches other files", async () => {
    const alice = await withLogin();
    const prefix = `backups/${alice.email}/`;
    for (let i = 10; i < 25; i++)
      objects.set(`${prefix}minions-backup-2020-01-${i}T000000Z.zip`, Buffer.from("old"));
    objects.set(`${prefix}my-own-copy.zip`, Buffer.from("mine"));
    objects.set("backups/someone@else.com/minions-backup-2020-01-01T000000Z.zip", Buffer.from("x"));
    await backups.backUp(alice.userId);
    const own = [...objects.keys()].filter((k) => k.startsWith(`${prefix}minions-backup-`)).sort();
    expect(own).toHaveLength(12);
    expect(own[0]).toContain("2020-01-14");
    expect(objects.size).toBe(14);
  });

  it("says why it failed, mails once, tries again, and recovers", async () => {
    const alice = await withLogin();
    refuse = 403;
    testOutbox.length = 0;
    await backups.runDue();
    // Not hammered: the next try is hours away.
    await backups.runDue();
    await backups.runDue(later(0.5));
    const mails = testOutbox.filter((m) => m.to === alice.email);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain("access key");
    let status = (await alice.agent.get("/vault/cloud-backup").expect(200)).body;
    expect(status.lastError).toContain("access key");
    expect(status.lastSuccessAt).toBeNull();
    refuse = 0;
    await backups.runDue(later(2));
    status = (await alice.agent.get("/vault/cloud-backup").expect(200)).body;
    expect(status.lastError).toBeNull();
    expect(objects.size).toBe(1);
  });

  it("does not back up a vault in the middle of a key change", async () => {
    const alice = await withLogin();
    await prisma.vault.update({
      where: { id: alice.vaultId },
      data: { pendingProtectedKey: "v1.pending" },
    });
    await backups.backUp(alice.userId);
    expect(objects.size).toBe(0);
    const status = (await alice.agent.get("/vault/cloud-backup").expect(200)).body;
    expect(status.lastError).toContain("key change");
  });

  describe("with a bucket of one's own", () => {
    const own = () => ({
      endpoint: process.env.BACKUP_R2_ENDPOINT!,
      bucket: "vaults",
      accessKeyId: "key-id",
      secretAccessKey: "my-own-r2-secret",
    });
    const settled = async (u: TestUser) => {
      for (;;) {
        const s = (await u.agent.get("/vault/cloud-backup").expect(200)).body;
        if (!s.running) return s;
        await new Promise((r) => setTimeout(r, 20));
      }
    };

    it("connects, backs up at once, lists what is stored, and never gives the secret back", async () => {
      const alice = await withLogin();
      const res = await alice.agent.put("/vault/cloud-backup/bucket").send(own()).expect(200);
      const status = await settled(alice);
      expect(status).toMatchObject({ own: { bucket: "vaults" }, automatic: true, lastError: null });
      expect(Date.parse(status.nextAt)).toBeGreaterThan(later(6.9).getTime());
      // The backup, and nothing left of the connection test.
      expect([...objects.keys()]).toEqual([status.lastKey]);
      const files = (await alice.agent.get("/vault/cloud-backup/files").expect(200)).body;
      expect(files).toHaveLength(1);
      expect(files[0]).toMatchObject({ key: status.lastKey, size: status.lastSize });
      expect(Date.now() - Date.parse(files[0].createdAt)).toBeLessThan(60_000);
      expect(JSON.stringify([res.body, status])).not.toContain("my-own-r2-secret");
      const row = await prisma.backupBucket.findUniqueOrThrow({ where: { userId: alice.userId } });
      expect(row.secretEnc).not.toContain("my-own-r2-secret");
    });

    it("saves nothing when the key does not work", async () => {
      const alice = await withLogin();
      const res = await alice.agent
        .put("/vault/cloud-backup/bucket")
        .send({ ...own(), accessKeyId: "wrong" })
        .expect(400);
      expect(res.body.message).toContain("Access Key");
      expect(await prisma.backupBucket.count()).toBe(0);
    });

    it("is only ever for its owner, and can be disconnected", async () => {
      const alice = await withLogin();
      const bob = await withLogin();
      await alice.agent.put("/vault/cloud-backup/bucket").send(own()).expect(200);
      await settled(alice);
      expect((await settled(bob)).own).toBeNull();
      expect((await bob.agent.get("/vault/cloud-backup/files").expect(200)).body).toEqual([]);
      await bob.agent.delete("/vault/cloud-backup/bucket").expect(200);
      expect(await prisma.backupBucket.count()).toBe(1);
      const after = (await alice.agent.delete("/vault/cloud-backup/bucket").expect(200)).body;
      expect(after.own).toBeNull();
      expect(await prisma.backupBucket.count()).toBe(0);
      expect(objects.size).toBe(1);
    });

    it("only connects to Cloudflare", () => {
      const id = "0123456789abcdef0123456789abcdef";
      const url = `https://${id}.r2.cloudflarestorage.com`;
      expect(r2Endpoint(id)).toBe(url);
      expect(r2Endpoint(` ${url}/minions `)).toBe(url);
      expect(r2Endpoint(`https://${id}.eu.r2.cloudflarestorage.com`)).toContain(".eu.r2.");
      for (const bad of [
        "https://evil.com",
        `https://evil.com/${id}.r2.cloudflarestorage.com`,
        `https://${id}.r2.cloudflarestorage.com.evil.com`,
        `https://${id}.r2.cloudflarestorage.com@evil.com`,
        `http://${id}.r2.cloudflarestorage.com`,
        "http://169.254.169.254",
      ])
        expect(r2Endpoint(bad)).toBeNull();
    });
  });

  it("needs an unlocked vault", async () => {
    const alice = await withLogin();
    await alice.agent.post("/vault/lock").expect(204);
    await alice.agent.post("/vault/cloud-backup").expect(403);
    await alice.agent.get("/vault/cloud-backup").expect(403);
  });
});
