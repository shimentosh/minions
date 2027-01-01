// Builds the extension and packs it for download from the web app:
//   MINIONS_WEB_URL=https://vault.example.com node scripts/pack.mjs <folder>
// writes minions-extension.zip and extension.json (version and address) there.
// The web image runs this, so each deploy offers the extension it was built with.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { zipSync } from "fflate";

const target = resolve(process.argv[2] ?? "packed");
const webUrl = process.env.MINIONS_WEB_URL?.replace(/\/$/, "");
if (!webUrl) {
  // The app then says the download is not set up, rather than offering one for localhost.
  console.warn("MINIONS_WEB_URL is not set: the extension download is left out.");
  process.exit(0);
}

const out = mkdtempSync(join(tmpdir(), "minions-extension-"));
process.env.MINIONS_OUT = out;
await import("./build.mjs");

const files = {};
for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const path = join(entry.parentPath, entry.name);
  files[`minions-extension/${relative(out, path).replaceAll("\\", "/")}`] = readFileSync(path);
}
// A fixed date: the same code packs to the same file.
const zip = zipSync(files, { level: 9, mtime: new Date(2020, 0, 1) });
const { version } = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
mkdirSync(target, { recursive: true });
writeFileSync(join(target, "minions-extension.zip"), zip);
writeFileSync(
  join(target, "extension.json"),
  JSON.stringify({
    version,
    webUrl: new URL(webUrl).origin,
    build: createHash("sha256").update(zip).digest("hex").slice(0, 8),
    size: zip.length,
  }),
);
rmSync(out, { recursive: true });
console.log(`Packed ${Object.keys(files).length} files, ${zip.length} bytes → ${target}`);
