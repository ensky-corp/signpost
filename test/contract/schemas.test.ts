import { describe, expect, it } from "vitest";
import {
  BreakdownQuerySchema,
  CLICK_COUNTS_MAX_IDS,
  ClickCountsInputSchema,
  IdentitySchema,
  identityToString,
  LinkInputSchema,
  LinkPatchSchema,
  ListLinksQuerySchema,
  parseIdentity,
  RollupRequestSchema,
  rpcIdentity,
  SignpostError,
  TotalsQuerySchema,
  UtmPresetInputSchema,
} from "../../src/contract";

describe("link input schemas", () => {
  it("needs only target_url to create", () => {
    expect(LinkInputSchema.safeParse({ target_url: "https://example.com/" }).success).toBe(true);
    expect(LinkInputSchema.safeParse({}).success).toBe(false);
  });

  it("rejects unknown fields (typos in UTM names)", () => {
    expect(LinkInputSchema.safeParse({ target_url: "https://example.com/", utm_campain: "x" }).success).toBe(false);
    expect(LinkPatchSchema.safeParse({ version: 1, path: "new" }).success).toBe(false);
    expect(LinkPatchSchema.safeParse({ version: 1, external_ref: "x" }).success).toBe(false);
  });

  it("accepts the documented create shape", () => {
    const parsed = LinkInputSchema.parse({
      host: "example.com",
      path: "hello",
      target_url: "https://example.com/blog/hello",
      utm_preset: "blog-threads",
      utm_campaign: "hello",
      utm_term: null,
      status: "disabled",
      expires_at: "2026-12-31T23:59:59+08:00",
      redirect_code: 301,
      external_ref: "blog:hello:threads",
      tags: ["blog"],
    });
    expect(parsed.redirect_code).toBe(301);
  });

  it("checks field formats", () => {
    const bad = (extra: object) => LinkInputSchema.safeParse({ target_url: "https://example.com/", ...extra }).success;
    expect(bad({ redirect_code: 200 })).toBe(false);
    expect(bad({ status: "deleted" })).toBe(false);
    expect(bad({ expires_at: "tomorrow" })).toBe(false);
    expect(bad({ external_ref: "has space" })).toBe(false);
    expect(bad({ external_ref: "ok:ref/1" })).toBe(true);
    expect(bad({ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) })).toBe(false);
  });

  it("requires a version to update", () => {
    expect(LinkPatchSchema.safeParse({ target_url: "https://example.com/" }).success).toBe(false);
    expect(LinkPatchSchema.safeParse({ version: 0 }).success).toBe(false);
    expect(LinkPatchSchema.safeParse({ version: 3, utm_source: null, expires_at: null }).success).toBe(true);
  });
});

describe("query schemas", () => {
  it("coerces query-string values and checks limits", () => {
    expect(ListLinksQuerySchema.parse({ limit: "25", status: "active", utm: "none" })).toMatchObject({
      limit: 25,
      utm: "none",
    });
    expect(ListLinksQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
    expect(ListLinksQuerySchema.safeParse({ status: "gone" }).success).toBe(false);
    expect(ListLinksQuerySchema.safeParse({ external_ref: "blog:x:threads" }).success).toBe(true);
  });

  it("takes a period or days, not both", () => {
    expect(TotalsQuerySchema.safeParse({ period: "7d" }).success).toBe(true);
    expect(TotalsQuerySchema.safeParse({ from: "2026-12-01", to: "2026-12-03" }).success).toBe(true);
    expect(TotalsQuerySchema.safeParse({ period: "7d", from: "2026-12-01" }).success).toBe(false);
    expect(TotalsQuerySchema.safeParse({ from: "2026-12-04", to: "2026-12-03" }).success).toBe(false);
    expect(TotalsQuerySchema.safeParse({ from: "2026-02-30" }).success).toBe(false);
    expect(ListLinksQuerySchema.safeParse({ period: "30d", to: "2026-12-03" }).success).toBe(false);
  });

  it("allows only known breakdown dimensions", () => {
    expect(BreakdownQuerySchema.safeParse({ dimension: "country" }).success).toBe(true);
    expect(BreakdownQuerySchema.safeParse({ dimension: "blob4" }).success).toBe(false);
    expect(BreakdownQuerySchema.safeParse({ dimension: "os", limit: "50" }).success).toBe(true);
    expect(BreakdownQuerySchema.safeParse({ dimension: "os", limit: "51" }).success).toBe(false);
  });

  it("limits the batch of click counts", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    expect(ClickCountsInputSchema.safeParse({ ids: ids(CLICK_COUNTS_MAX_IDS) }).success).toBe(true);
    expect(ClickCountsInputSchema.safeParse({ ids: ids(CLICK_COUNTS_MAX_IDS + 1) }).success).toBe(false);
    expect(ClickCountsInputSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(ClickCountsInputSchema.safeParse({ ids: [1, 1.5] }).success).toBe(false);
  });

  it("takes days 1 to 90 for a manual rollup", () => {
    expect(RollupRequestSchema.safeParse({}).success).toBe(true);
    expect(RollupRequestSchema.safeParse({ days: 1 }).success).toBe(true);
    expect(RollupRequestSchema.safeParse({ days: 90 }).success).toBe(true);
    for (const days of [0, 91, 1.5, "7"]) expect(RollupRequestSchema.safeParse({ days }).success).toBe(false);
  });

  it("trims preset names and requires one", () => {
    expect(UtmPresetInputSchema.parse({ name: "  blog-x  ", utm_source: "x" }).name).toBe("blog-x");
    expect(UtmPresetInputSchema.safeParse({ name: "   " }).success).toBe(false);
  });
});

describe("identity", () => {
  it("round-trips through the stored string", () => {
    for (const identity of [
      { kind: "user", id: "alice@example.com" },
      { kind: "service", id: "abc123.access" },
      { kind: "rpc", id: "social" },
    ] as const) {
      const text = identityToString(identity);
      expect(parseIdentity(text)).toEqual(identity);
    }
    expect(identityToString({ kind: "rpc", id: "social" })).toBe("rpc:social");
    expect(parseIdentity("nonsense")).toBeNull();
    expect(parseIdentity("robot:x")).toBeNull();
  });

  it("builds an rpc identity from createdBy and rejects bad values", () => {
    expect(rpcIdentity("social")).toEqual({ kind: "rpc", id: "social" });
    for (const bad of ["", undefined, 42, "a\nb", "x".repeat(201)]) {
      expect(() => rpcIdentity(bad)).toThrow(SignpostError);
    }
    expect(IdentitySchema.safeParse({ kind: "user", id: "a@example.com" }).success).toBe(true);
  });
});
