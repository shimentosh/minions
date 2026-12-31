# Weekly cloud backups

The API can put a backup of every vault in a Cloudflare R2 bucket (or any S3-compatible one)
once a week, so losing the server does not lose the passwords. Back to the [README](../README.md).

## Set up

In Cloudflare: R2 → your bucket (keep it **private**) → Manage API tokens → create a token with
**Object Read & Write** for that bucket only. The Secret Access Key is shown once. Then either:

**In the app, for your own vault.** Settings → Backup → **Connect Cloudflare R2**. Paste the account
ID (or the S3 API address), the bucket name and the two keys. The connection is tested, and the
first backup runs right away. The secret key is stored encrypted with the server's
`SERVER_ENCRYPTION_KEY` and is never shown again.

**On the server, for every account on it.** Set these (Dokploy: the service's environment) and
redeploy. An account that connected its own bucket uses that one instead.

```
BACKUP_R2_ENDPOINT=https://<account id>.r2.cloudflarestorage.com
BACKUP_R2_BUCKET=<bucket>
BACKUP_R2_ACCESS_KEY_ID=<access key id>
BACKUP_R2_SECRET_ACCESS_KEY=<secret access key>
```

Settings → Backup shows the last and the next backup, and lists what is in the bucket.

From then on it runs by itself: each account with something in its vault, seven days after its
last backup. A failed backup is tried again after six hours, shown in Settings, and mailed to the
owner once. The newest 12 are kept. With `NODE_ENV=development` the
server-wide bucket works only from the button; a bucket connected in the app always runs.

## When the server is gone

1. In Cloudflare, open the bucket → `backups/<your email>/` → download the newest `.zip`.
2. Start Minions on a new server and create an account. Any email and master password will do.
3. **Settings → Backup → Restore from a backup…**, pick the `.zip`, and enter the master password
   **the vault had when the backup was made**.

Do this once as a drill, before you need it.

## What is in it

- **Restored:** items with their passwords, projects, collections, tags, favorites, archived state,
  links between items, notes, and pages with their images and files.
- **Not restored:** version history, sign-in settings (2FA, passkeys, sessions), shares, and team
  workspaces.
- **Encrypted as in the vault.** Secrets, note bodies, pages and files open only with the master
  password. Item names, websites, usernames, project names, tags and note titles are readable to
  anyone who can read the bucket, as they are to the server.
- **The master password is the only way in.** Without it a backup cannot be opened by anyone, and
  the account's backup codes and email reset do not work on it. Keep it written down somewhere safe.
