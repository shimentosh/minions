import { type Platform, platformSite } from "@minions/core";
import { useState } from "react";
import { useSiteIcon } from "@/lib/site-icons";

/** The platform's own icon, or its initial when the site has none to give. */
export function PlatformMark({ platform, name }: { platform: Platform | null; name: string }) {
  const icon = useSiteIcon(platform && platformSite(platform));
  const [broken, setBroken] = useState<string | null>(null);
  if (icon && icon !== broken)
    return (
      // On white in both themes: many icons are black on nothing.
      <span className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-white">
        <img
          src={icon}
          alt=""
          draggable={false}
          // Some SVG icons turn white in dark mode; the tile behind stays white.
          className="size-5 object-contain [color-scheme:light]"
          onError={() => setBroken(icon)}
        />
      </span>
    );
  return (
    <span
      aria-hidden
      className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-muted font-semibold text-foreground/80 text-xs"
    >
      {[...name][0]?.toUpperCase()}
    </span>
  );
}
