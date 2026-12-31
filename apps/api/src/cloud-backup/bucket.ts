import { createHash, randomUUID } from "node:crypto";
import { AwsClient } from "aws4fetch";
import type { BackupTarget } from "../config";

/** A bucket error in words the owner can act on. Never holds a key or a response body. */
export class BucketError extends Error {}

function explain(status: number, bucket: string): string {
  if (status === 401 || status === 403)
    return "Cloudflare refused the access key. Check the Access Key ID and the Secret Access Key, and that the key has Object Read & Write on this bucket.";
  if (status === 404) return `The bucket "${bucket}" was not found in that Cloudflare account.`;
  return `The backup storage answered with an error (HTTP ${status}).`;
}

/** The few S3 calls the backups need, against R2 or anything that speaks S3. */
export class Bucket {
  private readonly aws: AwsClient;

  constructor(private readonly target: BackupTarget) {
    this.aws = new AwsClient({
      accessKeyId: target.accessKeyId,
      secretAccessKey: target.secretAccessKey,
      service: "s3",
      region: "auto",
    });
  }

  private async call(
    method: string,
    path: string,
    opts: { headers?: Record<string, string>; body?: Blob; timeoutMs?: number } = {},
  ): Promise<Response> {
    const signed = await this.aws.sign(`${this.target.endpoint}/${this.target.bucket}${path}`, {
      method,
      headers: opts.headers,
    });
    let res: Response;
    try {
      res = await fetch(signed.url, {
        method,
        headers: signed.headers,
        body: opts.body,
        // Followed, a redirect would take the backup somewhere the owner never named.
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
    } catch {
      throw new BucketError("The backup storage could not be reached.");
    }
    if (!res.ok) throw new BucketError(explain(res.status, this.target.bucket));
    return res;
  }

  private path(key: string) {
    return `/${key.split("/").map(encodeURIComponent).join("/")}`;
  }

  /** Uploads, with the SHA-256 for the bucket to check, then confirms what is stored. */
  async put(key: string, body: Blob, sha256: string) {
    await this.call("PUT", this.path(key), {
      headers: { "x-amz-content-sha256": sha256, "content-type": "application/zip" },
      body,
      timeoutMs: 60 * 60_000,
    });
    const head = await this.call("HEAD", this.path(key));
    if (Number(head.headers.get("content-length")) !== body.size)
      throw new BucketError("The uploaded backup is incomplete.");
  }

  /** Object keys under a prefix (the first 1000). */
  async list(prefix: string): Promise<{ key: string; size: number }[]> {
    const query = new URLSearchParams({ "list-type": "2", prefix, "encoding-type": "url" });
    const xml = await (await this.call("GET", `?${query}`)).text();
    return [...xml.matchAll(/<Contents>(.*?)<\/Contents>/gs)].map(([, entry]) => ({
      key: decodeURIComponent(/<Key>([^<]*)<\/Key>/.exec(entry!)![1]!.replace(/\+/g, " ")),
      size: Number(/<Size>(\d+)<\/Size>/.exec(entry!)?.[1] ?? 0),
    }));
  }

  /** Writes, reads and deletes a small file, so a wrong key shows now and not next week. */
  async check() {
    const key = `backups/connection-test-${randomUUID()}.txt`;
    const body = new Blob(["Minions checked that it can write here."]);
    const sha256 = createHash("sha256")
      .update(Buffer.from(await body.arrayBuffer()))
      .digest("hex");
    await this.put(key, body, sha256);
    await this.list(key);
    await this.delete(key);
  }

  async delete(key: string) {
    await this.call("DELETE", this.path(key));
  }
}
