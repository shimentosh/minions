import type { CloudBackupFile, CloudBackupStatus, ConnectBackupBucketRequest } from "@minions/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CloudUpload, Plug, Unplug } from "lucide-react";
import { type FormEvent, useState } from "react";
import { PasswordInput } from "@/components/auth/auth-screens";
import { Section } from "@/components/layout/page";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { del, errorMessage, get, post, put } from "@/lib/api";
import { toast } from "@/lib/toast";

const KEY = ["cloud-backup"];

const formatSize = (n: number) =>
  n < 1024 * 1024
    ? `${Math.max(1, Math.round(n / 1024))} KB`
    : `${(n / 1024 / 1024).toFixed(1)} MB`;

const formatDate = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Weekly backups to Cloudflare R2: connect a bucket, see what is kept, run one now. */
export function CloudBackup() {
  const qc = useQueryClient();
  const [changing, setChanging] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: () => get<CloudBackupStatus>("/vault/cloud-backup"),
    refetchInterval: (q) => (q.state.data?.running ? 1500 : false),
  });
  const accept = (status: CloudBackupStatus) => qc.setQueryData(KEY, status);
  const start = useMutation({
    mutationFn: () => post<CloudBackupStatus>("/vault/cloud-backup"),
    onSuccess: accept,
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: () => del<CloudBackupStatus>("/vault/cloud-backup/bucket"),
    onSuccess: (status) => {
      accept(status);
      setConfirmOff(false);
      toast.success("Bucket disconnected");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!data) return null;

  const facts: [string, string][] = [
    ["How often", data.automatic ? "Every week, by itself" : "Only when you press the button"],
    [
      "Last backup",
      data.lastSuccessAt
        ? `${formatDate(data.lastSuccessAt)} · ${formatSize(data.lastSize ?? 0)}`
        : data.running
          ? "Running now…"
          : "None yet",
    ],
    ...(data.automatic
      ? ([["Next backup", data.nextAt ? formatDate(data.nextAt) : "Within the hour"]] as [
          string,
          string,
        ][])
      : []),
    ["Kept", `The newest ${data.keep}; older ones are deleted`],
    ["Where", data.own ? `Your R2 bucket "${data.own.bucket}"` : "This server's bucket"],
    ["Protection", "Passwords, notes and pages open only with your master password"],
  ];

  return (
    <Section
      title="Weekly cloud backup"
      hint="A copy of your vault in Cloudflare R2, outside this server. If the server is ever lost, download the newest .zip from the bucket and restore it below on a new one."
      action={
        data.own ? (
          <Badge variant="success">Connected</Badge>
        ) : data.configured ? (
          <Badge variant="outline">Server bucket</Badge>
        ) : undefined
      }
    >
      {data.configured && (
        <>
          <dl className="grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[8rem_1fr]">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
          {data.lastError && !data.running && (
            <p
              role="alert"
              className="rounded-lg bg-destructive/8 px-3 py-2 text-destructive-foreground text-sm"
            >
              The last try failed: {data.lastError}
            </p>
          )}
          <StoredBackups version={data.lastKey} />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => start.mutate()}
              loading={start.isPending || data.running}
            >
              <CloudUpload /> Back up now
            </Button>
            {!changing && (
              <Button size="sm" variant="ghost" onClick={() => setChanging(true)}>
                <Plug /> {data.own ? "Change bucket" : "Use my own R2 bucket"}
              </Button>
            )}
            {data.own && (
              <Button size="sm" variant="ghost" onClick={() => setConfirmOff(true)}>
                <Unplug /> Disconnect
              </Button>
            )}
          </div>
        </>
      )}
      {(!data.configured || changing) && (
        <ConnectForm
          current={data.own}
          onCancel={changing ? () => setChanging(false) : undefined}
          onConnected={(status) => {
            accept(status);
            setChanging(false);
          }}
        />
      )}
      <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect this bucket?</AlertDialogTitle>
            <AlertDialogDescription>
              Weekly backups to "{data.own?.bucket}" stop, and its key is deleted from this server.
              The backups already in the bucket stay there.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              loading={disconnect.isPending}
              onClick={() => disconnect.mutate()}
            >
              Disconnect
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </Section>
  );
}

/** What is really in the bucket, read from the bucket. */
function StoredBackups({ version }: { version: string | null }) {
  const { data, error } = useQuery({
    queryKey: [...KEY, "files", version],
    queryFn: () => get<CloudBackupFile[]>("/vault/cloud-backup/files"),
    enabled: !!version,
    retry: false,
  });
  if (error)
    return (
      <p className="text-muted-foreground text-sm">
        The bucket could not be read: {errorMessage(error)}
      </p>
    );
  if (!data?.length) return null;
  const folder = data[0]!.key.slice(0, data[0]!.key.lastIndexOf("/") + 1);
  return (
    <details className="rounded-lg border border-border px-3 py-2 text-sm">
      <summary className="cursor-pointer">
        {data.length === 1 ? "1 backup" : `${data.length} backups`} in the bucket
      </summary>
      <p className="mt-2 break-all text-muted-foreground text-xs">Folder: {folder}</p>
      <ul className="mt-1 divide-y divide-border/60">
        {data.map((f) => (
          <li key={f.key} className="flex justify-between gap-3 py-1.5 tabular-nums">
            <span>{formatDate(f.createdAt)}</span>
            <span className="text-muted-foreground">{formatSize(f.size)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ConnectForm({
  current,
  onCancel,
  onConnected,
}: {
  current: CloudBackupStatus["own"];
  onCancel?: () => void;
  onConnected: (status: CloudBackupStatus) => void;
}) {
  const [endpoint, setEndpoint] = useState(current?.endpoint ?? "");
  const [bucket, setBucket] = useState(current?.bucket ?? "");
  const [accessKeyId, setAccessKeyId] = useState(current?.accessKeyId ?? "");
  const [secretAccessKey, setSecret] = useState("");
  const connect = useMutation({
    mutationFn: () => {
      const body: ConnectBackupBucketRequest = { endpoint, bucket, accessKeyId, secretAccessKey };
      return put<CloudBackupStatus>("/vault/cloud-backup/bucket", body);
    },
    onSuccess: (status) => {
      onConnected(status);
      toast.success("Connected. The first backup is running.");
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const complete = [endpoint, bucket, accessKeyId, secretAccessKey].every((v) => v.trim());
  function submit(e: FormEvent) {
    e.preventDefault();
    if (complete) connect.mutate();
  }
  return (
    <form
      onSubmit={submit}
      autoComplete="off"
      className="space-y-3 rounded-lg border border-border p-3"
    >
      <div>
        <h3 className="font-medium text-sm">Connect Cloudflare R2</h3>
        <p className="text-muted-foreground text-xs">
          In Cloudflare: R2 → Manage API tokens → Create API token, with Object Read & Write on one
          private bucket. The Secret Access Key is shown only once.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="r2-endpoint">Account ID or S3 API address</Label>
          <Input
            id="r2-endpoint"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder="https://….r2.cloudflarestorage.com"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="r2-bucket">Bucket name</Label>
          <Input id="r2-bucket" value={bucket} onChange={(e) => setBucket(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="r2-key">Access Key ID</Label>
          <Input id="r2-key" value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="r2-secret">Secret Access Key</Label>
          <PasswordInput
            id="r2-secret"
            value={secretAccessKey}
            onChange={setSecret}
            autoComplete="off"
          />
        </div>
      </div>
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={!complete} loading={connect.isPending}>
          <Plug /> Connect and back up
        </Button>
        {onCancel && (
          <Button size="sm" type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
