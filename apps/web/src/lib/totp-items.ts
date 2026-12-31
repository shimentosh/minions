import type { ItemField } from "@minions/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { get } from "./api";
import { openPersonalItem } from "./people-sharing";
import { useSession } from "./session";
import { revealField } from "./vault-crypto";

export interface TotpRow {
  id: string;
  name: string;
  type: string;
  subtitle: string | null;
  host: string | null;
  provider: string | null;
  favorite: boolean;
  /** Set for items shared with people: their own key, wrapped by the vault key. */
  protectedItemKey: string | null;
  field: ItemField;
}

export async function decryptTotp(row: TotpRow): Promise<string> {
  await openPersonalItem(row);
  return revealField(row.id, row.field);
}

/** Everything with a 2FA secret, still encrypted. */
export function useTotpRows() {
  const unlocked = useSession((s) => s.status === "unlocked");
  return useQuery({
    queryKey: ["totp-items"],
    queryFn: () => get<TotpRow[]>("/vault/items/totp"),
    enabled: unlocked,
    staleTime: 0,
  });
}

/**
 * Everything in the vault with a 2FA secret, favorites first. Secrets are
 * decrypted on this device while something shows them, and dropped after.
 */
export function useTotpItems() {
  const { data, isLoading } = useTotpRows();
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!data) return;
    let alive = true;
    void (async () => {
      const out: Record<string, string> = {};
      for (const row of data) {
        try {
          out[row.id] = await decryptTotp(row);
        } catch {
          /* shown as unreadable */
        }
      }
      if (!alive) return;
      setSecrets(out);
      setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [data]);

  const rows = useMemo(
    () =>
      [...(data ?? [])].sort(
        (a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name),
      ),
    [data],
  );
  return { rows, secrets, ready, isLoading };
}

export function searchTotp(rows: TotpRow[], q: string): TotpRow[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter((r) => `${r.name} ${r.subtitle ?? ""}`.toLowerCase().includes(needle));
}
