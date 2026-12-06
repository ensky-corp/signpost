import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { parseMounts } from "../src/contract";

describe("worker configuration and routing", () => {
  it("ships a valid MOUNTS config for the admin host", () => {
    const mounts = parseMounts(env.MOUNTS, env.ADMIN_HOST);
    expect(mounts.map((m) => m.host)).toEqual(["example.com", "shop.example"]);
  });

  it("ships the variables the services need", () => {
    for (const name of [
      "ADMIN_HOST",
      "REPORT_TZ",
      "ACCESS_TEAM_DOMAIN",
      "ACCESS_AUD",
      "AE_DATASET",
      "CF_ACCOUNT_ID",
    ] as const) {
      expect(typeof env[name], name).toBe("string");
    }
    expect(env.DB).toBeDefined();
    expect(env.EVENTS).toBeDefined();
  });

  it("answers 404 outside every mount and the admin host", async () => {
    expect((await SELF.fetch("https://example.com/")).status).toBe(404);
    expect((await SELF.fetch("https://example.com/other")).status).toBe(404);
    expect((await SELF.fetch("https://unknown.example/go/abc")).status).toBe(404);
  });

  it("hands the admin host to the admin router", async () => {
    // The admin UI is a stub until U6 lands (501); /mcp is live since U5 and answers 401 unauthenticated.
    expect((await SELF.fetch("https://admin.example.com/")).status).toBe(501);
    expect((await SELF.fetch("https://admin.example.com/mcp")).status).toBe(401);
  });
});
