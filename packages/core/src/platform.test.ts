import { describe, expect, it } from "vitest";
import { groupByPlatform, platformOf } from "./platform";
import { normalizeHost } from "./url";

const item = (
  type: string,
  name: string,
  host: string | null = null,
  provider: string | null = null,
) => ({
  type,
  name,
  host,
  provider,
});

describe("platformOf", () => {
  it("puts one company's sites on one platform", () => {
    for (const host of [
      "mail.google.com",
      "gmail.com",
      "accounts.youtube.com",
      "console.cloud.google.com",
    ])
      expect(platformOf(item("LOGIN", "x", host))).toEqual({
        key: "site:google.com",
        name: "Google",
      });
    expect(platformOf(item("LOGIN", "Work", "login.live.com"))?.name).toBe("Microsoft");
    expect(platformOf(item("API_KEY", "Maps", null, "Google Cloud"))?.key).toBe("site:google.com");
  });

  it("keeps AWS apart from Amazon, and look-alikes apart from the real site", () => {
    expect(platformOf(item("LOGIN", "a", "amazon.com"))?.name).toBe("Amazon");
    expect(platformOf(item("LOGIN", "a", "console.aws.amazon.com"))?.name).toBe("AWS");
    expect(platformOf(item("LOGIN", "a", "figma.com.evil.io"))?.key).toBe("site:evil.io");
    expect(platformOf(item("LOGIN", "a", "alice.github.io"))?.key).toBe("site:alice.github.io");
  });

  it("uses the provider for things that point at your own hosts", () => {
    expect(platformOf(item("WEBHOOK", "Deploy", "deploy.minions.dev", "GitHub"))?.name).toBe(
      "GitHub",
    );
    expect(platformOf(item("SERVER", "web-01", "159.65.12.34", "DigitalOcean"))?.name).toBe(
      "DigitalOcean",
    );
  });

  it("falls back to the name, but not for notes and .env files", () => {
    expect(platformOf(item("LOGIN", "Figma (client)"))?.key).toBe("site:figma.com");
    expect(platformOf(item("LOGIN", "ফেসবুক"))?.name).toBe("ফেসবুক");
    expect(platformOf(item("SECURE_NOTE", "Google office wifi"))).toBeNull();
    expect(platformOf(item("ENVIRONMENT", "stripe .env"))).toBeNull();
  });
});

describe("however the address was written", () => {
  it("is the same platform", () => {
    for (const url of [
      "https://instagram.com",
      "http://instagram.com/",
      "https://www.instagram.com/accounts/login/?next=%2F",
      "HTTPS://WWW.Instagram.com",
      "www.instagram.com",
      "instagram.com/someone",
      "m.instagram.com",
      "https://business.instagram.com:443",
      "https://instagr.am/p/1",
    ]) {
      const expected = { key: "site:instagram.com", name: "Instagram" };
      expect(platformOf(item("LOGIN", "Client", url)), url).toEqual(expected);
      expect(platformOf(item("LOGIN", "Client", normalizeHost(url))), url).toEqual(expected);
      expect(platformOf(item("LOGIN", url)), `name ${url}`).toEqual(expected);
    }
  });

  it("knows country sites, and not every name that looks like one", () => {
    expect(platformOf(item("LOGIN", "a", "accounts.google.com.bd"))?.name).toBe("Google");
    expect(platformOf(item("LOGIN", "a", "amazon.co.jp"))?.name).toBe("Amazon");
    expect(platformOf(item("LOGIN", "a", "instagram-login.com"))?.name).not.toBe("Instagram");
    expect(platformOf(item("LOGIN", "Node.js"))?.key).toBe("name:nodejs");
  });
});

describe("groupByPlatform", () => {
  it("collects accounts in list order, with the rest last", () => {
    const groups = groupByPlatform([
      item("SECURE_NOTE", "Wi-Fi"),
      item("LOGIN", "Figma", "figma.com"),
      item("LOGIN", "Gmail", "mail.google.com"),
      item("LOGIN", "Figma client", "www.figma.com"),
    ]);
    expect(groups.map((g) => [g.platform?.name, g.items.length])).toEqual([
      ["Figma", 2],
      ["Google", 1],
      [undefined, 1],
    ]);
  });

  it("joins a name to the one site it can mean", () => {
    const card = item("CREDIT_CARD", "Card", null, "BRAC Bank");
    const login = item("LOGIN", "Bank", "bracbank.com");
    for (const list of [
      [card, login],
      [login, card],
    ]) {
      const groups = groupByPlatform(list);
      expect(groups).toHaveLength(1);
      expect(groups[0]?.platform).toEqual({ key: "site:bracbank.com", name: "BRAC Bank" });
    }
    expect(groupByPlatform([card, login, item("LOGIN", "Other", "bracbank.net")])).toHaveLength(3);
  });
});
