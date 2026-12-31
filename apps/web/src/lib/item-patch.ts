import {
  aad,
  CUSTOM_FIELD_PREFIX,
  encryptString,
  estimateStrength,
  getItemType,
  secretFingerprint,
  type UpsertItemRequest,
  type VaultItemDetail,
  type VaultItemSummary,
} from "@minions/core";
import { put } from "./api";
import { copySecret } from "./clipboard";
import { loadPersonalItem } from "./people-sharing";
import { requireVaultKey } from "./session";
import { toast } from "./toast";
import { keyFor, revealField } from "./vault-crypto";

/** An item as it is, ready to save again. Envelopes are reused, so nothing is decrypted. */
export function asRequest(item: VaultItemDetail): UpsertItemRequest {
  return {
    id: item.id,
    type: item.type,
    name: item.name,
    description: item.description,
    projectId: item.project?.id ?? null,
    collectionId: item.collection?.id ?? null,
    favorite: item.favorite,
    tags: item.tags,
    usedByProjectIds: item.usedBy.map((p) => p.id),
    fields: item.fields.map(({ key, value, sensitive, label, kind }) => ({
      key,
      value,
      sensitive,
      ...(key.startsWith(CUSTOM_FIELD_PREFIX) ? { label, kind: kind ?? "text" } : {}),
    })),
    revision: item.revision,
  };
}

/** Changes one secret of a personal item and leaves the rest alone. The old value goes to its history. */
export async function setSecretField(itemId: string, key: string, value: string) {
  const item = await loadPersonalItem(itemId);
  const body = asRequest(item);
  const field = {
    key,
    value: await encryptString(keyFor(itemId), value, aad.field(itemId, key)),
    sensitive: true,
  };
  const at = body.fields.findIndex((f) => f.key === key);
  if (at < 0) body.fields.push(field);
  else body.fields[at] = field;
  if (key === getItemType(item.type)?.passwordField)
    body.signals = {
      passwordStrength: estimateStrength(value).score,
      passwordFingerprint: await secretFingerprint(requireVaultKey(), value),
    };
  return put<VaultItemSummary>(`/vault/items/${itemId}`, body);
}

/** Copies an item's password (or API key, or whatever its main secret is) without opening it. */
export async function copyMainSecret(item: Pick<VaultItemSummary, "id" | "type">) {
  const secret = mainSecret(item.type);
  if (!secret) return;
  const field = (await loadPersonalItem(item.id)).fields.find((f) => f.key === secret.key);
  if (!field) {
    toast.error(`No ${secret.name} is saved here`);
    return;
  }
  await copySecret(await revealField(item.id, field), {
    label: secret.label,
    itemId: item.id,
    field: secret.key,
  });
}

/** The main secret of an item type, and what to call it. */
export function mainSecret(type: string) {
  const def = getItemType(type);
  const field = def?.fields.find((f) => f.key === def.passwordField);
  if (!field) return null;
  // "API key" keeps its capitals mid-sentence; "Password" does not.
  const name = /^[A-Z]{2}/.test(field.label) ? field.label : field.label.toLowerCase();
  return { key: field.key, label: field.label, name, generate: !!field.generate };
}
