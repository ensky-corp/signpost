import { describe, expect, it } from "vitest";
import {
  getMounts,
  isValidPath,
  parseMounts,
  pathProblem,
  resolveMount,
  SignpostError,
  shortUrl,
} from "../../src/contract";

const ADMIN = "admin.example.com";
const good = [
  { host: "example.com", prefix: "/go/", fallback: "https://example.com/" },
  { host: "shop.example", prefix: "/", fallback: "https://www.shop.example/" },
];

function problems(raw: unknown, admin = ADMIN): string[] {
  try {
    parseMounts(raw, admin);
    return [];
  } catch (e) {
    expect(e).toBeInstanceOf(SignpostError);
    return (e as SignpostError).issues?.map((i) => `${i.path}: ${i.message}`) ?? [];
  }
}

describe("path rules", () => {
  it.each(["a", "abc-DEF_1.2~x", "a/b/c", "x".repeat(200)])("accepts %s", (p) => {
    expect(isValidPath(p)).toBe(true);
  });

  it.each([
    ["", /1-200/],
    ["x".repeat(201), /1-200/],
    ["a//b", /empty/],
    ["/a", /empty/],
    ["a/", /empty/],
    [".", /\./],
    ["a/../b", /\./],
    ["a/./b", /\./],
    ["a b", /may only contain/],
    ["a%20b", /may only contain/],
    ["café", /may only contain/],
    ["a?b", /may only contain/],
  ])("rejects %j", (p, message) => {
    expect(pathProblem(p)).toMatch(message);
  });
});

describe("parseMounts", () => {
  it("accepts a valid list, as array or JSON text", () => {
    expect(parseMounts(good, ADMIN)).toEqual(good);
    expect(parseMounts(JSON.stringify(good), ADMIN)).toEqual(good);
  });

  it("requires a non-empty array and valid JSON", () => {
    expect(problems([])).toEqual(["MOUNTS: MOUNTS must be a non-empty array"]);
    expect(problems("{")).toEqual(["MOUNTS: MOUNTS is not valid JSON"]);
    expect(problems({})).toEqual(["MOUNTS: MOUNTS must be a non-empty array"]);
    expect(problems([{ host: "example.com" }])[0]).toMatch(/MOUNTS\.0/);
  });

  it("checks prefixes", () => {
    const one = (prefix: string) => problems([{ host: "example.com", prefix, fallback: "https://other.example/" }]);
    expect(one("/")).toEqual([]);
    expect(one("/go/")).toEqual([]);
    expect(one("/a/b/")).toEqual([]);
    expect(one("go/")[0]).toMatch(/start and end/);
    expect(one("/go")[0]).toMatch(/start and end/);
    expect(one("//")[0]).toMatch(/Prefix segments/);
    expect(one("/../")[0]).toMatch(/Prefix segments/);
    expect(one("/a b/")[0]).toMatch(/Prefix segments/);
  });

  it("allows one mount per host", () => {
    const dup = [good[0], { ...good[0], prefix: "/x/" }];
    expect(problems(dup)).toEqual(["MOUNTS.1.host: Only one mount per host"]);
  });

  it("keeps mounts off the admin host", () => {
    expect(problems([{ host: "admin.example.com", prefix: "/go/", fallback: "https://example.com/" }])).toEqual([
      "MOUNTS.0.host: A mount must not use the admin host",
    ]);
    expect(
      problems([{ host: "ADMIN.example.com", prefix: "/go/", fallback: "https://example.com/" }]).length,
    ).toBeGreaterThan(0);
  });

  it("validates host names", () => {
    for (const host of ["Example.com", "example.com:8080", "https://example.com", "exa mple.com", "-a.com", ""]) {
      expect(problems([{ host, prefix: "/", fallback: "https://other.example/" }])[0]).toMatch(/host/);
    }
  });

  it("requires an http(s) fallback without credentials", () => {
    for (const fallback of [
      "ftp://example.com/",
      "/relative",
      "javascript:alert(1)",
      "https://user:pw@example.com/",
      "nope",
    ]) {
      expect(problems([{ host: "example.com", prefix: "/go/", fallback }])[0]).toMatch(/fallback/);
    }
  });

  it("rejects a fallback that points back into a mount", () => {
    expect(problems([{ host: "example.com", prefix: "/go/", fallback: "https://example.com/go/x" }])[0]).toMatch(
      /loop/,
    );
    // A root mount cannot fall back to its own host at all.
    expect(problems([{ host: "shop.example", prefix: "/", fallback: "https://shop.example/home" }])[0]).toMatch(/loop/);
    // Another mount's prefix counts too.
    expect(problems([good[0], { host: "shop.example", prefix: "/", fallback: "https://example.com/go/" }])[0]).toMatch(
      /loop/,
    );
    // The same host outside the prefix is fine.
    expect(problems([{ host: "example.com", prefix: "/go/", fallback: "https://example.com/home" }])).toEqual([]);
  });

  it("reports every problem at once", () => {
    expect(problems([{ host: "Bad Host", prefix: "x", fallback: "nope" }]).length).toBe(3);
  });

  it("memoises per configuration", () => {
    const env = { MOUNTS: good, ADMIN_HOST: ADMIN };
    expect(getMounts(env)).toBe(getMounts({ ...env }));
  });
});

describe("resolveMount", () => {
  const mounts = parseMounts(good, ADMIN);
  const at = (url: string) => resolveMount(new URL(url), mounts);

  it("resolves a path under the prefix", () => {
    expect(at("https://example.com/go/abc")).toEqual({ mount: mounts[0], path: "abc", valid: true });
    expect(at("https://EXAMPLE.com/go/a/b?x=1#f")).toEqual({ mount: mounts[0], path: "a/b", valid: true });
  });

  it("resolves the root mount", () => {
    expect(at("https://shop.example/spring")).toEqual({ mount: mounts[1], path: "spring", valid: true });
    expect(at("https://shop.example/a/b")?.path).toBe("a/b");
  });

  it("returns a mount with valid=false for malformed paths", () => {
    expect(at("https://example.com/go/")).toEqual({ mount: mounts[0], path: "", valid: false });
    expect(at("https://example.com/go/a//b")?.valid).toBe(false);
    expect(at("https://example.com/go/a/")?.valid).toBe(false);
    expect(at("https://example.com/go/a%20b")?.valid).toBe(false);
    expect(at("https://example.com/go/a%2fb")?.valid).toBe(false);
    expect(at(`https://example.com/go/${"x".repeat(201)}`)?.valid).toBe(false);
    expect(at("https://shop.example/")).toEqual({ mount: mounts[1], path: "", valid: false });
  });

  it("returns null outside the mount", () => {
    expect(at("https://example.com/go")).toBeNull();
    expect(at("https://example.com/other")).toBeNull();
    expect(at("https://unknown.example/go/abc")).toBeNull();
    expect(at("https://admin.example.com/go/abc")).toBeNull();
  });

  it("collapses dot segments before matching, so they never reach a link lookup", () => {
    expect(at("https://example.com/go/../x")).toBeNull();
    expect(at("https://example.com/go/%2e%2e/x")).toBeNull();
    expect(at("https://example.com/go/a/../b")?.path).toBe("b");
  });
});

describe("shortUrl", () => {
  it("joins host, prefix and path", () => {
    expect(shortUrl({ host: "example.com", prefix: "/go/" }, "abc")).toBe("https://example.com/go/abc");
    expect(shortUrl({ host: "shop.example", prefix: "/" }, "abc")).toBe("https://shop.example/abc");
  });
});
