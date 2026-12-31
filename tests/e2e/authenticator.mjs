// 2FA codes beside the vault, and moving all of them out and back in.
//   node tests/e2e/authenticator.mjs [screenshotDir]   (pnpm dev running)
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const step = (name) => console.log(`• ${name}`);
const shot = (name) => page.screenshot({ path: `${OUT}/${name}.png` });
const panel = page.getByRole("complementary", { name: "2FA codes" });
const importFiles = (files) => panel.locator('input[type="file"]').setInputFiles(files);

try {
  step("register");
  await page.goto(`${BASE}/register`);
  await page.getByLabel("Name").fill("Codes");
  await page.getByLabel("Email").fill(`codes-${Date.now()}@example.com`);
  await page.getByLabel("Master password", { exact: true }).fill(password);
  await page.getByLabel("Confirm master password").fill(password);
  await page.getByRole("button", { name: "Create vault" }).click();
  await page.getByRole("navigation", { name: "Vault" }).waitFor({ timeout: 30_000 });

  step("import a text file; the codes are beside the vault");
  const names = Array.from({ length: 12 }, (_, i) => `Site${i + 1}`);
  const secret = (i) => `JBSWY3DPEHPK3PX${"ABCDEFGHIJKL"[i]}`;
  const list = join(tmpdir(), `2fa-${Date.now()}.txt`);
  writeFileSync(
    list,
    names
      .map((n, i) => `otpauth://totp/${n}:me@example.com?secret=${secret(i)}&issuer=${n}`)
      .join("\n"),
  );
  // Nothing to show yet, so the panel waits to be asked.
  await page.getByRole("button", { name: "2FA codes", exact: true }).click();
  await importFiles(list);
  await page.getByText("Added 12 accounts").waitFor();
  await panel.getByText("Site12").waitFor();
  const code = await panel.getByTitle("Copy code").first().innerText();
  if (!/^\d{3} \d{3}$/.test(code.trim())) throw new Error(`no live code: ${code}`);
  await shot("2fa-panel");

  step("the same file again adds nothing");
  await importFiles(list);
  await page.getByText("Nothing new").waitFor();

  step("export needs the master password");
  await panel.getByRole("button", { name: "Export 2FA" }).click();
  const dialog = page.locator("[data-slot=dialog-popup]");
  await dialog.locator("#totp-export-pw").fill("not the password at all");
  await dialog.getByRole("button", { name: "Continue" }).click();
  await page.waitForTimeout(1500);
  if (await dialog.getByRole("button", { name: "Download as a file" }).count())
    throw new Error("a wrong password was accepted");
  await dialog.locator("#totp-export-pw").fill(password);
  await dialog.getByRole("button", { name: "Continue" }).click();

  step("the file holds every account");
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download as a file" }).click();
  const out = join(tmpdir(), `2fa-out-${Date.now()}.txt`);
  await (await download).saveAs(out);
  const lines = readFileSync(out, "utf8").trim().split("\n");
  if (lines.length !== 12 || !names.every((_, i) => lines.some((l) => l.includes(secret(i)))))
    throw new Error(`the export is incomplete: ${lines.length} lines`);

  step("the QR codes read back as the same accounts");
  await dialog.getByRole("button", { name: "Show QR codes" }).click();
  const pictures = [];
  for (const n of [1, 2]) {
    const img = dialog.getByAltText(`QR code ${n} of 2`);
    await img.waitFor();
    await page.waitForTimeout(400);
    const file = join(tmpdir(), `2fa-qr-${n}-${Date.now()}.png`);
    await img.screenshot({ path: file });
    pictures.push(file);
    if (n === 1) {
      await shot("2fa-export");
      await dialog.getByRole("button", { name: "Next code" }).click();
    }
  }
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  // One account goes; the pictures bring back just that one.
  await panel.getByText("Site12").click();
  await panel.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Close details" }).click();
  await page.locator("tbody tr").filter({ hasText: "Site12" }).hover();
  await page.getByRole("button", { name: "Actions for Site12", exact: true }).click();
  await page.getByRole("menuitem", { name: "Move to trash" }).click();
  await panel.getByText("Site12").waitFor({ state: "detached" });
  await importFiles(pictures);
  await page.getByText("Added 1 account, 11 already here").waitFor();
  await panel.getByText("Site12").waitFor();

  step("delete a code: Cancel keeps it, confirming removes it, Undo brings it back");
  const ask = page.getByRole("alertdialog");
  const bin = (name) =>
    panel.getByRole("button", { name: `Delete 2FA code for ${name}`, exact: true });
  await bin("Site12").click();
  await ask.getByText("Delete the 2FA code for Site12?").waitFor();
  await page.waitForTimeout(300);
  await shot("2fa-delete");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await ask.waitFor({ state: "detached" });
  await bin("Site12").click();
  await ask.getByRole("button", { name: "Delete 2FA code" }).click();
  await ask.waitFor({ state: "detached" });
  await bin("Site12").waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Undo" }).last().click();
  await bin("Site12").waitFor();

  step("a login loses only its code");
  const login = await page.evaluate(async () => {
    const { encryptDraft } = await import("/src/lib/vault-crypto.ts");
    const { post } = await import("/src/lib/api.ts");
    const id = crypto.randomUUID();
    await post(
      "/vault/items",
      await encryptDraft({
        id,
        type: "LOGIN",
        name: "Shop",
        tags: ["keep"],
        values: {
          username: "me@shop.test",
          password: "Shop-Password-9!",
          totp: "JBSWY3DPEHPK3PXP",
          "custom.pin": "4821",
        },
        custom: [{ key: "custom.pin", label: "Pin", sensitive: true }],
      }),
    );
    return id;
  });
  const read = () =>
    page.evaluate(async (id) => {
      const { loadPersonalItem } = await import("/src/lib/people-sharing.ts");
      const { decryptAll } = await import("/src/lib/vault-crypto.ts");
      const item = await loadPersonalItem(id);
      return {
        plain: await decryptAll(item),
        tags: item.tags,
        label: item.fields.find((f) => f.key === "custom.pin")?.label,
        strength: item.passwordStrength,
      };
    }, login);
  const before = await read();
  // Coming back to the vault loads the new login's code.
  await page.getByRole("button", { name: "2FA codes", exact: true }).click();
  await panel.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "2FA codes", exact: true }).click();
  await bin("Shop").click();
  await ask.getByText("Only the 2FA code is deleted").waitFor();
  await ask.getByRole("button", { name: "Delete 2FA code" }).click();
  await ask.waitFor({ state: "detached" });
  await bin("Shop").waitFor({ state: "detached" });
  const after = await read();
  if (!before.label) throw new Error("the custom field was not saved");
  const { totp, ...rest } = before.plain;
  if (!totp || JSON.stringify(after) !== JSON.stringify({ ...before, plain: rest }))
    throw new Error(`the login changed: ${JSON.stringify({ before, after })}`);
  await page.getByRole("button", { name: "Undo" }).last().click();
  await bin("Shop").waitFor();
  if ((await read()).plain.totp !== totp) throw new Error("Undo did not bring the code back");

  step("hide the panel, and it stays hidden");
  await panel.getByRole("button", { name: "Hide 2FA codes" }).click();
  await panel.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "2FA codes", exact: true }).click();
  await panel.waitFor();
} catch (e) {
  await shot("2fa-failure").catch(() => undefined);
  errors.push(`assertion: ${e.message}`);
} finally {
  await browser.close();
}
if (errors.length) {
  console.error(`\n${errors.length} problem(s):\n${errors.join("\n")}`);
  process.exit(1);
}
console.log("\nAuthenticator test passed.");
