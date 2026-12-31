import { ApiError, post } from "./api";

/**
 * "Stay open on this device": the vault keys, kept encrypted in this browser
 * so a reload or a restart does not ask for the master password.
 *
 * They are encrypted twice. Inside, under a key the server gives only to this
 * session, while it is unlocked and not revoked, together with this browser's
 * HttpOnly device cookie. Outside, under a CryptoKey that script cannot read
 * out. A copy of the stored data opens nothing without the cookies; revoking
 * the device, locking, or changing the vault key makes it useless for good.
 *
 * It does not protect against someone using this browser: that is the
 * trade-off of the setting, which is off unless chosen.
 */

export interface KeptKeys {
  userId: string;
  vaultId: string;
  vaultKey: string;
  privateKey: string | null;
}

interface Box {
  key: CryptoKey;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

const DB = "minions-device";
const STORE = "kv";
const BOX = "keys";

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Writes and deletes in turn, so a lock always has the last word. */
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const next = last.then(fn, fn);
  last = next.catch(() => undefined);
  return next;
}

/**
 * The server's half. It depends on a device cookie, set by the first call, so
 * it is asked for until two answers agree (the extension may be doing the same
 * at this moment). Null when cookies do not stick.
 */
async function serverKey(): Promise<CryptoKey | null> {
  let previous = "";
  for (let i = 0; i < 4; i++) {
    const { key } = await post<{ key: string }>("/vault/device-key");
    if (key === previous) {
      const raw = Uint8Array.from(atob(key), (c) => c.charCodeAt(0));
      return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
    }
    previous = key;
  }
  return null;
}

/** Keeps the keys, unless `still` says otherwise once the server has answered. */
export async function keepKeys(v: KeptKeys, still: () => boolean): Promise<boolean> {
  const inner = await serverKey();
  if (!inner) return false;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const alg = { name: "AES-GCM", iv };
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const plain = new TextEncoder().encode(JSON.stringify(v));
  const data = await crypto.subtle.encrypt(
    alg,
    key,
    await crypto.subtle.encrypt(alg, inner, plain),
  );
  plain.fill(0);
  return inTurn(async () => {
    if (!still()) return false;
    await run("readwrite", (s) => s.put({ key, iv, data } satisfies Box, BOX));
    return true;
  });
}

/** The kept keys, or null. What can no longer be opened is deleted; offline, it is left. */
export async function loadKeptKeys(): Promise<KeptKeys | null> {
  const read = () => run<Box | undefined>("readonly", (s) => s.get(BOX));
  const box = await inTurn(read);
  if (!box) return null;
  try {
    const inner = await serverKey();
    if (!inner) throw new Error("No device cookie");
    const alg = { name: "AES-GCM", iv: box.iv };
    const plain = await crypto.subtle.decrypt(
      alg,
      inner,
      await crypto.subtle.decrypt(alg, box.key, box.data),
    );
    // Locked in another tab while the server was answering: that stands.
    if (!(await inTurn(read))) return null;
    return JSON.parse(new TextDecoder().decode(plain)) as KeptKeys;
  } catch (e) {
    if (!(e instanceof ApiError)) await forgetKeys();
    return null;
  }
}

export function forgetKeys(): Promise<void> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return inTurn(() => run<void>("readwrite", (s) => s.delete(BOX))).catch(() => undefined);
}
