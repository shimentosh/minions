import { generateTotp, parseTotp } from "@minions/core";
import { describe, expect, it } from "vitest";
import { parseGoogleMigration } from "./qr";
import { googleMigrationUris, readTotpText, toAccount, totpIdentity } from "./totp-transfer";

const SECRET = "JBSWY3DPEHPK3PXP";

describe("2FA export and import", () => {
  it("names a bare secret after its item", () => {
    const a = toAccount("jbsw y3dp ehpk 3pxp", "Instagram", "me@example.com");
    expect(a.uri).toBe(
      `otpauth://totp/Instagram:me%40example.com?secret=${SECRET}&issuer=Instagram&algorithm=SHA1&digits=6&period=30`,
    );
  });

  it("reads its own text file back, to the same codes", async () => {
    const list = [
      toAccount(SECRET, "Google: work", "a:b@example.com"),
      toAccount(
        `otpauth://totp/X:me?secret=${SECRET}&digits=8&period=60&algorithm=SHA256`,
        "X",
        null,
      ),
      toAccount("GEZDGNBVGY3TQOJQ", "ফেসবুক", null),
    ];
    const back = readTotpText(`# note\r\n${list.map((a) => a.uri).join("\r\n")}\r\n`);
    expect(back).toHaveLength(3);
    for (const [i, a] of back.entries()) {
      expect(totpIdentity(a.uri)).toBe(totpIdentity(list[i]!.uri));
      expect(await generateTotp(a.uri, 1e12)).toEqual(await generateTotp(list[i]!.uri, 1e12));
    }
    expect(back[2]!.issuer).toBe("ফেসবুক");
  });

  it("splits into Google Authenticator codes that read back whole", () => {
    const accounts = Array.from({ length: 23 }, (_, i) =>
      toAccount(
        `otpauth://totp/Site${i}:user${i}?secret=${SECRET}&issuer=Site${i}&digits=${i % 2 ? 8 : 6}`,
        "",
        null,
      ),
    );
    const uris = googleMigrationUris(accounts);
    expect(uris).toHaveLength(3);
    const back = uris.flatMap(parseGoogleMigration);
    expect(back.map((a) => [a.issuer, a.account])).toEqual(
      accounts.map((a) => [a.issuer, a.account]),
    );
    expect(back.map((a) => totpIdentity(a.uri))).toEqual(accounts.map((a) => totpIdentity(a.uri)));
  });

  it("leaves out what Google's format cannot hold", () => {
    const odd = toAccount(`otpauth://totp/A:b?secret=${SECRET}&period=60`, "A", null);
    expect(parseTotp(odd.uri).period).toBe(60);
    expect(googleMigrationUris([odd])).toEqual([]);
  });
});
