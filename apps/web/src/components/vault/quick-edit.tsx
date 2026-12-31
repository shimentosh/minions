import { generatePassword, isValidTotp, type VaultItemSummary } from "@minions/core";
import { Copy, ExternalLink, ImageUp, KeyRound, ShieldPlus, WandSparkles } from "lucide-react";
import { type ClipboardEvent, type FormEvent, useRef, useState } from "react";
import { create } from "zustand";
import { PasswordInput, StrengthBar } from "@/components/auth/auth-screens";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/api";
import { copyMainSecret, mainSecret, setSecretField } from "@/lib/item-patch";
import { useInvalidateVault } from "@/lib/queries";
import { toast } from "@/lib/toast";
import { accountsInFile } from "@/lib/totp-transfer";
import { TotpCode } from "./totp-code";

type What = "password" | "totp";

/** Changing one thing about a saved item, without the full editor. */
export const useQuickEdit = create<{
  target: { item: VaultItemSummary; what: What } | null;
  open: (item: VaultItemSummary, what: What) => void;
  close: () => void;
}>((set) => ({
  target: null,
  open: (item, what) => set({ target: { item, what } }),
  close: () => set({ target: null }),
}));

/** Only logins have a place for a code beside their password. */
export const canAddTotp = (item: VaultItemSummary) => item.type === "LOGIN" && !item.hasTotp;

export function QuickEditDialog() {
  const target = useQuickEdit((s) => s.target);
  const close = useQuickEdit((s) => s.close);
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && close()}>
      <DialogPopup className="max-w-md">
        {target?.what === "password" && <ChangePassword item={target.item} onDone={close} />}
        {target?.what === "totp" && <AddTotp item={target.item} onDone={close} />}
      </DialogPopup>
    </Dialog>
  );
}

function useSave(item: VaultItemSummary, done: string, onDone: () => void) {
  const invalidate = useInvalidateVault();
  const [busy, setBusy] = useState(false);
  async function save(key: string, value: string) {
    setBusy(true);
    try {
      await setSecretField(item.id, key, value);
      toast.success(done);
      onDone();
      void invalidate();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, save };
}

const who = (item: VaultItemSummary) =>
  item.subtitle && item.subtitle !== item.name ? `${item.name} · ${item.subtitle}` : item.name;

function ChangePassword({ item, onDone }: { item: VaultItemSummary; onDone: () => void }) {
  const [value, setValue] = useState("");
  const secret = mainSecret(item.type)!;
  const { busy, save } = useSave(item, `${secret.label} updated`, onDone);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (value.trim()) void save(secret.key, value);
  }
  return (
    <form onSubmit={submit} className="contents" autoComplete="off">
      <DialogHeader>
        <DialogTitle>Change {secret.name}</DialogTitle>
        <DialogDescription className="break-all">{who(item)}</DialogDescription>
      </DialogHeader>
      <DialogPanel className="space-y-4">
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              void copyMainSecret(item).catch((e: unknown) => toast.error(errorMessage(e)))
            }
          >
            <Copy /> Copy current
          </Button>
          {item.type === "LOGIN" && item.host && (
            <Button
              size="sm"
              variant="outline"
              render={<a href={`https://${item.host}`} target="_blank" rel="noopener noreferrer" />}
            >
              <ExternalLink /> Open {item.host}
            </Button>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="quick-password">New {secret.name}</Label>
          <PasswordInput
            id="quick-password"
            value={value}
            onChange={setValue}
            autoFocus
            autoComplete="off"
          />
          {secret.generate && <StrengthBar password={value} />}
        </div>
        {secret.generate && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setValue(generatePassword())}
          >
            <WandSparkles /> Generate a strong one
          </Button>
        )}
        <p className="text-muted-foreground text-xs">
          Nothing else in the item changes. The old one stays in its history.
        </p>
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={busy} disabled={!value.trim()}>
          Save
        </Button>
      </DialogFooter>
    </form>
  );
}

function AddTotp({ item, onDone }: { item: VaultItemSummary; onDone: () => void }) {
  const [value, setValue] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const { busy, save } = useSave(item, "2FA added", onDone);
  const valid = isValidTotp(value);

  async function readPicture(file: File) {
    try {
      const found = await accountsInFile(file);
      if (found.length === 1) setValue(found[0]!.uri);
      else
        toast.error(
          found.length ? "That picture holds several accounts" : "No 2FA QR code in that picture",
          found.length ? "Bring them in with Import in the 2FA panel." : undefined,
        );
    } catch {
      toast.error("Couldn't read that picture");
    }
  }
  function onPaste(e: ClipboardEvent) {
    const picture = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
    if (!picture) return;
    e.preventDefault();
    void readPicture(picture);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (valid) void save("totp", value.trim());
  }
  return (
    <form onSubmit={submit} onPaste={onPaste} className="contents" autoComplete="off">
      <DialogHeader>
        <DialogTitle>Add 2FA</DialogTitle>
        <DialogDescription className="break-all">{who(item)}</DialogDescription>
      </DialogHeader>
      <DialogPanel className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="quick-totp">Setup key</Label>
          <PasswordInput
            id="quick-totp"
            value={value}
            onChange={setValue}
            autoFocus
            autoComplete="off"
            placeholder="JBSW Y3DP… or otpauth://totp/…"
          />
          <p className="text-muted-foreground text-xs">
            The site shows it next to its QR code. Or paste a screenshot of the QR code here.
          </p>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            // So the same file can be picked again.
            e.target.value = "";
            if (file) void readPicture(file);
          }}
        />
        <Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
          <ImageUp /> Choose a QR picture
        </Button>
        {value.trim() &&
          (valid ? (
            <div className="rounded-lg border border-border p-3">
              <p className="mb-1 text-muted-foreground text-xs">Enter this code on the site:</p>
              <TotpCode secret={value} />
            </div>
          ) : (
            <p className="text-destructive-foreground text-xs">That is not a 2FA setup key</p>
          ))}
      </DialogPanel>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" loading={busy} disabled={!valid}>
          Add 2FA
        </Button>
      </DialogFooter>
    </form>
  );
}

/** What a saved login is mostly opened for, on the row itself. Shown on hover or focus. */
export function QuickActions({ item }: { item: VaultItemSummary }) {
  const open = useQuickEdit((s) => s.open);
  const secret = mainSecret(item.type);
  if (!secret) return null;
  const actions = [
    {
      label: `Copy ${secret.name}`,
      icon: Copy,
      run: () => void copyMainSecret(item).catch((e: unknown) => toast.error(errorMessage(e))),
    },
    { label: `Change ${secret.name}`, icon: KeyRound, run: () => open(item, "password") },
    ...(canAddTotp(item)
      ? [{ label: "Add 2FA", icon: ShieldPlus, run: () => open(item, "totp") }]
      : []),
  ];
  return (
    <div className="ml-auto flex shrink-0 gap-0.5 opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 pointer-coarse:hidden">
      {actions.map(({ label, icon: Icon, run }) => (
        <button
          key={label}
          type="button"
          title={label}
          aria-label={`${label}: ${item.name}`}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            run();
          }}
          className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <Icon className="size-3.5" />
        </button>
      ))}
    </div>
  );
}
