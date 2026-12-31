import type { Prisma } from "../generated/prisma/client";

/**
 * A complete backup that is still encrypted end to end: field values,
 * versions and note bodies stay as envelopes, and the wrapped keys plus KDF
 * parameters are included so the master password alone restores it.
 *
 * `files` lists the encrypted page files; their bytes are not in here. The
 * cloud backup (cloud-backup/) puts them beside it in a zip.
 */
export async function backupSnapshot<K>(db: Prisma.TransactionClient, vaultId: string, keys: K) {
  // One at a time: inside a transaction they share one connection.
  const items = await db.vaultItem.findMany({
    where: { vaultId },
    include: {
      fields: { orderBy: { position: "asc" } },
      versions: true,
      tags: { include: { tag: true } },
      usedBy: true,
    },
  });
  const notes = await db.note.findMany({
    where: { vaultId },
    include: { tags: { include: { tag: true } } },
  });
  // Pages: wrapped page keys and envelopes.
  const pages = await db.page.findMany({
    where: { vaultId },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: {
      id: true,
      parentId: true,
      position: true,
      kind: true,
      protectedKey: true,
      metaEnc: true,
      contentEnc: true,
      favorite: true,
      archivedAt: true,
      deletedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  const projects = await db.project.findMany({ where: { vaultId } });
  const collections = await db.collection.findMany({ where: { vaultId } });
  const tags = await db.tag.findMany({ where: { vaultId } });
  const relations = await db.vaultItemRelation.findMany({ where: { from: { vaultId } } });
  const files = await db.pageFile.findMany({
    where: { vaultId },
    orderBy: { id: "asc" },
    select: { id: true, pageId: true, metaEnc: true, size: true },
  });
  return {
    format: "minions-encrypted-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    keys,
    projects: projects.map(({ id, name, description, color, archivedAt }) => ({
      id,
      name,
      description,
      color,
      archivedAt,
    })),
    collections: collections.map(({ id, name, description, color }) => ({
      id,
      name,
      description,
      color,
    })),
    tags: tags.map(({ id, name }) => ({ id, name })),
    items: items.map((i) => ({
      id: i.id,
      type: i.type,
      name: i.name,
      description: i.description,
      projectId: i.projectId,
      collectionId: i.collectionId,
      favorite: i.favorite,
      archivedAt: i.archivedAt,
      metadata: i.metadata,
      tags: i.tags.map((t) => t.tag.name),
      usedByProjectIds: i.usedBy.map((u) => u.projectId),
      // Items shared with people: their own key, wrapped by the vault key. Fields are under it.
      protectedItemKey: i.protectedItemKey,
      fields: i.fields.map(({ key, label, kind, sensitive, value }) => ({
        key,
        label,
        kind,
        sensitive,
        value,
      })),
      versions: i.versions.map(({ revision, fields, changedKeys, createdAt }) => ({
        revision,
        fields,
        changedKeys,
        createdAt,
      })),
      deletedAt: i.deletedAt,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
    })),
    notes: notes.map((n) => ({
      id: n.id,
      title: n.title,
      contentEnc: n.contentEnc,
      projectId: n.projectId,
      collectionId: n.collectionId,
      pinned: n.pinned,
      favorite: n.favorite,
      archivedAt: n.archivedAt,
      deletedAt: n.deletedAt,
      tags: n.tags.map((t) => t.tag.name),
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
    })),
    pages,
    files,
    relations: relations.map(({ fromItemId, toItemId, kind }) => ({
      fromItemId,
      toItemId,
      kind,
    })),
  };
}
