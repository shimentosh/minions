import { Trash2 } from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api";
import { useInvalidateVault } from "@/lib/queries";
import { toast, toastWithAction } from "@/lib/toast";
import type { TotpRow } from "@/lib/totp-items";
import { removeTotp } from "@/lib/totp-remove";

/** Deletes one 2FA code, after asking. A login that holds the code stays. */
export function RemoveTotp({ row }: { row: TotpRow }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const invalidate = useInvalidateVault();
  const standalone = row.type === "TOTP";
  const account = row.subtitle && row.subtitle !== row.name ? row.subtitle : null;

  async function remove() {
    setBusy(true);
    try {
      const undo = await removeTotp(row);
      setOpen(false);
      toastWithAction(standalone ? "2FA code moved to trash" : "2FA code deleted", "Undo", () => {
        undo()
          .then(() => invalidate())
          .catch((e) => toast.error(errorMessage(e)));
      });
      void invalidate();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        className="shrink-0 text-muted-foreground hover:text-destructive-foreground"
        aria-label={`Delete 2FA code for ${row.name}`}
        title="Delete 2FA code"
        onClick={() => setOpen(true)}
      >
        <Trash2 />
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete the 2FA code for {row.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {account && (
                <span className="mb-2 block break-all font-medium text-foreground">{account}</span>
              )}
              {standalone
                ? "It moves to the trash, where you can restore it."
                : "Only the 2FA code is deleted. The item and everything else in it stay in your vault."}{" "}
              If the site still asks for a code, turn 2FA off there first, or you could be locked
              out.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
            <Button variant="destructive" loading={busy} onClick={() => void remove()}>
              Delete 2FA code
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
