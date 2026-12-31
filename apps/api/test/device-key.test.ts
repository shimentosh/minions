/** "Stay open on this device": the server's half of what encrypts the kept keys. */
import { randomUUID } from "node:crypto";
import { KEEP_OPEN_MINUTES } from "@minions/core";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { PrismaService } from "../src/common/prisma.service";
import { createApp, registerUser, resetDb } from "./helpers";

let app: INestApplication;
let prisma: PrismaService;

beforeAll(async () => {
  ({ app, prisma } = await createApp());
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb(prisma);
});

const DAY = 86_400_000;
type User = Awaited<ReturnType<typeof registerUser>>;
const deviceKey = async (user: User) =>
  (await user.agent.post("/vault/device-key").expect(200)).body.key as string;
const linkToken = async (user: User) => {
  const device = { clientDeviceId: randomUUID(), name: "Chrome", kind: "extension" };
  const res = await user.agent.post("/vault/extension-link").send({ device }).expect(200);
  return res.body.token as string;
};

describe("device key", () => {
  it("is the same each time in one browser, and sets an HttpOnly cookie", async () => {
    const user = await registerUser(app);
    const first = await user.agent.post("/vault/device-key").expect(200);
    expect(String(first.headers["set-cookie"])).toMatch(/minions_device=.*HttpOnly.*Strict/);
    expect(Buffer.from(first.body.key, "base64")).toHaveLength(32);
    expect(await deviceKey(user)).toBe(first.body.key);
  });

  it("differs for a copied session token without the device cookie", async () => {
    const user = await registerUser(app);
    const token = await linkToken(user);
    const ask = (cookie?: string) => {
      const r = request(app.getHttpServer())
        .post("/vault/device-key")
        .set({ "x-minions-client": "extension", authorization: `Bearer ${token}` });
      return cookie ? r.set("cookie", cookie) : r;
    };
    const real = await ask().expect(200);
    const cookie = String(real.headers["set-cookie"]).split(";")[0]!;
    expect((await ask(cookie).expect(200)).body.key).toBe(real.body.key);
    expect((await ask().expect(200)).body.key).not.toBe(real.body.key);
  });

  it("differs per session, and is refused once locked or revoked", async () => {
    const user = await registerUser(app);
    const other = await registerUser(app);
    expect(await deviceKey(user)).not.toBe(await deviceKey(other));
    await user.agent.post("/vault/lock").expect(204);
    expect((await user.agent.post("/vault/device-key").expect(403)).body.code).toBe("VAULT_LOCKED");
    await prisma.session.updateMany({
      where: { userId: other.userId },
      data: { revokedAt: new Date() },
    });
    await other.agent.post("/vault/device-key").expect(401);
  });
});

describe("staying signed in", () => {
  const halfway = async (user: User) => {
    await prisma.session.updateMany({
      where: { userId: user.userId },
      data: {
        expiresAt: new Date(Date.now() + 5 * DAY),
        lastActiveAt: new Date(Date.now() - DAY),
      },
    });
    const res = await user.agent.get("/auth/me").expect(200);
    const row = await prisma.session.findFirstOrThrow({ where: { userId: user.userId } });
    return {
      cookie: String(res.headers["set-cookie"] ?? ""),
      days: (row.expiresAt.getTime() - Date.now()) / DAY,
    };
  };

  it("renews the web session with its cookie only for people who chose it", async () => {
    const user = await registerUser(app);
    const plain = await halfway(user);
    expect(plain.cookie).toBe("");
    expect(plain.days).toBeLessThan(6);
    await user.agent
      .patch("/users/me/settings")
      .send({ autoLockMinutes: KEEP_OPEN_MINUTES })
      .expect(200);
    const kept = await halfway(user);
    expect(kept.cookie).toContain("minions_session=");
    expect(kept.days).toBeGreaterThan(25);
  });

  it("tells the extension the current auto-lock setting", async () => {
    const user = await registerUser(app);
    await user.agent.patch("/users/me/settings").send({ autoLockMinutes: 5 }).expect(200);
    const res = await user.agent.post("/vault/heartbeat").expect(200);
    expect(res.body).toEqual({ autoLockMinutes: 5 });
  });
});
