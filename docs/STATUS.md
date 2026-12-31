# Project status and guides

What is built, what is still open, and how to use team workspaces and the operator dashboard. Back to the [README](../README.md).

## Status by phase

| Phase | State |
|---|---|
| 1 Foundation | Done. Monorepo, API, DB schema and migrations, auth, vault and encryption architecture, web shell. |
| 2 Core vault | Done. Generic items with a type registry, projects, collections, tags, search, favorites, trash. |
| 3 Security | Done. Account 2FA (TOTP + recovery codes), sessions, devices, revocation, emergency lock, auto-lock (client and server), activity, security events, Security Center. |
| 4 Intelligence | Done. Rules → learned preferences → DeepSeek pipeline with confidence bands and corrections, duplicate detection with merge/link/keep separate, cleanup, "since your last visit", relationships, explainable score. |
| 5 Developer vault | Done. Server, SSH key, database, cloud, environment variables (.env paste), webhooks, domains. |
| 6 Personal | Done. Cards (masked, last 4 only in metadata), bank and payment accounts, licenses, secure notes. |
| 7 Notes | Done. Rich text (TipTap), encrypted bodies, pin/favorite/archive/trash, tags, projects, collections, version history. |
| 8 Extension | Done. Site matching, fill, save-on-submit and update-password prompts, search, generator, TOTP, quick save, independent lock. |
| 9 Desktop | Done. Release build with a Windows installer (`apps/desktop/src-tauri/target/release/bundle/nsis`), tested by driving the real window (`tests/e2e/desktop.mjs`). |
| 11 Pages (Notion alternative, phase 1) | Done. Encrypted pages with a key per page, nested tree, block editor, files, trash, history kept, rotation and backups, and the Notion workspace importer (credentials to deduplicated vault items, checked against a real export). Archive for pages and vault items, singly and in bulk, hidden unless shown; imports arrive archived. Search across page titles and content (decrypted and indexed on the device) in ⌘K and the Pages list; favorites in the sidebar; Move to…. Roadmap: [NOTION_ALTERNATIVE_PLAN.md](NOTION_ALTERNATIVE_PLAN.md). |
| 10 Migration | Done. Notion (CSV export), Chrome/Edge, Firefox, Bitwarden CSV/JSON, generic CSV/JSON, with preview, duplicate detection, account-family linking and confirmation. |

### Since the first version

- **Paste anything.** The new-item dialog reads whatever you paste (site, email, password, `label: value` lines, `.env`, card details, a 2FA QR screenshot) and fills the right fields, on the device.
- **Less retyping.** Fields offer values you've used before (registrar, provider, email…). A domain, server or payment account can **link** a saved login instead of copying its password. Several domains can be added at once, one per line, and **Save & add another** keeps the shared fields.
- **Authenticator.** Every 2FA code in one place, live, click to copy. Import QR screenshots, including Google Authenticator's *Transfer accounts* export.
- **Passkeys.** Windows Hello, Touch ID, a phone or a security key as the second factor at sign-in (Settings → Passkeys). The vault still opens with the master password.
- **Backup restore.** Settings → Backup → Restore: decrypts the backup on the device with its master password and re-encrypts it into the current vault; anything already present is skipped.
- **Quick actions.** On a row in the vault: copy the password, change only the password, or add 2FA (key or QR screenshot) without the full editor.
- **Used regularly, popular platforms.** Above the vault: what was used at two or more different times in the last 7 days, and the big platforms that are in the vault, one click away.
- **Website icons.** Fetched by the server from each site itself and kept in the database; no icon service is involved. `SITE_ICONS=off` turns them off.
- **Your own backup bucket.** Settings > Backup connects a Cloudflare R2 bucket, tests it, and shows when backups run and what is stored.
- **2FA in and out.** Codes show beside the vault. Export all as a text file of otpauth links or as Google Authenticator QR codes, after the master password; the export is made on the device, is not encrypted, and is logged. Import reads both and skips what is already there. Each code has a delete button that asks first; a login keeps everything but the code, and Undo brings it back.
- **Weekly cloud backups.** To Cloudflare R2, page files included, restored on any Minions server: [BACKUPS.md](BACKUPS.md).
- **Grouped by platform.** The vault shows one row per platform, with its accounts inside.
- **Scale.** Security Center results are precomputed per vault and refreshed in the background after changes. Measured at 100,000 items: ~370 ms per read, ~4 s for the very first build, search and lists under 250 ms (`node tests/bench/scale.mjs`).
- **Shared rate limits.** With `REDIS_URL` set (`docker compose up -d redis`), limits hold across several API instances.
- **Desktop sign-in remembered.** The desktop app keeps its session token in the OS credential store; after a restart the vault is locked until the master password is entered.

### Still open

- **DeepSeek live.** Verified over HTTP against a stand-in server. Add `DEEPSEEK_API_KEY` to `apps/api/.env` and run `pnpm --filter @minions/api ai:check` for a live call.
- **Passkeys in the desktop app.** WebView2 has no `https` origin there, so passkeys work in the browser only.
- **Passkey-only unlock.** Opening the vault without the master password needs the WebAuthn PRF extension; not built.
- **Backup history.** Restores items and notes, not their version history.

### Team workspaces

**Workspaces** (sidebar, bottom) → create one → **Members** → invite by email. The person signs in
with that email, opens Workspaces and presses **Join**; an owner or admin presses **Confirm**
after comparing the key fingerprint with them. Each credential is then **Only me**, shared
with **specific members** (can use / can manage) or with **everyone in the workspace**. A
member's profile lists the credentials they can open; **Activity** is the workspace audit log.
The extension fills team logins next to personal ones. Design: ARCHITECTURE.md §7.

### Operator dashboard

Put your account id in `OPERATOR_USER_IDS` (apps/api/.env; `SELECT id FROM users WHERE email = '…'`), restart the API, turn on two-factor
(not needed with `NODE_ENV=development`), then open **Settings → Operator**: sign-ups, active
accounts, imports, workspaces and an account list. No vault content is ever shown.

```bash
node tests/e2e/workspaces.mjs        # two browsers: invite, confirm, share, reveal, revoke, rotate
```
