import type { VaultItemDetail, VaultItemSummary } from "@minions/core";
import { del, get, post, put } from "./api";
import { asRequest } from "./item-patch";
import type { TotpRow } from "./totp-items";

/**
 * Deletes a 2FA code and returns how to undo it. An item that is only a code
 * goes to the trash; any other item loses the code and keeps the rest.
 */
export async function removeTotp(row: TotpRow): Promise<() => Promise<unknown>> {
  const path = `/vault/items/${row.id}`;
  if (row.type === "TOTP") {
    await del(path);
    return () => post(`${path}/restore`);
  }
  const before = asRequest(await get<VaultItemDetail>(path));
  const saved = await put<VaultItemSummary>(path, {
    ...before,
    fields: before.fields.filter((f) => f.key !== row.field.key),
  });
  // Based on the save above: a newer edit is refused, not overwritten.
  return () => put(path, { ...before, revision: saved.revision });
}
