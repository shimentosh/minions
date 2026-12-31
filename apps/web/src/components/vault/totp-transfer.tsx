import { aad, encryptString, type ItemField, parseTotp } from "@minions/core";
import { ChevronLeft, ChevronRight, Download, FileUp, Upload } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import { PasswordInput } from "@/components/auth/auth-screens";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { errorMessage, get, post } from "@/lib/api";
import { proveMasterPassword } from "@/lib/prove-password";
import { useInvalidateVault } from "@/lib/queries";
import { requireVaultKey } from "@/lib/session";
import { toast } from "@/lib/toast";
import { decryptTotp, type TotpRow } from "@/lib/totp-items";
import {
  accountsInFile,
  fitsGoogle,
  googleMigrationUris,
  type TotpAccount,
  toAccount,
  totpIdentity,
} from "@/lib/totp-transfer";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Adds 2FA accounts from other apps. Ones already in the vault are skipped. */
export function ImportTotp({ iconOnly }: { iconOnly?: boolean }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const invalidate = useInvalidateVault();
  const [busy, setBusy] = useState(false);

  async function run(files: File[]) {
    setBusy(true);
    let added = 0;
    let skipped = 0;
    try {
      const have = new Set<string>();
      for (const row of await get<TotpRow[]>("/vault/items/totp"))
        await decryptTotp(row)
          .then((s) => have.add(totpIdentity(s)))
          .catch(() => undefined);
      for (const file of files) {
        for (const a of await accountsInFile(file)) {
          const identity = totpIdentity(a.uri);
          if (have.has(identity)) {
            skipped++;
            continue;
          }
          const id = crypto.randomUUID();
          const fields: ItemField[] = [
            {
              key: "totp",
              value: await encryptString(requireVaultKey(), a.uri, aad.field(id, "totp")),
              sensitive: true,
            },
          ];
          if (a.issuer) fields.push({ key: "issuer", value: a.issuer, sensitive: false });
          if (a.account) fields.push({ key: "account", value: a.account, sensitive: false });
          await post("/vault/items", {
            id,
            type: "TOTP",
            name: a.issuer || a.account || "Authenticator",
            fields,
            tags: ["2fa"],
          });
          have.add(identity);
          added++;
        }
      }
      if (added)
        toast.success(
          `Added ${plural(added, "account")}${skipped ? `, ${skipped} already here` : ""}`,
          "Remove them from your old authenticator only after checking the codes match.",
        );
      else if (skipped) toast.success("Nothing new", "Those 2FA accounts are already here.");
      else toast.error("No 2FA accounts found in those files");
    } catch (e) {
      toast.error(errorMessage(e), added ? `${plural(added, "account")} added before that.` : "");
    } finally {
      setBusy(false);
      if (added) await invalidate();
    }
  }

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="image/*,.txt,.json,text/plain"
        multiple
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          // So the same file can be picked again.
          e.target.value = "";
          if (files.length) void run(files);
        }}
      />
      <Button
        variant={iconOnly ? "ghost" : "outline"}
        size={iconOnly ? "icon-sm" : "sm"}
        loading={busy}
        onClick={() => fileRef.current?.click()}
        aria-label="Import 2FA"
        title="Import QR screenshots (also Google Authenticator's “Transfer accounts”) or a text file of otpauth:// links"
      >
        <FileUp /> {!iconOnly && "Import"}
      </Button>
    </>
  );
}

/** All 2FA accounts at once, for another authenticator app: as a file, or as QR codes for a phone. */
export function ExportTotp({ iconOnly }: { iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={iconOnly ? "ghost" : "outline"}
        size={iconOnly ? "icon-sm" : "sm"}
        onClick={() => setOpen(true)}
        aria-label="Export 2FA"
        title="Export all 2FA accounts"
      >
        <Upload /> {!iconOnly && "Export all"}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {/* Mounted only while open: closing drops the secrets. */}
        <DialogPopup className="max-w-md">{open && <ExportSteps />}</DialogPopup>
      </Dialog>
    </>
  );
}

function ExportSteps() {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ accounts: TotpAccount[]; unreadable: number } | null>(
    null,
  );
  const [showQr, setShowQr] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await post("/vault/totp-export", { authKey: await proveMasterPassword(password) });
      const accounts: TotpAccount[] = [];
      let unreadable = 0;
      for (const row of await get<TotpRow[]>("/vault/items/totp")) {
        try {
          accounts.push(toAccount(await decryptTotp(row), row.name, row.subtitle));
        } catch {
          unreadable++;
        }
      }
      setPassword("");
      setResult({ accounts, unreadable });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function download(accounts: TotpAccount[]) {
    const text = `${accounts.map((a) => a.uri).join("\n")}\n`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    a.download = `minions-2fa-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success(
      `${plural(accounts.length, "account")} exported`,
      "The file is not encrypted. Delete it once you have imported it.",
    );
  }

  if (!result)
    return (
      <form
        className="contents"
        onSubmit={(e) => {
          e.preventDefault();
          if (password && !busy) void confirm();
        }}
      >
        <DialogHeader>
          <DialogTitle>Export all 2FA accounts</DialogTitle>
        </DialogHeader>
        <DialogPanel className="space-y-3">
          <p className="text-muted-foreground text-sm">
            The export is not encrypted: anyone who gets it can make your codes. Confirm it is you.
          </p>
          <div className="space-y-1.5">
            <Label htmlFor="totp-export-pw">Master password</Label>
            <PasswordInput
              id="totp-export-pw"
              value={password}
              onChange={setPassword}
              autoFocus
              autoComplete="current-password"
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="submit" disabled={!password} loading={busy}>
            Continue
          </Button>
        </DialogFooter>
      </form>
    );

  const { accounts, unreadable } = result;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{plural(accounts.length, "account")} ready</DialogTitle>
      </DialogHeader>
      <DialogPanel className="space-y-4">
        {unreadable > 0 && (
          <p role="alert" className="text-destructive-foreground text-sm">
            {plural(unreadable, "account")} could not be read and will be missing.
          </p>
        )}
        <div className="space-y-2">
          <Button variant="outline" onClick={() => download(accounts)} disabled={!accounts.length}>
            <Download /> Download as a file
          </Button>
          <p className="text-muted-foreground text-xs">
            A .txt with one otpauth:// link per line. Minions reads it back, and so do Aegis, Ente
            Auth and other apps that import otpauth links.
          </p>
        </div>
        {showQr ? (
          <QrCodes accounts={accounts} />
        ) : (
          <div className="space-y-2">
            <Button variant="outline" onClick={() => setShowQr(true)} disabled={!accounts.length}>
              Show QR codes for a phone
            </Button>
            <p className="text-muted-foreground text-xs">
              In Google Authenticator: menu → Transfer accounts → Import accounts → scan.
            </p>
          </div>
        )}
      </DialogPanel>
    </>
  );
}

function QrCodes({ accounts }: { accounts: TotpAccount[] }) {
  const [uris] = useState(() => googleMigrationUris(accounts));
  const [index, setIndex] = useState(0);
  const [image, setImage] = useState<string | null>(null);
  const left = accounts.filter((a) => !fitsGoogle(parseTotp(a.uri)));
  const uri = uris[index];
  useEffect(() => {
    if (!uri) return;
    let alive = true;
    void QRCode.toDataURL(uri, { margin: 2, width: 640, errorCorrectionLevel: "L" }).then(
      (url) => alive && setImage(url),
    );
    return () => {
      alive = false;
    };
  }, [uri]);
  return (
    <div className="space-y-2">
      {image && uri && (
        <img
          src={image}
          alt={`QR code ${index + 1} of ${uris.length}`}
          className="mx-auto w-full max-w-72 rounded-lg bg-white"
        />
      )}
      {uris.length > 1 && (
        <div className="flex items-center justify-center gap-3 text-sm tabular-nums">
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Previous code"
            disabled={index === 0}
            onClick={() => setIndex(index - 1)}
          >
            <ChevronLeft />
          </Button>
          Scan {index + 1} of {uris.length}
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="Next code"
            disabled={index === uris.length - 1}
            onClick={() => setIndex(index + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      )}
      {left.length > 0 && (
        <p className="text-muted-foreground text-xs">
          Only in the file, because Google Authenticator can't take their settings:{" "}
          {left.map((a) => a.issuer || a.account).join(", ")}.
        </p>
      )}
    </div>
  );
}
