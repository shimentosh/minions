import { type PlatformGroup, platformOf, type VaultItemSummary } from "@minions/core";
import { Copy, X } from "lucide-react";
import { useMemo } from "react";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/cn";
import { copyMainSecret, mainSecret } from "@/lib/item-patch";
import { useRegularItems } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { PlatformMark } from "./platform-mark";

/** Most people's everyday sites, in the order they are offered. Only ones in the vault show. */
const POPULAR = [
  "google.com",
  "instagram.com",
  "facebook.com",
  "whatsapp.com",
  "x.com",
  "linkedin.com",
  "tiktok.com",
  "microsoft.com",
  "apple.com",
  "github.com",
  "amazon.com",
  "openai.com",
  "figma.com",
  "slack.com",
  "discord.com",
  "telegram.org",
  "notion.so",
  "netflix.com",
  "spotify.com",
  "paypal.com",
  "canva.com",
  "adobe.com",
  "reddit.com",
  "pinterest.com",
  "dropbox.com",
  "zoom.us",
].map((d) => `site:${d}`);
const TILES = 12;

type Group = PlatformGroup<VaultItemSummary>;

/** Popular platforms first, then the ones with the most accounts. */
function topPlatforms(groups: Group[]): Group[] {
  const rank = (g: Group) => {
    const i = POPULAR.indexOf(g.platform!.key);
    return i < 0 ? POPULAR.length : i;
  };
  return groups
    .filter((g) => g.platform && (rank(g) < POPULAR.length || g.items.length > 1))
    .sort((a, b) => rank(a) - rank(b) || b.items.length - a.items.length)
    .slice(0, TILES);
}

/** Above the vault's list: what was used again and again this week, and the big platforms. */
export function QuickAccess({
  groups,
  only,
  onOnly,
  onOpen,
}: {
  groups: Group[];
  /** The platform the list is narrowed to. */
  only: string | null;
  onOnly: (key: string | null) => void;
  onOpen: (id: string) => void;
}) {
  const { data: regular } = useRegularItems();
  const platforms = useMemo(() => topPlatforms(groups), [groups]);
  if (!regular?.length && !platforms.length) return null;
  return (
    <>
      {!!regular?.length && (
        <section
          aria-label="Used regularly"
          className="rounded-xl border border-border bg-card p-4"
        >
          <h2 className="mb-3 font-medium text-sm">
            Used regularly{" "}
            <span className="font-normal text-muted-foreground text-xs">· last 7 days</span>
          </h2>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
            {regular.map((item) => (
              <RegularCard key={item.id} item={item} onOpen={() => onOpen(item.id)} />
            ))}
          </ul>
        </section>
      )}
      {!!platforms.length && (
        <section
          aria-label="Popular platforms"
          className="rounded-xl border border-border bg-card p-4"
        >
          <h2 className="mb-3 font-medium text-sm">Popular platforms</h2>
          <div className="flex flex-wrap gap-2">
            {platforms.map(({ platform, items }) => {
              const active = only === platform!.key;
              return (
                <button
                  key={platform!.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    if (items.length === 1) onOpen(items[0]!.id);
                    else onOnly(active ? null : platform!.key);
                  }}
                  className={cn(
                    "flex h-9 items-center gap-2 rounded-lg border border-border pr-2.5 pl-1 text-sm outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/40",
                    active && "border-primary/40 bg-accent",
                  )}
                >
                  <PlatformMark platform={platform} name={platform!.name} />
                  <span className="max-w-32 truncate">{platform!.name}</span>
                  {items.length > 1 && (
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {items.length}
                    </span>
                  )}
                  {active && <X aria-hidden className="size-3.5 text-muted-foreground" />}
                </button>
              );
            })}
          </div>
        </section>
      )}
    </>
  );
}

function RegularCard({ item, onOpen }: { item: VaultItemSummary; onOpen: () => void }) {
  const platform = platformOf(item);
  const secret = mainSecret(item.type);
  return (
    <li className="flex min-w-0 items-center rounded-lg border border-border pr-1 transition-colors hover:bg-accent/60">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <PlatformMark platform={platform} name={platform?.name ?? item.name} />
        <span className="min-w-0">
          <span className="block truncate font-medium text-sm">{item.name}</span>
          <span className="block truncate text-muted-foreground text-xs">
            {item.subtitle ?? " "}
          </span>
        </span>
      </button>
      {secret && (
        <button
          type="button"
          title={`Copy ${secret.name}`}
          aria-label={`Copy ${secret.name}: ${item.name}`}
          onClick={() =>
            void copyMainSecret(item).catch((e: unknown) => toast.error(errorMessage(e)))
          }
          className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <Copy className="size-3.5" />
        </button>
      )}
    </li>
  );
}
