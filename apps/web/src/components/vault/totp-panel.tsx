import { platformOf } from "@minions/core";
import { Link } from "@tanstack/react-router";
import { Maximize2, Plus, SearchIcon, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { searchTotp, useTotpItems, useTotpRows } from "@/lib/totp-items";
import { useUi } from "@/lib/ui-store";
import { PlatformMark } from "./platform-mark";
import { TotpCode } from "./totp-code";
import { RemoveTotp } from "./totp-remove";
import { ExportTotp, ImportTotp } from "./totp-transfer";

const OPEN_KEY = "minions-vault-2fa";

/**
 * Whether the vault shows its 2FA codes beside the list: when there are any,
 * until someone opens or closes the panel. That choice is remembered here.
 */
export function useTotpPanel() {
  const { data } = useTotpRows();
  const [chosen, setState] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem(OPEN_KEY);
      return saved ? saved === "open" : null;
    } catch {
      return null;
    }
  });
  const open = chosen ?? !!data?.length;
  const setOpen = (v: boolean) => {
    setState(v);
    try {
      localStorage.setItem(OPEN_KEY, v ? "open" : "closed");
    } catch {
      // Private mode: the choice lasts for this visit only.
    }
  };
  return { open, setOpen };
}

/** Live 2FA codes at the right of the vault, one click to copy. Wide screens only. */
export function TotpPanel({
  onOpenItem,
  onClose,
}: {
  onOpenItem: (id: string) => void;
  onClose: () => void;
}) {
  const { rows: all, secrets, ready, isLoading } = useTotpItems();
  const [q, setQ] = useState("");
  const rows = useMemo(() => searchTotp(all, q), [all, q]);
  const openEditor = useUi((s) => s.openEditor);
  return (
    <aside
      aria-label="2FA codes"
      className="hidden w-72 shrink-0 flex-col border-border border-l lg:flex xl:w-80"
    >
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-border border-b pr-1.5 pl-3">
        <span className="mr-auto font-medium text-xs">
          2FA codes{" "}
          {all.length > 0 && (
            <span className="text-muted-foreground tabular-nums">{all.length}</span>
          )}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Add 2FA"
          title="Add 2FA"
          onClick={() => openEditor({ type: "TOTP" })}
        >
          <Plus />
        </Button>
        <ImportTotp iconOnly />
        {all.length > 0 && <ExportTotp iconOnly />}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Open Authenticator"
          title="Open Authenticator"
          render={<Link to="/authenticator" />}
        >
          <Maximize2 />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Hide 2FA codes"
          title="Hide 2FA codes"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      {all.length > 6 && (
        <div className="relative border-border border-b p-2">
          <SearchIcon className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-4.5 z-10 size-3.5 text-muted-foreground/70" />
          <Input
            size="sm"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search codes…"
            aria-label="Search codes"
            className="ps-7"
          />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading && (
          <div className="space-y-1 p-2">
            {["a", "b", "c", "d"].map((k) => (
              <Skeleton key={k} className="h-14 rounded-lg" />
            ))}
          </div>
        )}
        {!isLoading && rows.length === 0 && (
          <p className="p-4 text-muted-foreground text-xs leading-relaxed">
            {q
              ? "No matches."
              : "No 2FA codes yet. Add a secret with +, or import QR screenshots or a text file from your authenticator app."}
          </p>
        )}
        <ul>
          {rows.map((r) => (
            <li
              key={r.id}
              className="flex gap-2.5 border-border/60 border-b px-3 py-2.5 last:border-b-0"
            >
              <PlatformMark platform={platformOf(r)} name={r.name} />
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => onOpenItem(r.id)}
                  className="block w-full truncate text-left text-xs hover:underline"
                >
                  <span className="font-medium">{r.name}</span>
                  {r.subtitle && r.subtitle !== r.name && (
                    <span className="text-muted-foreground"> · {r.subtitle}</span>
                  )}
                </button>
                {secrets[r.id] ? (
                  <TotpCode secret={secrets[r.id]!} itemId={r.id} compact />
                ) : (
                  <span className="text-muted-foreground text-xs">
                    {ready ? "Couldn't decrypt" : "…"}
                  </span>
                )}
              </div>
              <RemoveTotp row={r} />
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
