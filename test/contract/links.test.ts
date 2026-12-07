import { describe, expect, it } from "vitest";
import {
  generatePath,
  isExpired,
  isSameCreate,
  isValidPath,
  type LinkRow,
  linkState,
  normalizeTags,
  PATH_ALPHABET,
  parseMounts,
  resolveCreateHost,
  rowToLink,
  SignpostError,
  validateLinkPath,
  validateTargetUrl,
} from "../../src/contract";

const mounts = parseMounts(
  [
    { host: "example.com", prefix: "/go/", fallback: "https://example.com/" },
    { host: "shop.example", prefix: "/", fallback: "https://www.shop.example/" },
  ],
  "admin.example.com",
);

function code(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof SignpostError ? `${e.code}:${e.issues?.[0]?.path}` : "other";
  }
}

describe("validateTargetUrl", () => {
  it("returns the canonical URL for http and https", () => {
    expect(validateTargetUrl("https://example.com/blog/hello", mounts)).toBe("https://example.com/blog/hello");
    expect(validateTargetUrl("  http://Other.example  ", mounts)).toBe("http://other.example/");
    expect(validateTargetUrl("https://example.com/", mounts)).toBe("https://example.com/");
  });

  it("rejects other schemes, credentials and garbage", () => {
    for (const bad of [
      "ftp://x.example/",
      "javascript:alert(1)",
      "data:text/html,x",
      "//x.example",
      "/relative",
      "nope",
      "https://u:p@x.example/",
      "",
    ]) {
      expect(
        code(() => validateTargetUrl(bad, mounts)),
        bad,
      ).toBe("invalid_input:target_url");
    }
  });

  it("rejects URLs longer than 2048 characters", () => {
    expect(code(() => validateTargetUrl(`https://x.example/${"a".repeat(2100)}`, mounts))).toBe(
      "invalid_input:target_url",
    );
  });

  it("rejects URLs inside a mount, whatever the case, port or trailing dot", () => {
    for (const bad of [
      "https://example.com/go/abc",
      "http://EXAMPLE.com/go/",
      "https://example.com:8443/go/x",
      "https://example.com./go/x",
      "https://shop.example./",
      "https://shop.example/",
      "https://shop.example/any/thing",
    ]) {
      expect(
        code(() => validateTargetUrl(bad, mounts)),
        bad,
      ).toBe("invalid_input:target_url");
    }
  });

  it("allows a target host with a trailing dot outside a mount prefix", () => {
    expect(validateTargetUrl("https://example.com./blog", mounts)).toBe("https://example.com./blog");
  });

  it("allows the same host outside the prefix", () => {
    expect(validateTargetUrl("https://example.com/blog", mounts)).toBe("https://example.com/blog");
    expect(validateTargetUrl("https://example.com/gone", mounts)).toBe("https://example.com/gone");
  });

  it("does not let dot segments sneak into a mount", () => {
    expect(code(() => validateTargetUrl("https://example.com/x/../go/abc", mounts))).toBe("invalid_input:target_url");
  });
});

describe("validateLinkPath / resolveCreateHost", () => {
  it("applies the path rules", () => {
    expect(validateLinkPath("a/b-c")).toBe("a/b-c");
    expect(code(() => validateLinkPath("a//b"))).toBe("invalid_input:path");
  });

  it("picks the host: explicit, default setting, only mount", () => {
    expect(resolveCreateHost("shop.example", null, mounts).host).toBe("shop.example");
    expect(resolveCreateHost(undefined, "example.com", mounts).host).toBe("example.com");
    expect(resolveCreateHost(undefined, null, [mounts[0] as (typeof mounts)[number]]).host).toBe("example.com");
    expect(code(() => resolveCreateHost(undefined, null, mounts))).toBe("invalid_input:host");
    expect(code(() => resolveCreateHost("nope.example", null, mounts))).toBe("invalid_input:host");
  });
});

describe("normalizeTags", () => {
  it("trims, lower-cases and removes duplicates", () => {
    expect(normalizeTags([" Blog ", "THREADS", "blog", "雅思"])).toEqual(["blog", "threads", "雅思"]);
  });

  it("rejects empty tags, commas, control characters and long tags", () => {
    expect(code(() => normalizeTags(["  "]))).toBe("invalid_input:tags.0");
    expect(code(() => normalizeTags(["a", "b,c"]))).toBe("invalid_input:tags.1");
    expect(code(() => normalizeTags(["a\nb"]))).toBe("invalid_input:tags.0");
    expect(code(() => normalizeTags(["x".repeat(41)]))).toBe("invalid_input:tags.0");
  });
});

describe("generatePath", () => {
  it("returns the requested length from the alphabet, with no look-alikes", () => {
    for (const length of [4, 7, 16]) {
      const p = generatePath(length);
      expect(p).toHaveLength(length);
      expect([...p].every((c) => PATH_ALPHABET.includes(c))).toBe(true);
      expect(isValidPath(p)).toBe(true);
    }
    expect(PATH_ALPHABET).toHaveLength(57);
    for (const c of "IOl01") expect(PATH_ALPHABET).not.toContain(c);
  });

  it("is uniform: rejects bytes that would bias the result", () => {
    // 228 = 4 * 57 is the first rejected byte value; 228 and 255 are skipped, 0, 56 and 57 (-> 0) are used.
    expect(generatePath(3, () => new Uint8Array([228, 255, 0, 56, 57, 0, 0, 0]))).toBe(
      `${PATH_ALPHABET[0]}${PATH_ALPHABET[56]}${PATH_ALPHABET[0]}`,
    );
  });

  it("produces different paths", () => {
    expect(new Set(Array.from({ length: 200 }, () => generatePath(7))).size).toBe(200);
  });
});

describe("rowToLink", () => {
  const row: LinkRow = {
    id: 5,
    host: "example.com",
    path: "abc",
    target_url: "https://example.com/blog",
    utm_source: "threads",
    utm_medium: "social",
    utm_campaign: "spring",
    utm_term: null,
    utm_content: null,
    status: "active",
    expires_at: null,
    redirect_code: 302,
    external_ref: "blog:x:threads",
    tags: '["blog","threads"]',
    version: 2,
    created_by: "user:a@example.com",
    updated_by: "rpc:social",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-02T00:00:00.000Z",
    deleted_at: null,
  };

  it("parses tags and derives short_url and final_url", () => {
    const link = rowToLink(row, mounts);
    expect(link.tags).toEqual(["blog", "threads"]);
    expect(link.short_url).toBe("https://example.com/go/abc");
    expect(link.final_url).toBe("https://example.com/blog?utm_source=threads&utm_medium=social&utm_campaign=spring");
    expect(link.id).toBe(5);
    expect(link.version).toBe(2);
  });

  it("uses the root prefix when the mount is gone, and survives bad tags", () => {
    const link = rowToLink({ ...row, host: "gone.example", tags: "nope" }, mounts);
    expect(link.short_url).toBe("https://gone.example/abc");
    expect(link.tags).toEqual([]);
  });

  it("derives state and expiry", () => {
    expect(linkState({ status: "active", deleted_at: null })).toBe("active");
    expect(linkState({ status: "disabled", deleted_at: null })).toBe("disabled");
    expect(linkState({ status: "active", deleted_at: "2026-12-01T00:00:00.000Z" })).toBe("deleted");
    expect(isExpired({ expires_at: null }, "2026-12-06T00:00:00.000Z")).toBe(false);
    expect(isExpired({ expires_at: "2026-12-06T00:00:00.000Z" }, "2026-12-06T00:00:00.000Z")).toBe(true);
    expect(isExpired({ expires_at: "2026-12-07T00:00:00.000Z" }, "2026-12-06T00:00:00.000Z")).toBe(false);
  });
});

describe("isSameCreate (external_ref idempotency)", () => {
  const existing = {
    host: "example.com",
    path: "abc",
    target_url: "https://example.com/blog",
    utm_source: "threads",
    utm_medium: "social",
    utm_campaign: "spring",
    utm_term: null,
    utm_content: null,
  };
  const same = { ...existing, path: "abc" as string | undefined };

  it("matches identical host, path, target and UTM", () => {
    expect(isSameCreate(existing, same)).toBe(true);
  });

  it("ignores the path when the caller did not give one", () => {
    expect(isSameCreate(existing, { ...same, path: undefined })).toBe(true);
  });

  it("does not match when anything compared differs", () => {
    expect(isSameCreate(existing, { ...same, path: "other" })).toBe(false);
    expect(isSameCreate(existing, { ...same, host: "shop.example" })).toBe(false);
    expect(isSameCreate(existing, { ...same, target_url: "https://example.com/other" })).toBe(false);
    expect(isSameCreate(existing, { ...same, utm_campaign: "summer" })).toBe(false);
    expect(isSameCreate(existing, { ...same, utm_term: "x" })).toBe(false);
  });
});
