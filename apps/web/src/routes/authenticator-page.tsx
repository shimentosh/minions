import { platformOf } from "@minions/core";
import { Link } from "@tanstack/react-router";
import { Plus, SearchIcon, Star, Timer } from "lucide-react";
import { useMemo, useState } from "react";
import { Page, PageBody } from "@/components/layout/page";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { PlatformMark } from "@/components/vault/platform-mark";
import { TotpCode } from "@/components/vault/totp-code";
import { RemoveTotp } from "@/components/vault/totp-remove";
import { ExportTotp, ImportTotp } from "@/components/vault/totp-transfer";
import { searchTotp, useTotpItems } from "@/lib/totp-items";
import { useUi } from "@/lib/ui-store";

/** Every 2FA code in the vault, live, like an authenticator app. */
export function AuthenticatorPage() {
  const openEditor = useUi((s) => s.openEditor);
  const [q, setQ] = useState("");
  const { rows: all, secrets, ready, isLoading } = useTotpItems();
  const rows = useMemo(() => searchTotp(all, q), [all, q]);

  return (
    <Page title="Authenticator">
      <PageBody
        title="Authenticator"
        subtitle="Your 2FA codes, live. Click a code to copy it."
        actions={
          <>
            <ImportTotp />
            {all.length > 0 && <ExportTotp />}
            <Button size="sm" onClick={() => openEditor({ type: "TOTP" })}>
              <Plus /> Add 2FA
            </Button>
          </>
        }
      >
        <div className="relative max-w-sm">
          <SearchIcon className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-2.5 z-10 size-4 text-muted-foreground/70" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search accounts…"
            className="ps-8"
          />
        </div>
        {isLoading && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {["a", "b", "c"].map((k) => (
              <Skeleton key={k} className="h-28 rounded-xl" />
            ))}
          </div>
        )}
        {!isLoading && rows.length === 0 && (
          <Empty className="rounded-xl border py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Timer />
              </EmptyMedia>
              <EmptyTitle>{q ? "No matches" : "No 2FA codes yet"}</EmptyTitle>
              <EmptyDescription>
                Add a 2FA secret to any login, paste a QR screenshot, or import everything from
                Google Authenticator (Transfer accounts → Export, then screenshot the QR codes), or
                a text file exported from another app.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((r) => (
            <div
              key={r.id}
              className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4"
            >
              <div className="flex items-center gap-2.5">
                <PlatformMark platform={platformOf(r)} name={r.name} />
                <Link
                  to="/vault"
                  search={{ item: r.id }}
                  className="min-w-0 flex-1 hover:underline"
                >
                  <span className="flex items-center gap-1">
                    <span className="truncate font-medium text-sm">{r.name}</span>
                    {r.favorite && (
                      <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" />
                    )}
                  </span>
                  {r.subtitle && (
                    <span className="block truncate text-muted-foreground text-xs">
                      {r.subtitle}
                    </span>
                  )}
                </Link>
                <RemoveTotp row={r} />
              </div>
              {secrets[r.id] ? (
                <TotpCode secret={secrets[r.id]!} itemId={r.id} />
              ) : (
                <span className="text-muted-foreground text-sm">
                  {ready ? "Couldn't decrypt" : "…"}
                </span>
              )}
            </div>
          ))}
        </div>
      </PageBody>
    </Page>
  );
}
