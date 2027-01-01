import { Download, Puzzle } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardPanel, CardTitle } from "@/components/ui/card";

/** Written beside the zip when the web image is built (apps/extension/scripts/pack.mjs). */
interface ExtensionBuild {
  version: string;
  webUrl: string;
  build: string;
  size: number;
}

async function findBuild(): Promise<ExtensionBuild | null> {
  const res = await fetch("/downloads/extension.json", { cache: "no-store" });
  // A server without the file may answer with the app's own page.
  if (!res.ok || !res.headers.get("content-type")?.includes("json")) return null;
  return (await res.json()) as ExtensionBuild;
}

function Steps({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h2 className="font-medium text-sm">{title}</h2>
      <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground text-sm">{children}</ol>
    </div>
  );
}

const Key = ({ children }: { children: ReactNode }) => (
  <strong className="font-medium text-foreground">{children}</strong>
);

/** The Chrome extension to download. Public: it holds no account and no secret. */
export function ExtensionPage() {
  const [build, setBuild] = useState<ExtensionBuild | null | "loading">("loading");
  useEffect(() => {
    findBuild()
      .catch(() => null)
      .then(setBuild);
  }, []);
  const ready = build !== "loading" && build !== null;
  return (
    <div className="flex h-full w-full flex-col items-center overflow-y-auto bg-background px-gutter py-10">
      <div className="my-auto w-full max-w-lg space-y-4">
        <div className="flex items-center justify-center gap-2">
          <img src="/minions.svg" alt="" className="size-8 rounded-lg" />
          <span className="font-semibold text-lg tracking-tight">Minions</span>
        </div>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Puzzle className="size-5" /> Chrome extension
            </CardTitle>
            <CardDescription>
              Fills and saves your logins and 2FA codes. Works in Chrome, Edge and Brave.
            </CardDescription>
          </CardHeader>
          <CardPanel className="space-y-6 pt-0">
            {build === null ? (
              <p className="text-sm">
                The extension is not available from this server. Whoever runs it needs to set
                PUBLIC_WEB_URL and deploy again.
              </p>
            ) : (
              <div className="space-y-2">
                <Button
                  className="w-full"
                  disabled={!ready}
                  render={
                    ready ? (
                      // biome-ignore lint/a11y/useAnchorContent: the button's children are its text
                      <a
                        href={`/downloads/minions-extension.zip?v=${build.build}`}
                        download="minions-extension.zip"
                      />
                    ) : undefined
                  }
                >
                  <Download /> Download extension
                </Button>
                {ready && (
                  <p className="text-center text-muted-foreground text-xs">
                    Version {build.version} ({build.build}) · {Math.ceil(build.size / 1024)} KB
                  </p>
                )}
                {ready && build.webUrl !== window.location.origin && (
                  <p className="text-destructive-foreground text-sm">
                    This copy was made for {build.webUrl} and will not work with this address. Set
                    PUBLIC_WEB_URL to {window.location.origin} and deploy again.
                  </p>
                )}
              </div>
            )}
            <Steps title="Install">
              <li>Double-click the zip to unpack it, and keep the folder somewhere permanent.</li>
              <li>
                Open <Key>chrome://extensions</Key> and turn on <Key>Developer mode</Key>.
              </li>
              <li>
                Press <Key>Load unpacked</Key> and choose the <Key>minions-extension</Key> folder.
              </li>
              <li>
                Open the extension and press <Key>Sign in with Minions app</Key>.
              </li>
            </Steps>
            <Steps title="Update">
              <li>Download and unpack the new zip, and replace the old folder with the new one.</li>
              <li>
                On <Key>chrome://extensions</Key>, press the reload arrow on Minions. You stay
                signed in.
              </li>
            </Steps>
          </CardPanel>
        </Card>
        <p className="text-center text-sm">
          <a href="/" className="text-muted-foreground underline-offset-4 hover:underline">
            Open Minions
          </a>
        </p>
      </div>
    </div>
  );
}
