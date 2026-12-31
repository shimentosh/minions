import { groupByPlatform, type VaultItemSummary } from "@minions/core";
import { ChevronLeft, ChevronRight, ChevronsUpDown } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "@/components/ui/menu";
import { PlatformMark } from "./platform-mark";

/**
 * Above an open item: the others on its platform, to switch between without
 * going back to the list. `fallback` shows when it is the only one.
 */
export function GroupSwitcher({
  items,
  id,
  onSelect,
  fallback = null,
}: {
  items: VaultItemSummary[];
  id: string;
  onSelect: (id: string) => void;
  fallback?: ReactNode;
}) {
  const group = useMemo(
    () => groupByPlatform(items).find((g) => g.items.some((i) => i.id === id)),
    [items, id],
  );
  if (!group?.platform || group.items.length < 2) return fallback;
  const { platform, items: all } = group;
  const at = all.findIndex((i) => i.id === id);
  const step = (by: number) => onSelect(all[(at + by + all.length) % all.length]!.id);
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <Menu>
        <MenuTrigger
          aria-label={`Switch ${platform.name} item`}
          className="flex h-8 min-w-0 items-center gap-2 rounded-lg border border-border pr-2 pl-1 text-sm outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40 data-popup-open:bg-accent [&>span:first-child]:size-6"
        >
          <PlatformMark platform={platform} name={platform.name} />
          <span className="truncate font-medium">{platform.name}</span>
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {at + 1} of {all.length}
          </span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        </MenuTrigger>
        <MenuPopup align="start" className="max-h-80 w-72">
          <MenuRadioGroup value={id} onValueChange={(v) => onSelect(v as string)}>
            {all.map((i) => (
              <MenuRadioItem key={i.id} value={i.id} closeOnClick>
                <span className="min-w-0">
                  <span className="block truncate">{i.name}</span>
                  {i.subtitle && i.subtitle !== i.name && (
                    <span className="block truncate text-muted-foreground text-xs">
                      {i.subtitle}
                    </span>
                  )}
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Previous ${platform.name} item`}
        title="Previous"
        onClick={() => step(-1)}
      >
        <ChevronLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`Next ${platform.name} item`}
        title="Next"
        onClick={() => step(1)}
      >
        <ChevronRight />
      </Button>
    </div>
  );
}
