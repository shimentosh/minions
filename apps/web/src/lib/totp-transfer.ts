import { base32Decode, parseTotp, type TotpConfig, toBase64, totpConfigUri } from "@minions/core";
import { decodeQrImage, parseGoogleMigration } from "./qr";

/** One 2FA account on its way in or out. */
export interface TotpAccount {
  issuer: string;
  account: string;
  uri: string;
}

/** An account as standard as it gets: what the app it goes to will show is filled in. */
export function toAccount(secret: string, name: string, subtitle: string | null): TotpAccount {
  const config = parseTotp(secret);
  const issuer = config.issuer || name;
  const account = config.account || (subtitle && subtitle !== issuer ? subtitle : "") || name;
  return { issuer, account, uri: totpConfigUri(config, issuer, account) };
}

/** Every otpauth:// address in a text: one per line in most apps' plain exports. */
export function readTotpText(text: string): TotpAccount[] {
  const out: TotpAccount[] = [];
  for (const [uri] of text.matchAll(/otpauth:\/\/totp\/[^\s"'<>]+/gi)) {
    try {
      const c = parseTotp(uri);
      out.push({ issuer: c.issuer ?? "", account: c.account ?? "", uri });
    } catch {
      /* not one we can make codes for */
    }
  }
  return out;
}

/** The same code generator, however its address is written. */
export function totpIdentity(secret: string): string {
  const c = parseTotp(secret);
  return `${c.secret.replace(/=+$/, "")}|${c.algorithm}|${c.digits}|${c.period}`;
}

// ── Google Authenticator's "Import accounts" QR codes ───────────────────────

const ALGORITHM = { SHA1: 1, SHA256: 2, SHA512: 3 } as const;
/** As many as Google puts in one code; more is hard to scan. */
const PER_CODE = 10;

/** The transfer format has no field for the period, and only 6 or 8 digits. */
export const fitsGoogle = (c: TotpConfig) => c.period === 30 && c.digits !== 7;

function varint(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  while (v > 127) {
    out.push((v & 127) | 128);
    v >>>= 7;
  }
  return [...out, v];
}
const num = (field: number, n: number) => [field << 3, ...varint(n)];
const bytes = (field: number, b: ArrayLike<number>) => [
  (field << 3) | 2,
  ...varint(b.length),
  ...Array.from(b),
];

/** otpauth-migration:// addresses, one per QR code. Accounts that don't fit the format are left out. */
export function googleMigrationUris(accounts: TotpAccount[]): string[] {
  const utf8 = new TextEncoder();
  const entries = accounts
    .map((a) => ({ ...a, config: parseTotp(a.uri) }))
    .filter((a) => fitsGoogle(a.config))
    .map((a) =>
      bytes(1, [
        ...bytes(1, base32Decode(a.config.secret)),
        ...bytes(2, utf8.encode(a.account)),
        ...bytes(3, utf8.encode(a.issuer)),
        ...num(4, ALGORITHM[a.config.algorithm]),
        ...num(5, a.config.digits === 8 ? 2 : 1),
        ...num(6, 2),
      ]),
    );
  const total = Math.ceil(entries.length / PER_CODE);
  const batch = crypto.getRandomValues(new Uint32Array(1))[0]! >>> 1;
  return Array.from({ length: total }, (_, i) => {
    const payload = [
      ...entries.slice(i * PER_CODE, (i + 1) * PER_CODE).flat(),
      ...num(2, 1),
      ...num(3, total),
      ...num(4, i),
      ...num(5, batch),
    ];
    return `otpauth-migration://offline?data=${encodeURIComponent(toBase64(new Uint8Array(payload)))}`;
  });
}

/** Reads the accounts in a QR screenshot or a text file, on this device. */
export async function accountsInFile(file: File): Promise<TotpAccount[]> {
  if (!file.type.startsWith("image/")) return readTotpText(await file.text());
  const text = (await decodeQrImage(file)) ?? "";
  return text.startsWith("otpauth-migration://") ? parseGoogleMigration(text) : readTotpText(text);
}
