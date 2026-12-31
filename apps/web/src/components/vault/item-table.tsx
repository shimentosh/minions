import {
  getItemType,
  type Platform,
  type PlatformGroup,
  type VaultItemSummary,
} from "@minions/core";
import {
  Archive,
  ArrowDown,
  ChevronRight,
  FolderKanban,
  Layers,
  Plus,
  Star,
  Users,
} from "lucide-react";
import { Fragment, useEffect } from "react";
import { create } from "zustand";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/cn";
import { timeAgo } from "@/lib/format";
import { ItemGlyph } from "@/lib/item-icons";
import type { ItemFilters } from "@/lib/queries";
import { useSelection } from "@/lib/selection";
import { useUi } from "@/lib/ui-store";
import { GroupChip, ItemMenu, useItemRow } from "./item-row";
import { PlatformMark } from "./platform-mark";
import { QuickActions } from "./quick-edit";

type Sort = NonNullable<ItemFilters["sort"]>;

/** Platforms opened or closed by hand, kept while moving around the app. */
const useOpenPlatforms = create<{
  keys: Record<string, boolean>;
  setOpen: (key: string, open: boolean) => void;
}>((set) => ({
  keys: {},
  setOpen: (key, open) => set((s) => ({ keys: { ...s.keys, [key]: open } })),
}));

const groupKey = (g: PlatformGroup<VaultItemSummary>) => g.platform?.key ?? "other";

function Row({
  item,
  list,
  active,
  onOpen,
  trash,
  compact,
  platform,
  nested,
}: {
  item: VaultItemSummary;
  list: VaultItemSummary[];
  active: boolean;
  onOpen: () => void;
  trash?: boolean;
  /** Fewer columns, for when the details panel takes half the width. */
  compact?: boolean;
  /** The platform's only account: the row stands for the platform itself. */
  platform?: Platform;
  /** One account under its platform's row, on that platform. */
  nested?: Platform | null;
}) {
  const { selected, tick, drag, rowProps } = useItemRow(item, list, onOpen);
  let title = item.name;
  let subtitle = item.subtitle;
  if (platform) {
    title = platform.name;
    if (item.name !== platform.name)
      subtitle = item.subtitle ? `${item.name} · ${item.subtitle}` : item.name;
  } else if (nested && item.subtitle && item.name === nested.name) {
    // "Figma" three times says nothing: under Figma, the account comes first.
    title = item.subtitle;
    subtitle = null;
  }
  return (
    <tr
      ref={drag.setNodeRef}
      {...rowProps}
      aria-current={active || undefined}
      className={cn(
        "group/row h-12 cursor-default select-none border-border/60 border-b outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50",
        active && "bg-accent hover:bg-accent",
        selected && "bg-primary/6 hover:bg-primary/10",
        drag.isDragging && "opacity-40",
        nested !== undefined && "animate-rise bg-muted/30",
      )}
    >
      <td className="w-10 pl-3">
        <Checkbox
          checked={selected}
          onClick={tick}
          onPointerDown={(e) => e.stopPropagation()}
          aria-label={`Select ${item.name}`}
        />
      </td>
      <td className="max-w-0 py-1.5 pr-3">
        <div className={cn("flex min-w-0 items-center gap-2.5", nested !== undefined && "pl-9")}>
          {platform ? (
            <PlatformMark platform={platform} name={platform.name} />
          ) : (
            <ItemGlyph type={item.type} className="size-7 [&_svg]:size-3.5" />
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-sm">{title}</span>
              {item.favorite && <Star className="size-3 shrink-0 fill-amber-400 text-amber-400" />}
              {!!item.sharedWith && (
                <Users
                  className="size-3 shrink-0 text-info-foreground"
                  aria-label={`Shared with ${item.sharedWith}`}
                />
              )}
              {item.environment === "Production" && (
                <span className="shrink-0 rounded bg-destructive/8 px-1 font-medium text-[10px] text-destructive-foreground">
                  PROD
                </span>
              )}
              {item.archivedAt && (
                <Archive className="size-3 shrink-0 text-muted-foreground" aria-label="Archived" />
              )}
            </div>
            {subtitle && <div className="truncate text-muted-foreground text-xs">{subtitle}</div>}
          </div>
          {!trash && <QuickActions item={item} />}
        </div>
      </td>
      <td
        className={cn(
          "hidden whitespace-nowrap pr-3 text-muted-foreground text-xs",
          !compact && "md:table-cell",
        )}
      >
        {getItemType(item.type)?.label ?? item.type}
      </td>
      <td className="hidden pr-3 lg:table-cell">
        {item.project ? (
          <GroupChip name={item.project.name} color={item.project.color} icon={FolderKanban} />
        ) : (
          <span className="text-muted-foreground/50 text-xs">—</span>
        )}
      </td>
      <td className={cn("hidden pr-3", !compact && "lg:table-cell")}>
        {item.collection ? (
          <GroupChip name={item.collection.name} color={null} icon={Layers} />
        ) : (
          <span className="text-muted-foreground/50 text-xs">—</span>
        )}
      </td>
      <td className={cn("hidden max-w-40 pr-3", !compact && "xl:table-cell")}>
        <div className="flex gap-1 overflow-hidden">
          {item.tags.slice(0, 3).map((t) => (
            <span key={t} className="shrink-0 text-muted-foreground text-xs">
              #{t}
            </span>
          ))}
        </div>
      </td>
      <td className="hidden whitespace-nowrap pr-3 text-muted-foreground text-xs tabular-nums sm:table-cell">
        {timeAgo(item.updatedAt)}
      </td>
      <td className="pr-2">
        <div className="flex justify-end">
          {!trash && platform && <AddAccount platform={platform} items={[item]} />}
          {!trash && <ItemMenu item={item} />}
        </div>
      </td>
    </tr>
  );
}

/** Starts a new login on this platform, with its name and website filled in. */
function AddAccount({ platform, items }: { platform: Platform; items: VaultItemSummary[] }) {
  const openEditor = useUi((s) => s.openEditor);
  const host =
    items.find((i) => i.type === "LOGIN" && i.host)?.host ??
    (platform.key.startsWith("site:") ? platform.key.slice(5) : null);
  const label = `Add ${platform.name} account`;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        openEditor({
          type: "LOGIN",
          name: platform.name,
          values: host ? { url: `https://${host}` } : undefined,
        });
      }}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:opacity-100"
    >
      <Plus className="size-4" />
    </button>
  );
}

/** A platform with several accounts: click to show or hide them. */
function PlatformRow({
  group: { platform, items },
  open,
  onToggle,
  trash,
  compact,
}: {
  group: PlatformGroup<VaultItemSummary>;
  open: boolean;
  onToggle: () => void;
  trash?: boolean;
  compact?: boolean;
}) {
  const ids = useSelection((s) => s.ids);
  const set = useSelection((s) => s.set);
  const all = items.every((i) => ids.has(i.id));
  const some = !all && items.some((i) => ids.has(i.id));
  const name = platform?.name ?? "Other items";
  const who = [...new Set(items.map((i) => i.username ?? i.name))].join(", ");
  const latest = items.reduce((a, b) => (a.updatedAt > b.updatedAt ? a : b)).updatedAt;
  const tickAll = () => {
    const own = new Set(items.map((i) => i.id));
    const others = [...ids].filter((id) => !own.has(id));
    set(all ? others : [...others, ...own]);
  };
  return (
    <tr
      onClick={onToggle}
      className="group/row h-12 cursor-default select-none border-border/60 border-b transition-colors hover:bg-accent/50"
    >
      <td className="w-10 pl-3">
        <Checkbox
          checked={all}
          indeterminate={some}
          onClick={(e) => e.stopPropagation()}
          onCheckedChange={tickAll}
          aria-label={`Select all in ${name}`}
        />
      </td>
      <td className="max-w-0 py-1.5 pr-3">
        {/* Its click reaches the row, which toggles. */}
        <button
          type="button"
          aria-expanded={open}
          className="flex w-full min-w-0 items-center gap-2.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          {platform ? (
            <PlatformMark platform={platform} name={name} />
          ) : (
            <ItemGlyph type="SECURE_NOTE" className="size-7 [&_svg]:size-3.5" />
          )}
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className="truncate font-medium text-sm">{name}</span>
              <span className="shrink-0 rounded-md bg-muted px-1.5 text-[11px] text-muted-foreground tabular-nums">
                {items.length}
              </span>
              <ChevronRight
                aria-hidden
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                  open && "rotate-90",
                )}
              />
            </span>
            <span className="block truncate text-muted-foreground text-xs">{who}</span>
          </span>
        </button>
      </td>
      {/* The same cells as an item's row, so the columns line up at every width. */}
      <td className={cn("hidden", !compact && "md:table-cell")} />
      <td className="hidden lg:table-cell" />
      <td className={cn("hidden", !compact && "lg:table-cell")} />
      <td className={cn("hidden", !compact && "xl:table-cell")} />
      <td className="hidden whitespace-nowrap pr-3 text-muted-foreground text-xs tabular-nums sm:table-cell">
        {timeAgo(latest)}
      </td>
      <td className="pr-2">
        <div className="flex justify-end">
          {!trash && platform && <AddAccount platform={platform} items={items} />}
        </div>
      </td>
    </tr>
  );
}

/**
 * The vault as a table, sortable by name or date: one row per item, or with
 * `groups`, one per platform that opens to the accounts on it.
 */
export function ItemTable({
  items,
  groups,
  activeId,
  onOpen,
  sort,
  onSort,
  trash,
  compact,
  expandAll,
}: {
  items: VaultItemSummary[];
  /** The same items by platform. */
  groups?: PlatformGroup<VaultItemSummary>[];
  activeId?: string;
  onOpen: (id: string) => void;
  sort: Sort;
  onSort: (sort: Sort) => void;
  trash?: boolean;
  /** Fewer columns, for when the details panel takes half the width. */
  compact?: boolean;
  /** Platforms start open (a search: the matches should be in view). */
  expandAll?: boolean;
}) {
  const ids = useSelection((s) => s.ids);
  const set = useSelection((s) => s.set);
  const clear = useSelection((s) => s.clear);
  const openKeys = useOpenPlatforms((s) => s.keys);
  const setOpen = useOpenPlatforms((s) => s.setOpen);
  // Opening an item (also one just added) shows where it sits.
  const activeGroup = groups?.find((g) => g.items.some((i) => i.id === activeId));
  const activeKey = activeGroup && groupKey(activeGroup);
  useEffect(() => {
    if (activeId && activeKey) setOpen(activeKey, true);
  }, [activeId, activeKey, setOpen]);
  const all = items.length > 0 && items.every((i) => ids.has(i.id));
  const some = !all && items.some((i) => ids.has(i.id));

  const head = (label: string, key?: Sort, className?: string) => (
    <th
      className={cn(
        "h-9 whitespace-nowrap pr-3 text-left font-medium text-muted-foreground text-xs",
        className,
      )}
    >
      {key ? (
        <button
          type="button"
          onClick={() => onSort(key)}
          className={cn(
            "inline-flex items-center gap-1 hover:text-foreground",
            sort === key && "text-foreground",
          )}
        >
          {label}
          {sort === key && <ArrowDown className="size-3" />}
        </button>
      ) : (
        label
      )}
    </th>
  );

  // Shift-click ranges and drags follow the order on screen.
  const list = groups ? groups.flatMap((g) => g.items) : items;
  const row = (item: VaultItemSummary, as?: { platform?: Platform; nested?: Platform | null }) => (
    <Row
      key={item.id}
      item={item}
      list={list}
      active={item.id === activeId}
      onOpen={() => onOpen(item.id)}
      trash={trash}
      compact={compact}
      {...as}
    />
  );

  return (
    <table className="w-full table-fixed text-sm">
      <colgroup>
        <col className="w-10" />
        <col />
        <col className={cn("hidden w-32", !compact && "md:table-column")} />
        <col className="hidden w-44 lg:table-column" />
        <col className={cn("hidden w-36", !compact && "lg:table-column")} />
        <col className={cn("hidden w-40", !compact && "xl:table-column")} />
        <col className="hidden w-28 sm:table-column" />
        <col className={groups ? "w-18" : "w-10"} />
      </colgroup>
      <thead className="sticky top-0 z-10 bg-card">
        <tr className="border-border border-b">
          <th className="w-10 pl-3">
            <Checkbox
              checked={all}
              indeterminate={some}
              onCheckedChange={() => (all ? clear() : set(items.map((i) => i.id)))}
              aria-label="Select all"
            />
          </th>
          {head("Name", "name")}
          {head("Type", undefined, compact ? "hidden" : "hidden md:table-cell")}
          {head("Project", undefined, "hidden lg:table-cell")}
          {head("Collection", undefined, compact ? "hidden" : "hidden lg:table-cell")}
          {head("Tags", undefined, compact ? "hidden" : "hidden xl:table-cell")}
          {head("Updated", "updated", "hidden sm:table-cell")}
          <th />
        </tr>
      </thead>
      <tbody>
        {groups
          ? groups.map((g) => {
              // Nothing here has a platform (the Notes tab): no point in one big group.
              if (!g.platform && groups.length === 1) return g.items.map((item) => row(item));
              if (g.platform && g.items.length === 1)
                return row(g.items[0]!, { platform: g.platform });
              const key = groupKey(g);
              const open = groups.length === 1 || (openKeys[key] ?? !!expandAll);
              return (
                <Fragment key={key}>
                  <PlatformRow
                    group={g}
                    open={open}
                    onToggle={() => setOpen(key, !open)}
                    trash={trash}
                    compact={compact}
                  />
                  {open && g.items.map((item) => row(item, { nested: g.platform }))}
                </Fragment>
              );
            })
          : items.map((item) => row(item))}
      </tbody>
    </table>
  );
}
