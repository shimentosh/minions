/**
 * The one thing the extension keeps across browser restarts: which account it
 * is signed in to and that session's token, so it stays connected and only
 * needs unlocking. Never a key or a secret: a token alone opens nothing, the
 * server still wants the vault unlocked, and the vault key never touches disk.
 *
 * Held in the extension origin's IndexedDB, not chrome.storage.local, which
 * content scripts on every website can read.
 */

export interface SignedIn {
  token: string;
  email: string;
  userId: string;
  name?: string;
  /** Connected through the Minions web app (unlocks again whenever it does). */
  linked?: boolean;
}

const DB = "minions";
const STORE = "kv";
const KEY = "signedIn";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = fn(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const persisted = {
  async get(): Promise<SignedIn | null> {
    const v = await run<SignedIn | undefined>("readonly", (s) => s.get(KEY)).catch(() => undefined);
    return v && typeof v.token === "string" ? v : null;
  },
  async set(v: SignedIn) {
    await run("readwrite", (s) => s.put(v, KEY));
  },
  async clear() {
    await run("readwrite", (s) => s.delete(KEY)).catch(() => undefined);
  },
};

// ─── Kept open on this computer ──────────────────────────────────────────────
// Only when the user chose it ("Stay open on this device" in the app, or
// "Remember on this computer" here). The vault keys are encrypted twice: under
// a key the server gives only to this session, while it is unlocked and not
// revoked, together with this browser's device cookie; and under an AES key
// that script cannot read out (a non-extractable CryptoKey). Both boxes are in
// this extension's own IndexedDB; locking or signing out deletes them. A copy
// of these files opens nothing without the cookie, which Chrome encrypts with
// the operating system's key store on macOS and Windows. It does not protect
// against someone using this computer account: that is the trade-off the user
// chose for not typing the master password again.

export interface RememberedKeys {
  userId: string;
  vaultId: string;
  vaultKey: string;
  privateKey: string | null;
}

const DEVICE_KEY = "deviceKey";
const REMEMBERED = "remembered";

const serverBox = (secret: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt", "decrypt"]);

export const remembered = {
  /** Whether anything is kept, without opening it. */
  async any(): Promise<boolean> {
    return !!(await run("readonly", (s) => s.get(REMEMBERED)).catch(() => undefined));
  },
  async save(v: RememberedKeys, secret: Uint8Array<ArrayBuffer>) {
    let key = await run<CryptoKey | undefined>("readonly", (s) => s.get(DEVICE_KEY));
    if (!key) {
      key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]);
      await run("readwrite", (s) => s.put(key, DEVICE_KEY));
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const inner = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      await serverBox(secret),
      new TextEncoder().encode(JSON.stringify(v)),
    );
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, inner);
    await run("readwrite", (s) => s.put({ iv, data }, REMEMBERED));
  },
  async load(secret: Uint8Array<ArrayBuffer>): Promise<RememberedKeys | null> {
    const key = await run<CryptoKey | undefined>("readonly", (s) => s.get(DEVICE_KEY)).catch(
      () => undefined,
    );
    const box = await run<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer } | undefined>(
      "readonly",
      (s) => s.get(REMEMBERED),
    ).catch(() => undefined);
    if (!key || !box) return null;
    try {
      const alg = { name: "AES-GCM", iv: box.iv };
      const inner = await crypto.subtle.decrypt(alg, key, box.data);
      const plain = await crypto.subtle.decrypt(alg, await serverBox(secret), inner);
      return JSON.parse(new TextDecoder().decode(plain)) as RememberedKeys;
    } catch {
      return null;
    }
  },
  async clear() {
    await run("readwrite", (s) => s.delete(REMEMBERED)).catch(() => undefined);
    await run("readwrite", (s) => s.delete(DEVICE_KEY)).catch(() => undefined);
  },
};
