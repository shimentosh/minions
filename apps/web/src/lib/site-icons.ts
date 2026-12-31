import type { SiteIcons } from "@minions/core";
import { useEffect, useSyncExternalStore } from "react";
import { post } from "./api";
import { onVaultClosed } from "./session";

/**
 * Website icons, asked for together as rows appear and held in memory only:
 * on disk they would say which sites are in a locked vault. The server keeps
 * them, so each site is fetched once.
 */

const POLL_MS = 1500;
/** A slow site shows its initial until the next visit. */
const MAX_POLLS = 20;
const BATCH = 200;

const icons = new Map<string, string>();
const asked = new Set<string>();
let queue = new Set<string>();
let timer: number | undefined;
let polls = 0;
/** Answers from before a lock are dropped. */
let round = 0;
const listeners = new Set<() => void>();

function schedule(ms: number) {
  timer ??= window.setTimeout(() => void flush(), ms);
}

async function flush() {
  timer = undefined;
  const mine = round;
  const domains = [...queue].slice(0, BATCH);
  queue = new Set([...queue].slice(BATCH));
  if (!domains.length) return;
  try {
    const res = await post<SiteIcons>("/site-icons", { domains });
    if (mine !== round) return;
    for (const [domain, url] of Object.entries(res.icons)) icons.set(domain, url);
    if (Object.keys(res.icons).length) for (const l of listeners) l();
    if (res.pending.length && polls++ < MAX_POLLS) for (const d of res.pending) queue.add(d);
  } catch {
    // The initials stay; a later visit asks again.
    if (mine === round) for (const d of domains) asked.delete(d);
  }
  if (queue.size) schedule(POLL_MS);
}

onVaultClosed(() => {
  round++;
  window.clearTimeout(timer);
  timer = undefined;
  polls = 0;
  icons.clear();
  asked.clear();
  queue.clear();
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The icon of a website as a data: URL, or null while there is none. */
export function useSiteIcon(domain: string | null): string | null {
  useEffect(() => {
    if (!domain || asked.has(domain)) return;
    asked.add(domain);
    queue.add(domain);
    polls = 0;
    schedule(30);
  }, [domain]);
  return useSyncExternalStore(subscribe, () => (domain ? (icons.get(domain) ?? null) : null));
}
