// "Stay open on this device": reload and restart stay open; lock, a lost cookie and 2FA still guard.
//   node tests/e2e/stay-open.mjs [screenshotDir]   (pnpm dev running)
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { totpNow } from "./totp.mjs";

const BASE = process.env.WEB_URL ?? "http://localhost:5180";
const OUT = process.argv[2] ?? "tests/e2e/screenshots";
mkdirSync(OUT, { recursive: true });
const password = "Correct-Horse-Battery-Staple-42";
const email = `stay-${Date.now()}@example.com`;
const profile = mkdtempSync(join(tmpdir(), "minions-stay-"));
const errors = [];
const step = (name) => console.log(`• ${name}`);
let context;
let page;
const start = async () => {
  context = await chromium.launchPersistentContext(profile, {
    viewport: { width: 1440, height: 900 },
  });
  page = context.pages()[0] ?? (await context.newPage());
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
};
const nav = () => page.getByRole("navigation", { name: "Vault" }).waitFor({ timeout: 30_000 });
const lockScreen = () => page.getByLabel("Master password").waitFor();
const kept = () =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const req = indexedDB.open("minions-device", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => {
          const get = req.result.transaction("kv").objectStore("kv").get("keys");
          get.onsuccess = () => {
            req.result.close();
            const box = get.result;
            resolve(box ? { extractable: box.key.extractable } : null);
          };
        };
      }),
  );
const keptSoon = async (want) => {
  for (let i = 0; i < 40; i++) {
    if (!!(await kept()) === want) return;
    await page.waitForTimeout(150);
  }
  throw new Error(want ? "the keys were not kept" : "the keys were not deleted");
};
const unlock = async (stay) => {
  await page.getByLabel("Master password").fill(password);
  if (stay) await page.getByRole("checkbox").click();
  await page.getByRole("button", { name: "Unlock" }).click();
  await nav();
};

try {
  await start();
  step("register; by default a reload locks and nothing is kept");
  await page.goto(`${BASE}/register`);
  await page.getByLabel("Name").fill("Stay");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Master password", { exact: true }).fill(password);
  await page.getByLabel("Confirm master password").fill(password);
  await page.getByRole("button", { name: "Create vault" }).click();
  await nav();
  await page.reload();
  await lockScreen();
  if (await kept()) throw new Error("keys kept without being asked");

  step("tick the box while unlocking: a reload stays open");
  await page.screenshot({ path: `${OUT}/stay-lock.png` });
  await unlock(true);
  await keptSoon(true);
  if ((await kept()).extractable) throw new Error("the key can be read out");
  await page.reload();
  await nav();

  step("two-factor is set up on the Account page");
  await page.goto(`${BASE}/settings`);
  await page.getByRole("button", { name: "Set up" }).click();
  const secret = (await page.locator("code.secret-text").innerText()).replace(/\s/g, "");
  await page.getByPlaceholder("6-digit code").fill(totpNow(secret));
  await page.getByPlaceholder("Master password").fill(password);
  await page.getByRole("button", { name: "Turn on" }).click();
  await page.getByText("recovery codes left").waitFor({ timeout: 20_000 });
  await page.screenshot({ path: `${OUT}/stay-settings.png`, fullPage: true });

  step("quit the browser and start it again: still open");
  await context.close();
  await start();
  await page.goto(`${BASE}/vault`);
  await nav();

  step("the stored copy opens nothing without this browser's device cookie");
  await context.clearCookies({ name: "minions_device" });
  await page.reload();
  await lockScreen();
  await keptSoon(false);
  await unlock(false);
  await keptSoon(true);

  step("locking forgets");
  await page.evaluate(async () => {
    const { useSession } = await import("/src/lib/session.ts");
    await useSession.getState().lock();
  });
  await lockScreen();
  await keptSoon(false);
  await page.reload();
  await lockScreen();

  step("a new sign-in asks for the code");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Master password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page
    .getByText(/authenticator|6-digit/i)
    .first()
    .waitFor({ timeout: 20_000 });
  if (await page.getByRole("navigation", { name: "Vault" }).count())
    throw new Error("signed in without a code");
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("PASS");
} catch (e) {
  await page?.screenshot({ path: `${OUT}/stay-failure.png` }).catch(() => undefined);
  console.error("FAIL", e.message, errors.join("\n"));
  process.exitCode = 1;
} finally {
  await context?.close();
}
