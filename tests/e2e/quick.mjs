// Quick actions on a row, what is used regularly, popular platforms, and connecting a bucket.
//   node tests/e2e/quick.mjs [screenshotDir]   (pnpm dev running)
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.WEB_URL ?? "http://localhost:5180";
const OUT = process.argv[2] ?? "tests/e2e/screenshots";
mkdirSync(OUT, { recursive: true });
const password = "Correct-Horse-Battery-Staple-42";
const errors = [];
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  permissions: ["clipboard-read", "clipboard-write"],
});
const page = await context.newPage();
page.setDefaultTimeout(8000);
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
const step = (name) => console.log(`• ${name}`);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const dialog = page.locator("[data-slot=dialog-popup]");
const row = (name) => page.locator("tbody tr").filter({ hasText: name });
const act = async (label, name) => {
  await row(name).hover();
  await row(name)
    .getByRole("button", { name: `${label}: ${name}`, exact: true })
    .click();
};

/** Loading a page anew locks the vault. */
const unlock = async (url) => {
  await page.goto(url);
  await page.locator('input[type="password"]').first().fill(password);
  await page.keyboard.press("Enter");
};

try {
  step("register, with three logins");
  await page.goto(`${BASE}/register`);
  await page.getByLabel("Name").fill("Quick");
  await page.getByLabel("Email").fill(`quick-${Date.now()}@example.com`);
  await page.getByLabel("Master password", { exact: true }).fill(password);
  await page.getByLabel("Confirm master password").fill(password);
  await page.getByRole("button", { name: "Create vault" }).click();
  await page.getByRole("navigation", { name: "Vault" }).waitFor({ timeout: 30_000 });
  const ids = await page.evaluate(async () => {
    const { encryptDraft } = await import("/src/lib/vault-crypto.ts");
    const { post } = await import("/src/lib/api.ts");
    const out = {};
    for (const [name, url, username] of [
      ["Shop", "https://shop.example.com", "me@shop.test"],
      ["Insta one", "https://instagram.com", "one"],
      ["Insta two", "https://www.instagram.com/", "two"],
    ]) {
      const id = crypto.randomUUID();
      const values = { url, username, password: `${name}-Old-1!`, "custom.pin": "4821" };
      const custom = [{ key: "custom.pin", label: "Pin", sensitive: true }];
      await post(
        "/vault/items",
        await encryptDraft({ id, type: "LOGIN", name, tags: ["keep"], values, custom }),
      );
      out[name] = id;
    }
    return out;
  });
  const read = (name) =>
    page.evaluate(async (id) => {
      const { loadPersonalItem } = await import("/src/lib/people-sharing.ts");
      const { decryptAll } = await import("/src/lib/vault-crypto.ts");
      const item = await loadPersonalItem(id);
      return { ...(await decryptAll(item)), tags: item.tags.join(), n: item.versionCount };
    }, ids[name]);
  await unlock(`${BASE}/vault`);

  step("a popular platform narrows the list to its accounts, and back");
  const popular = page.getByRole("region", { name: "Popular platforms" });
  await popular.getByRole("button", { name: /Instagram/ }).click();
  await row("Insta two").last().waitFor();
  if (await row("Shop").count()) throw new Error("the list was not narrowed");
  await popular.getByRole("button", { name: /Instagram/ }).click();
  await row("Shop").waitFor();

  step("switch between a platform's accounts from the open item");
  await popular.getByRole("button", { name: /Instagram/ }).click();
  await row("Insta two").last().click();
  const heading = (name) => page.getByRole("heading", { name });
  await heading("Insta two").waitFor();
  await page.getByRole("button", { name: "Switch Instagram item" }).click();
  await page.waitForTimeout(300);
  await shot("quick-switch");
  await page.getByRole("menuitemradio", { name: /Insta one/ }).click();
  await heading("Insta one").waitFor();
  await page.getByRole("button", { name: "Next Instagram item" }).click();
  await heading("Insta two").waitFor();
  await page.getByRole("button", { name: "Close details" }).click();
  await popular.getByRole("button", { name: /Instagram/ }).click();

  // The only account of its platform, so its row carries the platform's name.
  const shop = "Shop";
  step("change only the password, from the row");
  const before = await read(shop);
  await act("Change password", shop);
  await dialog.getByRole("button", { name: "Generate a strong one" }).click();
  const fresh = await dialog.locator("#quick-password").inputValue();
  if (fresh.length < 12) throw new Error("no password was generated");
  await page.waitForTimeout(300);
  await shot("quick-password");
  await dialog.getByRole("button", { name: "Save" }).click();
  await dialog.waitFor({ state: "detached" });
  const changed = await read(shop);
  const want = { ...before, password: fresh, n: before.n + 1 };
  if (JSON.stringify(changed) !== JSON.stringify(want)) throw new Error("something else changed");

  step("add 2FA, from the row");
  await act("Add 2FA", shop);
  await dialog.locator("#quick-totp").fill("not a key!");
  await dialog.getByText("That is not a 2FA setup key").waitFor();
  if (await dialog.getByRole("button", { name: "Add 2FA" }).isEnabled())
    throw new Error("a bad key can be saved");
  await dialog.locator("#quick-totp").fill("JBSW Y3DP EHPK 3PXP");
  await dialog.getByText("Enter this code on the site:").waitFor();
  await page.waitForTimeout(300);
  await shot("quick-2fa");
  await dialog.getByRole("button", { name: "Add 2FA" }).click();
  await dialog.waitFor({ state: "detached" });
  const { totp, ...rest } = await read(shop);
  if (!totp || rest.password !== fresh || rest["custom.pin"] !== "4821")
    throw new Error("adding 2FA lost something");
  await page.getByRole("complementary", { name: "2FA codes" }).getByText(shop).first().waitFor();
  await row(shop).hover();
  if (
    await row(shop)
      .getByRole("button", { name: /^Add 2FA/ })
      .count()
  )
    throw new Error("2FA is still offered");

  step("copy the password without opening the item");
  await act("Copy password", shop);
  await page.getByText("Password copied").waitFor();
  if ((await page.evaluate(() => navigator.clipboard.readText())) !== fresh)
    throw new Error("the clipboard has something else");

  step("connecting a bucket accepts only a Cloudflare address");
  await unlock(`${BASE}/settings?tab=data`);
  const change = page.getByRole("button", { name: "Use my own R2 bucket" });
  await page.locator("#r2-endpoint").or(change).first().waitFor({ timeout: 30_000 });
  if (await change.count()) await change.click();
  await page.locator("#r2-endpoint").fill("https://evil.example.com");
  await page.locator("#r2-bucket").fill("vaults");
  await page.locator("#r2-key").fill("key");
  await page.locator("#r2-secret").fill("secret");
  await page.getByRole("button", { name: "Connect and back up" }).click();
  await page.getByText("That is not an R2 address").first().waitFor();
  await shot("quick-r2");
} catch (e) {
  await shot("quick-failure").catch(() => undefined);
  errors.push(`assertion: ${e.message}`);
} finally {
  await browser.close();
}
if (errors.length) {
  console.error(`\n${errors.length} problem(s):\n${errors.join("\n")}`);
  process.exit(1);
}
console.log("\nQuick actions test passed.");
