// The vault grouped by platform: several accounts on one site under one row.
//   node tests/e2e/platforms.mjs [screenshotDir]   (pnpm dev running)
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.WEB_URL ?? "http://localhost:5180";
const OUT = process.argv[2] ?? "tests/e2e/screenshots";
mkdirSync(OUT, { recursive: true });
const password = "Correct-Horse-Battery-Staple-42";
const errors = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(8000);
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => {
  if (m.type() === "error" && !/Failed to load resource/.test(m.text()))
    errors.push(`console: ${m.text()}`);
});
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const step = (name) => console.log(`• ${name}`);
const row = (name) => page.locator("tbody tr").filter({ hasText: name });
const group = (name) => page.getByRole("button", { name: new RegExp(`^${name}`), expanded: true });
const closed = (name) =>
  page.getByRole("button", { name: new RegExp(`^${name}`), expanded: false });

const fill = async (email, site) => {
  // The dialog moves the focus once as it opens; typing before that lands in the wrong field.
  await page.locator("#f-password").waitFor();
  await page.waitForTimeout(400);
  if (site) {
    await page.getByLabel("Name", { exact: true }).fill(site.name);
    await page.getByLabel("Website", { exact: true }).fill(site.url);
  }
  await page.getByLabel("Email", { exact: true }).fill(email);
  if ((await page.getByLabel("Email", { exact: true }).inputValue()) !== email)
    throw new Error("the email went into another field");
  await page.locator("#f-password").fill(`${email}-Secret-1`);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.locator("#f-password").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Close details" }).click();
};

try {
  step("register");
  await page.goto(`${BASE}/register`);
  await page.getByLabel("Name").fill("Platforms");
  await page.getByLabel("Email").fill(`platforms-${Date.now()}@example.com`);
  await page.getByLabel("Master password", { exact: true }).fill(password);
  await page.getByLabel("Confirm master password").fill(password);
  await page.getByRole("button", { name: "Create vault" }).click();
  await page.getByRole("navigation", { name: "Vault" }).waitFor({ timeout: 30_000 });

  step("one Figma account, then two more from its row");
  await page.getByRole("button", { name: "New item" }).first().click();
  await fill("one@example.com", { name: "Figma", url: "https://figma.com" });
  for (const email of ["two@example.com", "three@example.com"]) {
    await row("Figma").first().hover();
    await page.getByRole("button", { name: "Add Figma account", exact: true }).click();
    if ((await page.getByLabel("Website", { exact: true }).inputValue()) !== "https://figma.com")
      throw new Error("the website is not filled in");
    await fill(email);
  }

  step("Gmail and YouTube are both Google");
  for (const [name, url] of [
    ["Gmail", "https://mail.google.com"],
    ["YouTube", "https://youtube.com"],
  ]) {
    await page.getByRole("button", { name: "New item" }).first().click();
    await fill(`${name.toLowerCase()}@example.com`, { name, url });
  }
  await page.getByText("2 platforms · 5 items").waitFor();

  step("close and open a platform");
  await group("Figma").click();
  await closed("Figma").waitFor();
  if (await page.getByRole("checkbox", { name: "Select Figma" }).count())
    throw new Error("a closed platform still lists its accounts");
  await shot("platforms-closed");
  await closed("Figma").focus();
  await page.keyboard.press("Enter");
  if ((await page.getByRole("checkbox", { name: "Select Figma" }).count()) !== 3)
    throw new Error("expected three Figma accounts");
  await shot("platforms-open");

  step("tick a whole platform");
  await page.getByRole("checkbox", { name: "Select all in Figma" }).click();
  await page.getByText(/3 selected/).waitFor();
  await page.getByRole("checkbox", { name: "Select all in Figma" }).click();

  step("a search opens what it finds");
  await group("Figma").click();
  await page.getByPlaceholder(/Search all items/).fill("three@");
  await page.getByText("1 platform · 1 item").waitFor();
  await page.getByText("three@example.com").click();
  await page.getByRole("heading", { name: "Figma" }).waitFor();

  step("the plain table is still there");
  await page.getByPlaceholder(/Search all items/).fill("");
  await page.getByRole("button", { name: "Table view" }).click();
  await page.getByRole("checkbox", { name: "Select Gmail" }).waitFor();
  if (await page.getByRole("checkbox", { name: "Select all in Figma" }).count())
    throw new Error("the table view is grouped");
} catch (e) {
  await shot("platforms-failure").catch(() => undefined);
  errors.push(`assertion: ${e.message}`);
} finally {
  await browser.close();
}
if (errors.length) {
  console.error(`\n${errors.length} problem(s):\n${errors.join("\n")}`);
  process.exit(1);
}
console.log("\nPlatforms test passed.");
