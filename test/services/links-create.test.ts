import { beforeEach, describe, expect, it } from "vitest";
import { PATH_ALPHABET, SignpostError } from "../../src/contract";
import { clearTables, makeServices, NOW_ISO, USER } from "./helpers";

beforeEach(clearTables);

describe("LinkService.create: defaults", () => {
  it("applies the defaults and derives short_url and final_url", async () => {
    const { links } = makeServices();
    const { link, created } = await links.create({ host: "example.com", target_url: "https://example.org/page" }, USER);
    expect(created).toBe(true);
    expect(link.host).toBe("example.com");
    expect(link.path).toMatch(new RegExp(`^[${PATH_ALPHABET}]{7}$`));
    expect(link.short_url).toBe(`https://example.com/go/${link.path}`);
    expect(link.target_url).toBe("https://example.org/page");
    expect(link.final_url).toBe("https://example.org/page");
    expect(link.utm_source).toBeNull();
    expect(link.utm_medium).toBeNull();
    expect(link.utm_campaign).toBeNull();
    expect(link.status).toBe("active");
    expect(link.redirect_code).toBe(302);
    expect(link.expires_at).toBeNull();
    expect(link.tags).toEqual([]);
    expect(link.external_ref).toBeNull();
    expect(link.version).toBe(1);
    expect(link.created_by).toBe("user:alice@example.com");
    expect(link.updated_by).toBe("user:alice@example.com");
    expect(link.created_at).toBe(NOW_ISO);
    expect(link.updated_at).toBe(NOW_ISO);
    expect(link.deleted_at).toBeNull();
  });

  it("uses the single mount when no host is given", async () => {
    const { links } = makeServices({
      env: { MOUNTS: [{ host: "solo.example", prefix: "/s/", fallback: "https://elsewhere.example/" }] },
    });
    const { link } = await links.create({ target_url: "https://example.org/page" }, USER);
    expect(link.host).toBe("solo.example");
    expect(link.short_url).toBe(`https://solo.example/s/${link.path}`);
  });

  it("rejects a create without host when several mounts exist and no default is set", async () => {
    const { links } = makeServices();
    const error = await links.create({ target_url: "https://example.org/page" }, USER).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SignpostError);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.[0]?.path).toBe("host");
  });

  it("rejects a host that is not a mount", async () => {
    const { links } = makeServices();
    const error = await links
      .create({ host: "other.example", target_url: "https://example.org/page" }, USER)
      .catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.[0]?.path).toBe("host");
  });

  it("normalizes timestamps to the UTC form", async () => {
    const { links } = makeServices();
    const { link } = await links.create(
      { host: "example.com", target_url: "https://example.org/a", expires_at: "2027-01-01T08:30:00+08:00" },
      USER,
    );
    expect(link.expires_at).toBe("2027-01-01T00:30:00.000Z");
  });

  it("normalizes tags: trim, lower-case, dedupe", async () => {
    const { links } = makeServices();
    const { link } = await links.create(
      { host: "example.com", target_url: "https://example.org/a", tags: [" Blog ", "blog", "Threads"] },
      USER,
    );
    expect(link.tags).toEqual(["blog", "threads"]);
  });
});

describe("LinkService.create: paths", () => {
  it("accepts an explicit multi-segment path and stores it", async () => {
    const { links } = makeServices();
    const { link } = await links.create(
      { host: "example.com", target_url: "https://example.org/a", path: "news/2026/launch" },
      USER,
    );
    expect(link.path).toBe("news/2026/launch");
    expect(link.short_url).toBe(`https://example.com/go/news/2026/launch`);
  });

  it("rejects an invalid path", async () => {
    const { links } = makeServices();
    for (const path of ["a b", "a//b", ".", "a/../b", "café"]) {
      const error = await links
        .create({ host: "example.com", target_url: "https://example.org/a", path }, USER)
        .catch((e: unknown) => e);
      expect((error as SignpostError).code, `path ${path}`).toBe("invalid_input");
      expect((error as SignpostError).issues?.[0]?.path).toBe("path");
    }
  });

  it("a taken path is 409 path_taken with the holder's id", async () => {
    const { links } = makeServices();
    const first = await links.create({ host: "example.com", target_url: "https://example.org/a", path: "taken" }, USER);
    const error = await links
      .create({ host: "example.com", target_url: "https://example.org/b", path: "taken" }, USER)
      .catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("path_taken");
    expect((error as SignpostError).details).toEqual({ link_id: first.link.id, deleted: false });
  });

  it("a path held by a soft-deleted link is still 409 path_taken, details.deleted true", async () => {
    const { links } = makeServices();
    const first = await links.create({ host: "example.com", target_url: "https://example.org/a", path: "gone" }, USER);
    await links.delete(first.link.id, USER);
    const error = await links
      .create({ host: "example.com", target_url: "https://example.org/b", path: "gone" }, USER)
      .catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("path_taken");
    expect((error as SignpostError).details).toEqual({ link_id: first.link.id, deleted: true });
  });

  it("the same path is allowed on another mount host", async () => {
    const { links } = makeServices();
    await links.create({ host: "example.com", path: "shared", target_url: "https://example.org/a" }, USER);
    const second = await links.create(
      { host: "shop.example", path: "shared", target_url: "https://example.org/b" },
      USER,
    );
    expect(second.created).toBe(true);
  });

  it("retries a generated path that collides and then gives up with 500 internal", async () => {
    // A random function that always maps to the same character, so every attempt collides.
    const ones = (n: number) => new Uint8Array(n).fill(24); // PATH_ALPHABET[24] === "a"
    const { links } = makeServices({ random: ones });
    await links.create({ host: "example.com", path: "aaaaaaa", target_url: "https://example.org/a" }, USER);
    const error = await links
      .create({ host: "example.com", target_url: "https://example.org/b" }, USER)
      .catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("internal");
  });

  it("a generated path wins after a collision when a free path is found", async () => {
    // First random draw collides with an existing path, the next one is free.
    const seq = [24, 25, 26];
    let call = 0;
    const { links } = makeServices({
      random: (n: number) => {
        const value = seq[Math.min(call++, seq.length - 1)];
        return new Uint8Array(n).fill(value);
      },
    });
    await links.create({ host: "example.com", path: "aaaaaaa", target_url: "https://example.org/a" }, USER);
    const { link, created } = await links.create({ host: "example.com", target_url: "https://example.org/b" }, USER);
    expect(created).toBe(true);
    expect(link.path).toBe("bbbbbbb");
  });
});

describe("LinkService.create: target", () => {
  it("rejects a target pointing into a mount", async () => {
    const { links } = makeServices();
    for (const target of ["https://example.com/go/x", "http://shop.example/anything"]) {
      const error = await links.create({ host: "example.com", target_url: target }, USER).catch((e: unknown) => e);
      expect((error as SignpostError).code, target).toBe("invalid_input");
      expect((error as SignpostError).issues?.[0]?.path).toBe("target_url");
    }
  });

  it("rejects non-http targets, credentials and over-long URLs", async () => {
    const { links } = makeServices();
    for (const target of [
      "ftp://example.org/file",
      "https://user:pass@example.org/",
      `https://example.org/${"a".repeat(2100)}`,
      "not a url",
    ]) {
      const error = await links.create({ host: "example.com", target_url: target }, USER).catch((e: unknown) => e);
      expect((error as SignpostError).code, target).toBe("invalid_input");
    }
  });

  it("stores the canonical href form", async () => {
    const { links } = makeServices();
    const { link } = await links.create({ host: "example.com", target_url: "https://EXAMPLE.org/pa/th" }, USER);
    expect(link.target_url).toBe("https://example.org/pa/th");
  });
});

describe("LinkService.create: external_ref idempotency", () => {
  it("replaying the same create returns the existing link with created: false", async () => {
    const { links } = makeServices();
    const input = {
      host: "example.com",
      path: "hello",
      target_url: "https://example.org/a",
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring",
      external_ref: "social:post:1",
      tags: ["blog"],
      status: "disabled" as const,
      redirect_code: 301 as const,
    };
    const first = await links.create(input, USER);
    const replay = await links.create({ ...input, tags: ["other"], status: "active" }, USER);
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.link.id).toBe(first.link.id);
    expect(replay.link.tags).toEqual(["blog"]); // ignored on replay
  });

  it("path is compared only when the caller gave one", async () => {
    const { links } = makeServices();
    const base = { host: "example.com", target_url: "https://example.org/a", external_ref: "ref:1" };
    const first = await links.create(base, USER);
    // Replaying with the same explicit path is the same create; without a path the generated one is not compared.
    const replay = await links.create({ ...base, path: first.link.path }, USER);
    expect(replay.created).toBe(false);
    expect(replay.link.id).toBe(first.link.id);
    // But a different explicit path is a conflict (covered further in the conflicts test).
  });

  it("different content is 409 external_ref_conflict", async () => {
    const { links } = makeServices();
    const base = {
      host: "example.com",
      target_url: "https://example.org/a",
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring",
      external_ref: "ref:2",
    };
    await links.create(base, USER);
    for (const changed of [
      { ...base, target_url: "https://example.org/other" },
      { ...base, utm_campaign: "summer" },
      { ...base, utm_source: "newsletter" },
      { ...base, host: "shop.example" },
      { ...base, path: "other-path" },
    ]) {
      const error = await links.create(changed, USER).catch((e: unknown) => e);
      expect((error as SignpostError).code, JSON.stringify(changed)).toBe("external_ref_conflict");
    }
  });

  it("a replay of a deleted original is 409 link_deleted", async () => {
    const { links } = makeServices();
    const base = { host: "example.com", target_url: "https://example.org/a", external_ref: "ref:3" };
    const first = await links.create(base, USER);
    await links.delete(first.link.id, USER);
    const error = await links.create(base, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("link_deleted");
  });

  it("two concurrent creates with the same external_ref resolve without a 500", async () => {
    const { links } = makeServices();
    const input = { host: "example.com", target_url: "https://example.org/a", external_ref: "race:1" };
    const results = await Promise.allSettled([links.create(input, USER), links.create(input, USER)]);
    const fulfilled = results
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof links.create>>> => r.status === "fulfilled")
      .map((r) => r.value);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    // Either both return the same link (one created, one replayed) or one gets a 409. Never internal.
    for (const rejection of rejected) {
      const error = rejection.reason as SignpostError;
      expect(error.code).not.toBe("internal");
      expect(error.code).not.toBe("invalid_input");
    }
    if (rejected.length === 0) {
      expect(fulfilled).toHaveLength(2);
      expect(fulfilled[0]?.link.id).toBe(fulfilled[1]?.link.id);
      expect([fulfilled[0]?.created, fulfilled[1]?.created].sort()).toEqual([false, true]);
    } else {
      expect(fulfilled).toHaveLength(1);
      expect(rejected[0]?.reason.code).toMatch(/external_ref_conflict|link_deleted|path_taken/);
    }
    const all = await links.list({ external_ref: "race:1" });
    expect(all.items).toHaveLength(1);
  });

  it("many concurrent creates with the same external_ref leave exactly one link", async () => {
    const { links } = makeServices();
    const input = { host: "example.com", target_url: "https://example.org/a", external_ref: "race:2" };
    const attempts = Array.from({ length: 5 }, () => links.create(input, USER));
    const settled = await Promise.allSettled(attempts);
    const reasons = settled
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => (r.reason as SignpostError).code);
    for (const code of reasons) expect(code).not.toBe("internal");
    const all = await links.list({ external_ref: "race:2" });
    expect(all.items).toHaveLength(1);
  });
});

describe("LinkService.create: UTM and presets", () => {
  it("copies preset values, explicit fields win", async () => {
    const { links, presets } = makeServices();
    await presets.create(
      { name: "spring", utm_source: "Threads", utm_medium: "social", utm_campaign: "spring-sale" },
      USER,
    );
    const { link } = await links.create(
      { host: "example.com", target_url: "https://example.org/a", utm_preset: "spring", utm_campaign: "other" },
      USER,
    );
    // Preset values are normalized (lower-cased) on copy.
    expect(link.utm_source).toBe("threads");
    expect(link.utm_medium).toBe("social");
    expect(link.utm_campaign).toBe("other");
    expect(link.final_url).toBe("https://example.org/a?utm_source=threads&utm_medium=social&utm_campaign=other");
  });

  it("an unknown preset is 400 on utm_preset", async () => {
    const { links } = makeServices();
    const error = await links
      .create({ host: "example.com", target_url: "https://example.org/a", utm_preset: "nope" }, USER)
      .catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.[0]?.path).toBe("utm_preset");
  });

  it("required UTM fields are enforced once any is set", async () => {
    const { links } = makeServices();
    const error = await links
      .create({ host: "example.com", target_url: "https://example.org/a", utm_source: "threads" }, USER)
      .catch((e: unknown) => e);
    const signpostError = error as SignpostError;
    expect(signpostError.code).toBe("invalid_input");
    const paths = signpostError.issues?.map((issue) => issue.path);
    expect(paths).toContain("utm_medium");
    expect(paths).toContain("utm_campaign");
  });

  it("disallowed characters are rejected", async () => {
    const { links } = makeServices();
    const error = await links
      .create(
        {
          host: "example.com",
          target_url: "https://example.org/a",
          utm_source: "a b",
          utm_medium: "x",
          utm_campaign: "y",
        },
        USER,
      )
      .catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.[0]?.path).toBe("utm_source");
  });
});
