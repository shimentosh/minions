// The extension offered at /extension: download it signed out, unpack it, load it.
//   docker build -f apps/web/Dockerfile --build-arg PUBLIC_WEB_URL=http://localhost:5190 -t minions-web-check .
//   docker run --rm -p 5190:80 minions-web-check
//   node tests/e2e/extension-download.mjs [screenshotDir]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const BASE = process.env.WEB_URL ?? "http://localhost:5190";
const OUT = process.argv[2] ?? "tests/e2e/screenshots";
mkdirSync(OUT, { recursive: true });
const must = (ok, what) => {
  if (!ok) throw new Error(what);
  console.log(`✓ ${what}`);
};

const browser = await chromium.launch();
const ids = [];
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${BASE}/extension`);
  const link = page.getByRole("link", { name: "Download extension" });
  await link.waitFor();
  await page.screenshot({ path: `${OUT}/extension-page.png` });
  must(!(await page.getByText("will not work").count()), "made for this address");
  const res = await fetch(new URL(await link.getAttribute("href"), BASE));
  must(res.headers.get("cache-control") === "no-store", "the zip is never cached");
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  must(download.suggestedFilename() === "minions-extension.zip", "downloads without signing in");
  const zip = await download.path();
  for (let i = 0; i < 2; i++) {
    const dir = mkdtempSync(join(tmpdir(), "minions-dl-"));
    execFileSync("unzip", ["-q", zip, "-d", dir]);
    const ext = join(dir, "minions-extension");
    const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
    must(manifest.host_permissions.join() === `${BASE}/*`, "talks only to this site");
    const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "minions-p-")), {
      channel: "chromium",
      args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    });
    const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker"));
    ids.push(new URL(sw.url()).host);
    await ctx.close();
  }
  must(ids[0] === ids[1], "the same extension from any folder, so an update keeps its sign-in");
  console.log("Extension download test passed.");
} catch (e) {
  console.error("FAIL", e.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
