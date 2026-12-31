import {
  aad,
  DecryptionError,
  decryptBlob,
  decryptString,
  deriveMasterKeys,
  encryptBlob,
  encryptString,
  type FieldKind,
  type KdfParams,
  keyAad,
  pageAad,
  type UpsertItemRequest,
  unwrapKey,
  wipe,
  wrapKey,
} from "@minions/core";
import { ApiError, get, patch as rawPatch, post as rawPost } from "./api";
import { sendPageFile } from "./pages/crypto";
import { requireVaultKey, useSession } from "./session";
import { type CustomFieldInput, encryptDraft, encryptNote } from "./vault-crypto";

interface BackupField {
  key: string;
  label: string | null;
  kind: string | null;
  sensitive: boolean;
  value: string;
}

export interface MinionsBackup {
  format: "minions-encrypted-backup";
  version: number;
  exportedAt: string;
  keys: {
    userId: string;
    vaultId: string;
    kdf: KdfParams;
    protectedUserKey: string;
    protectedVaultKey: string;
  };
  projects: { id: string; name: string; description: string | null; color: string | null }[];
  collections: { id: string; name: string; description: string | null; color: string | null }[];
  items: {
    id: string;
    type: string;
    name: string;
    description: string | null;
    projectId: string | null;
    collectionId: string | null;
    favorite: boolean;
    tags: string[];
    usedByProjectIds: string[];
    /** Items shared with people: their own key, wrapped by the backup's vault key. */
    protectedItemKey?: string | null;
    fields: BackupField[];
    /** Backups made before archiving existed have none. */
    archivedAt?: string | null;
    deletedAt: string | null;
  }[];
  notes: {
    id: string;
    title: string;
    contentEnc: string | null;
    projectId: string | null;
    collectionId: string | null;
    pinned: boolean;
    favorite: boolean;
    archivedAt: string | null;
    deletedAt: string | null;
    tags: string[];
  }[];
  /** Backups made before pages existed have none. */
  pages?: {
    id: string;
    parentId: string | null;
    position: string;
    kind: "page" | "database";
    /** The page key, wrapped by the backup's vault key. Meta and content are under it. */
    protectedKey: string;
    metaEnc: string;
    contentEnc: string | null;
    favorite: boolean;
    archivedAt?: string | null;
    deletedAt: string | null;
  }[];
  /** Page files. Their bytes are only in the zip backups, as files/<id>. */
  files?: { id: string; pageId: string; metaEnc: string; size: number }[];
  relations: { fromItemId: string; toItemId: string; kind: string }[];
}

export interface OpenBackup {
  backup: MinionsBackup;
  /** A page file's ciphertext, or null when this backup does not hold it. */
  file(id: string): Promise<Uint8Array<ArrayBuffer> | null>;
}

export interface RestoreSummary {
  restoredItems: number;
  skippedItems: number;
  restoredNotes: number;
  skippedNotes: number;
  restoredPages: number;
  restoredFiles: number;
  failed: number;
}

/** Opens a weekly backup (.zip) or a downloaded one (.json). Nothing is decrypted yet. */
export async function openBackup(file: File): Promise<OpenBackup> {
  const magic = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (magic[0] !== 0x50 || magic[1] !== 0x4b)
    return { backup: parseBackup(await file.text()), file: async () => null };
  // Read in place: a backup with many images is never loaded whole.
  const { readExport } = await import("./notion/zip");
  const entries = new Map((await readExport([file])).map((e) => [e.path, e]));
  const main = entries.get("backup.json");
  if (!main) throw new Error("This is not a Minions encrypted backup");
  return {
    backup: parseBackup(await main.text()),
    file: async (id) => (await entries.get(`files/${id}`)?.bytes()) ?? null,
  };
}

/** Waits out the server's rate limit, so a large vault restores whole. */
async function patiently<T>(send: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 429) || attempt >= 12) throw e;
      await new Promise((done) => setTimeout(done, 10_000));
    }
  }
}

const post = <T>(path: string, body: unknown) => patiently(() => rawPost<T>(path, body));
const patch = <T>(path: string, body: unknown) => patiently(() => rawPatch<T>(path, body));

/** At most 100 entries and about 1.5 MB per request; the server takes 3 MB. */
function batches<T>(all: T[]): T[][] {
  const out: T[][] = [];
  let size = Number.POSITIVE_INFINITY;
  for (const x of all) {
    const own = JSON.stringify(x).length;
    if (size + own > 1_500_000 || out.at(-1)!.length >= 100) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(x);
    size += own;
  }
  return out;
}

export function parseBackup(text: string): MinionsBackup {
  const data = JSON.parse(text) as MinionsBackup;
  if (
    data?.format !== "minions-encrypted-backup" ||
    data.version !== 1 ||
    !data.keys?.protectedVaultKey
  ) {
    throw new Error("This is not a Minions encrypted backup");
  }
  return data;
}

/**
 * Restores a backup into the current vault. The backup is decrypted here
 * with the master password it was made with, each value is re-encrypted
 * under the current vault key, and only then sent. Items and notes already
 * in this vault are skipped, so restoring twice is harmless. Version history
 * is not restored.
 */
export async function restoreBackup(
  { backup, file: fileBytes }: OpenBackup,
  backupPassword: string,
  opts: { includeTrash: boolean; onProgress: (done: number, total: number) => void },
): Promise<RestoreSummary> {
  // 1. Open the backup's own vault key.
  const { stretchedKey } = await deriveMasterKeys(backupPassword, backup.keys.kdf);
  let backupKey: Uint8Array<ArrayBuffer>;
  try {
    const userKey = await unwrapKey(
      stretchedKey,
      backup.keys.protectedUserKey,
      aad.userKey(backup.keys.userId),
    );
    backupKey = await unwrapKey(
      userKey,
      backup.keys.protectedVaultKey,
      aad.vaultKey(backup.keys.vaultId),
    );
    wipe(userKey);
  } catch (e) {
    if (e instanceof DecryptionError)
      throw new Error("That master password doesn't open this backup");
    throw e;
  } finally {
    wipe(stretchedKey);
  }

  try {
    // 2. Projects and collections, matched by name.
    const [projects, collections] = await Promise.all([
      get<{ id: string; name: string }[]>("/projects"),
      get<{ id: string; name: string }[]>("/collections"),
    ]);
    const projectIds = new Map<string, string>();
    const collectionIds = new Map<string, string>();
    for (const p of backup.projects) {
      const found = projects.find((x) => x.name.toLowerCase() === p.name.toLowerCase());
      projectIds.set(
        p.id,
        found?.id ??
          (
            await post<{ id: string }>("/projects", {
              name: p.name,
              description: p.description,
              color: p.color,
            })
          ).id,
      );
    }
    for (const c of backup.collections) {
      const found = collections.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
      collectionIds.set(
        c.id,
        found?.id ??
          (
            await post<{ id: string }>("/collections", {
              name: c.name,
              description: c.description,
              color: c.color,
            })
          ).id,
      );
    }

    // 3. What is already here.
    const items = backup.items.filter((i) => opts.includeTrash || !i.deletedAt);
    const notes = backup.notes.filter((n) => opts.includeTrash || !n.deletedAt);
    const existingItems = new Set<string>();
    const existingNotes = new Set<string>();
    for (let i = 0; i < Math.max(items.length, notes.length); i += 5000) {
      const res = await post<{ itemIds: string[]; noteIds: string[] }>("/vault/existing", {
        itemIds: items.slice(i, i + 5000).map((x) => x.id),
        noteIds: notes.slice(i, i + 5000).map((x) => x.id),
      });
      for (const id of res.itemIds) existingItems.add(id);
      for (const id of res.noteIds) existingNotes.add(id);
    }

    const pages = (backup.pages ?? []).filter((p) => opts.includeTrash || !p.deletedAt);
    const kept = new Set(pages.map((p) => p.id));
    const files = (backup.files ?? []).filter((f) => kept.has(f.pageId));
    const total = items.length + notes.length + pages.length + files.length;
    let done = 0;
    const summary: RestoreSummary = {
      restoredItems: 0,
      skippedItems: 0,
      restoredNotes: 0,
      skippedNotes: 0,
      restoredPages: 0,
      restoredFiles: 0,
      failed: 0,
    };
    const idMap = new Map<string, string>();

    // Plaintext for one item, then encrypted again under the current key.
    async function reencrypt(
      item: MinionsBackup["items"][number],
      id: string,
    ): Promise<UpsertItemRequest> {
      const values: Record<string, string> = {};
      const custom: CustomFieldInput[] = [];
      const fieldKey = item.protectedItemKey
        ? await unwrapKey(
            backupKey,
            item.protectedItemKey,
            keyAad.itemKeyForVault(backup.keys.vaultId, item.id),
          )
        : backupKey;
      for (const f of item.fields) {
        values[f.key] = f.sensitive
          ? await decryptString(fieldKey, f.value, aad.field(item.id, f.key))
          : f.value;
        if (f.label)
          custom.push({
            key: f.key,
            label: f.label,
            sensitive: f.sensitive,
            kind: (f.kind ?? "text") as FieldKind,
          });
      }
      if (fieldKey !== backupKey) wipe(fieldKey);
      const request = await encryptDraft({
        id,
        type: item.type,
        name: item.name,
        description: item.description,
        projectId: item.projectId ? (projectIds.get(item.projectId) ?? null) : null,
        collectionId: item.collectionId ? (collectionIds.get(item.collectionId) ?? null) : null,
        favorite: item.favorite,
        tags: item.tags,
        usedByProjectIds: item.usedByProjectIds
          .map((p) => projectIds.get(p))
          .filter((p): p is string => !!p),
        values,
        custom,
      });
      return item.archivedAt ? { ...request, archived: true } : request;
    }

    // 4. Items, in import batches.
    const job = await post<{ id: string }>("/imports", {
      source: "minions-backup",
      totalRecords: total,
      duplicateCount: 0,
      invalidCount: 0,
    });
    const todo = items.filter((i) => {
      if (existingItems.has(i.id)) {
        idMap.set(i.id, i.id);
        summary.skippedItems++;
        return false;
      }
      return true;
    });
    done += summary.skippedItems;
    let i = 0;
    for (const slice of batches(todo)) {
      const entries = [];
      for (const [n, item] of slice.entries()) {
        try {
          entries.push({ sourceRow: i + n, item: await reencrypt(item, item.id) });
        } catch {
          /* undecryptable: counted as failed below */
        }
      }
      const res = await post<{
        imported: number;
        failed: { sourceRow: number; reason?: string }[];
      }>(`/imports/${job.id}/items`, { entries });
      for (const e of entries) idMap.set(slice[e.sourceRow - i]!.id, slice[e.sourceRow - i]!.id);
      // The id is taken by another vault on this server (a backup restored
      // into a new account): restore under a fresh id instead.
      for (const f of res.failed) {
        const item = slice[f.sourceRow - i]!;
        idMap.delete(item.id);
        if (!f.reason?.includes("already exists")) continue;
        const fresh = crypto.randomUUID();
        const retry = await post<{ imported: number }>(`/imports/${job.id}/items`, {
          entries: [{ sourceRow: f.sourceRow, item: await reencrypt(item, fresh) }],
        });
        if (retry.imported) idMap.set(item.id, fresh);
      }
      i += slice.length;
      done += slice.length;
      opts.onProgress(done, total);
    }

    summary.restoredItems = todo.filter((i) => idMap.has(i.id)).length;
    summary.failed = todo.length - summary.restoredItems;

    // 5. Notes.
    for (const note of notes) {
      done++;
      if (existingNotes.has(note.id)) {
        summary.skippedNotes++;
        continue;
      }
      try {
        const html = note.contentEnc
          ? await decryptString(backupKey, note.contentEnc, aad.note(note.id))
          : "";
        const create = async (id: string) =>
          post("/notes", {
            id,
            title: note.title,
            contentEnc: html ? await encryptNote(id, html) : null,
            projectId: note.projectId ? (projectIds.get(note.projectId) ?? null) : null,
            collectionId: note.collectionId ? (collectionIds.get(note.collectionId) ?? null) : null,
            tags: note.tags,
            pinned: note.pinned,
            favorite: note.favorite,
          });
        let id = note.id;
        await create(id).catch(async (e) => {
          // Taken by another account on this server; anything else is a real failure.
          if (!(e instanceof ApiError && e.status === 409)) throw e;
          id = crypto.randomUUID();
          await create(id);
        });
        if (note.archivedAt) await patch(`/notes/${id}`, { archived: true }).catch(() => undefined);
        summary.restoredNotes++;
      } catch {
        summary.failed++;
      }
      opts.onProgress(done, total);
    }

    // 6. Pages, parents first. Their content stays as it is, under each page's
    // own key: only that key moves from the backup's vault key to this one.
    const vaultId = useSession.getState().me?.vaultId;
    if (!vaultId) throw new Error("Vault is locked");
    const inBackup = new Set(pages.map((p) => p.id));
    const ordered: typeof pages = [];
    const kids = new Map<string | null, typeof pages>();
    for (const p of pages) {
      const parent = p.parentId && inBackup.has(p.parentId) ? p.parentId : null;
      kids.set(parent, [...(kids.get(parent) ?? []), p]);
    }
    const walk = (parent: string | null) => {
      for (const p of kids.get(parent) ?? []) {
        ordered.push(p);
        walk(p.id);
      }
    };
    walk(null);
    // Old page id → id here. A different id only when the old one is taken by
    // another account on this server: the AAD names the page, so its meta and
    // content are then re-encrypted for the new id.
    const pageIds = new Map<string, string>();
    // The same for files, which their page's content names by id.
    const fileIds = new Map<string, string>();
    const filesOf = new Map<string, typeof files>();
    for (const f of files) filesOf.set(f.pageId, [...(filesOf.get(f.pageId) ?? []), f]);
    const restoredPages = new Set<string>();
    const build = async (p: (typeof pages)[number], fresh: boolean) => {
      const pageKey = await unwrapKey(
        backupKey,
        p.protectedKey,
        pageAad.key(backup.keys.vaultId, p.id),
      );
      try {
        const id = fresh ? crypto.randomUUID() : p.id;
        const own = filesOf.get(p.id) ?? [];
        if (fresh) for (const f of own) fileIds.set(f.id, crypto.randomUUID());
        const move = async (env: string | null, ctx: (x: string) => string) => {
          if (!env || !fresh) return env;
          let text = await decryptString(pageKey, env, ctx(p.id));
          for (const f of own) text = text.replaceAll(f.id, fileIds.get(f.id)!);
          return encryptString(pageKey, text, ctx(id));
        };
        pageIds.set(p.id, id);
        return {
          id,
          parentId:
            p.parentId && inBackup.has(p.parentId) ? (pageIds.get(p.parentId) ?? null) : null,
          position: p.position,
          kind: p.kind,
          protectedKey: await wrapKey(requireVaultKey(), pageKey, pageAad.key(vaultId, id)),
          metaEnc: (await move(p.metaEnc, pageAad.meta))!,
          contentEnc: await move(p.contentEnc, pageAad.content),
          favorite: p.favorite,
          ...(p.archivedAt ? { archived: true } : {}),
        };
      } finally {
        wipe(pageKey);
      }
    };
    let freshIds = false;
    for (const slice of batches(ordered)) {
      const send = async () => {
        const batch = [];
        for (const p of slice) batch.push(await build(p, freshIds));
        return post<{ created: number }>("/pages/batch", { pages: batch });
      };
      try {
        let res: { created: number };
        try {
          res = await send();
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 409) || freshIds) throw e;
          freshIds = true;
          res = await send();
        }
        summary.restoredPages += res.created;
        for (const p of slice) restoredPages.add(p.id);
      } catch {
        summary.failed += slice.length;
      }
      done += slice.length;
      opts.onProgress(done, total);
    }

    // 7. Files in pages. Ciphertext under the page's key, so it goes up as it is
    // unless the page or file has a new id, which the encryption is bound to.
    const pageById = new Map(pages.map((p) => [p.id, p]));
    for (const f of files) {
      done++;
      try {
        const page = pageById.get(f.pageId)!;
        const pageId = pageIds.get(f.pageId);
        const bytes = pageId && restoredPages.has(f.pageId) ? await fileBytes(f.id) : null;
        if (!pageId || !bytes) throw new Error("Not in this backup");
        const id = fileIds.get(f.id) ?? f.id;
        let blob = bytes;
        let metaEnc = f.metaEnc;
        if (id !== f.id) {
          const key = await unwrapKey(
            backupKey,
            page.protectedKey,
            pageAad.key(backup.keys.vaultId, page.id),
          );
          try {
            const plain = await decryptBlob(key, bytes, pageAad.file(page.id, f.id));
            const meta = await decryptString(key, f.metaEnc, pageAad.fileMeta(page.id, f.id));
            blob = await encryptBlob(key, plain, pageAad.file(pageId, id));
            metaEnc = await encryptString(key, meta, pageAad.fileMeta(pageId, id));
          } finally {
            wipe(key);
          }
        }
        await patiently(() => sendPageFile(pageId, id, blob, metaEnc));
        summary.restoredFiles++;
      } catch {
        summary.failed++;
      }
      opts.onProgress(done, total);
    }

    // 8. Relationships between restored items.
    for (const r of backup.relations) {
      const from = idMap.get(r.fromItemId);
      const to = idMap.get(r.toItemId);
      if (from && to)
        await post("/relations", { fromItemId: from, toItemId: to, kind: r.kind }).catch(
          () => undefined,
        );
    }
    await post(`/imports/${job.id}/complete`, {
      skippedCount: summary.skippedItems + summary.skippedNotes,
    });
    return summary;
  } finally {
    wipe(backupKey);
  }
}
