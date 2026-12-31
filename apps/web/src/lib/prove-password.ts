import { deriveMasterKeys, type VaultKeys, wipe } from "@minions/core";
import { get } from "./api";

/** Derives the auth key from the master password, to prove it to the server. */
export async function proveMasterPassword(password: string): Promise<string> {
  const { kdf } = await get<Pick<VaultKeys, "kdf">>("/vault/kdf");
  const { authKey, stretchedKey } = await deriveMasterKeys(password, kdf);
  wipe(stretchedKey);
  return authKey;
}
