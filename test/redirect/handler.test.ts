import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import {
  AE_COLUMNS,
  type DataPoint,
  isValidPath,
  LOOKUP_KEY_PREFIX,
  lookupCacheKey,
  parseMounts,
  type ResolvedMount,
  resolveMount,
} from "../../src/contract";
import type { Env } from "../../src/env";
import { handleRedirect } from "../../src/redirect";

const FALLBACK = "https://example.com/";
const NOW = "2026-12-06T08:00:00.000Z";

// ----- Fixtures and helpers ----------------------------------------------------------------------------------------

const MOUNTS = parseMounts(env.MOUNTS, env.ADMIN_HOST);

/** Every test uses a fresh path so the shared Cache API cannot leak records between tests. */
let nextPath = 0;
function freshPath(): string {
  nextPath += 1;
  return `p${nextPath}abc`;
}

interface FixtureLink {
  host?: string;
  path: string;
  target_url?: string;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_term?: string | null;
  utm_content?: string | null;
  status?: "active" | "disabled";
  expires_at?: string | null;
  redirect_code?: number;
  deleted_at?: string | null;
}

let nextId = 1000;
async function addLink(fix: FixtureLink): Promise<number> {
  const id = ++nextId;
  await env.DB.prepare(
    "INSERT INTO links (id, host, path, target_url, utm_source, utm_medium, utm_campaign, utm_term, utm_content, status, expires_at, redirect_code, external_ref, tags, version, created_by, updated_by, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      fix.host ?? "example.com",
      fix.path,
      fix.target_url ?? "https://example.com/landing",
      fix.utm_source ?? "threads",
      fix.utm_medium ?? "social",
      fix.utm_campaign ?? "spring",
      fix.utm_term ?? null,
      fix.utm_content ?? null,
      fix.status ?? "active",
      fix.expires_at ?? null,
      fix.redirect_code ?? 302,
      null,
      "[]",
      1,
      "user:test@example.com",
      "user:test@example.com",
      NOW,
      NOW,
      fix.deleted_at ?? null,
    )
    .run();
  return id;
}

/** D1 wrapper that counts every method call, so tests can assert that no database read happens. */
function countingDb(db: D1Database): { db: D1Database; calls: () => number } {
  let calls = 0;
  const proxy = new Proxy(db, {
    get(target, property) {
      const value = Reflect.get(target, property);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls++;
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { db: proxy as D1Database, calls: () => calls };
}

interface TestSetup {
  e: Env;
  events: DataPoint[];
  dbCalls: () => number;
  waited: Promise<unknown>[];
}

function setup(db: D1Database = env.DB): TestSetup {
  const events: DataPoint[] = [];
  const counted = countingDb(db);
  const waited: Promise<unknown>[] = [];
  const e: Env = {
    ...env,
    DB: counted.db,
    EVENTS: {
      writeDataPoint: (point) => {
        events.push(point as DataPoint);
      },
    } as AnalyticsEngineDataset,
  };
  return { e, events, dbCalls: counted.calls, waited };
}

function resolvedFor(url: string, pathOverride?: string): ResolvedMount {
  const resolved = resolveMount(new URL(url), MOUNTS);
  if (!resolved) throw new Error(`not a mount: ${url}`);
  if (pathOverride === undefined) return resolved;
  return { ...resolved, path: pathOverride, valid: isValidPath(pathOverride) };
}

async function callRedirect(
  url: string,
  setup_: TestSetup,
  init: RequestInit = {},
  pathOverride?: string,
): Promise<Response> {
  return handleRedirect(new Request(url, init), setup_.e, setupContext(setup_), resolvedFor(url, pathOverride));
}

function setupContext(s: TestSetup): ExecutionContext {
  return {
    waitUntil: (promise: Promise<unknown>) => {
      s.waited.push(promise);
    },
    passThroughOnException: () => {},
  } as ExecutionContext;
}

/** Lets the `ctx.waitUntil` cache puts settle. */
async function flush(s: TestSetup): Promise<void> {
  await Promise.allSettled(s.waited);
  s.waited.length = 0;
}

/** Blob/double slot position from the column name ("blob7" -> 6). */
function at(column: string): number {
  return Number(column.replace(/^\D+/, "")) - 1;
}

function missWith(events: DataPoint[], reason: string): DataPoint | undefined {
  return events.find((p) => p.blobs[at(AE_COLUMNS.reason)] === reason);
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM link_daily"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM utm_presets"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare("DELETE FROM rollup_runs"),
  ]);
});

// ----- Tests -------------------------------------------------------------------------------------------------------

describe("handleRedirect: methods", () => {
  it("answers 405 with Allow for methods other than GET and HEAD, without counting or reading", async () => {
    const path = freshPath();
    await addLink({ path });
    const s = setup();
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
      const response = await callRedirect(`https://example.com/go/${path}`, s, { method });
      expect(response.status, method).toBe(405);
      expect(response.headers.get("Allow"), method).toBe("GET, HEAD");
    }
    await flush(s);
    expect(s.events).toEqual([]);
    expect(s.dbCalls()).toBe(0);
  });
});

describe("handleRedirect: invalid paths", () => {
  it("falls back without a database read and records the invalid_path miss", async () => {
    const s = setup();
    const cases: Array<[url: string, path: string]> = [
      ["https://example.com/go/", ""],
      ["https://example.com/go/a//b", "a//b"],
      ["https://example.com/go/a%20b", "a%20b"],
      ["https://example.com/go/caf%C3%A9", "caf%C3%A9"],
      [`https://example.com/go/${"a".repeat(201)}`, "a".repeat(201)],
    ];
    for (const [url, path] of cases) {
      const response = await callRedirect(url, s);
      expect(response.status, url).toBe(302);
      expect(response.headers.get("Location"), url).toBe(FALLBACK);
      expect(response.headers.get("Cache-Control"), url).toBe("no-store");
      expect(response.headers.get("Referrer-Policy"), url).toBe("no-referrer");
      const miss = s.events.at(-1);
      expect(miss, url).toBeDefined();
      expect(miss?.indexes[0], url).toBe("example.com");
      expect(miss?.blobs[at(AE_COLUMNS.kind)], url).toBe("miss");
      expect(miss?.blobs[at(AE_COLUMNS.path)], url).toBe(path.slice(0, 200));
      expect(miss?.blobs[at(AE_COLUMNS.reason)], url).toBe("invalid_path");
      expect(miss?.doubles[at(AE_COLUMNS.link_id)], url).toBe(0);
    }
    await flush(s);
    expect(s.dbCalls()).toBe(0);
  });

  it("rejects dot segments the URL parser would otherwise normalise away", async () => {
    const s = setup();
    for (const segment of [".", ".."]) {
      const response = await callRedirect("https://example.com/go/whatever", s, {}, segment);
      expect(response.status, segment).toBe(302);
      expect(response.headers.get("Location"), segment).toBe(FALLBACK);
      expect(missWith(s.events, "invalid_path"), segment).toBeDefined();
    }
    await flush(s);
    expect(s.dbCalls()).toBe(0);
  });
});

describe("handleRedirect: found links", () => {
  it("redirects with the link's code and the UTM-merged target, and records the click", async () => {
    const path = freshPath();
    const id = await addLink({
      path,
      target_url: "https://example.com/landing?utm_source=old&keep=1#frag",
      redirect_code: 301,
    });
    const s = setup();
    const response = await callRedirect(`https://example.com/go/${path}`, s, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0.0.20.109",
        Referer: "https://lurker.example/page?secret=1",
      },
    });
    expect(response.status).toBe(301);
    expect(response.headers.get("Location")).toBe(
      "https://example.com/landing?keep=1&utm_source=threads&utm_medium=social&utm_campaign=spring#frag",
    );
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(s.events.length).toBe(1);
    const click = s.events[0];
    expect(click.indexes[0]).toBe(String(id));
    expect(click.blobs[at(AE_COLUMNS.kind)]).toBe("click");
    expect(click.blobs[at(AE_COLUMNS.host)]).toBe("example.com");
    expect(click.blobs[at(AE_COLUMNS.path)]).toBe("");
    // No `cf` on a directly constructed request: stored as XX.
    expect(click.blobs[at(AE_COLUMNS.country)]).toBe("XX");
    // Referrer host only, never the full URL or query.
    expect(click.blobs[at(AE_COLUMNS.referrer)]).toBe("lurker.example");
    expect(click.blobs[at(AE_COLUMNS.device)]).toBe("mobile");
    expect(click.blobs[at(AE_COLUMNS.browser)]).toBe("instagram");
    expect(click.blobs[at(AE_COLUMNS.os)]).toBe("ios");
    expect(click.blobs[at(AE_COLUMNS.reason)]).toBe("");
    expect(click.doubles[at(AE_COLUMNS.link_id)]).toBe(id);
    expect(click.doubles[at(AE_COLUMNS.bot)]).toBe(0);
    expect(click.doubles[at(AE_COLUMNS.version)]).toBe(1);
  });

  it("flags bots in double2", async () => {
    const path = freshPath();
    await addLink({ path });
    const s = setup();
    await callRedirect(`https://example.com/go/${path}`, s, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" },
    });
    expect(s.events.length).toBe(1);
    expect(s.events[0].doubles[at(AE_COLUMNS.bot)]).toBe(1);
  });

  it("redirects a HEAD request without writing any event", async () => {
    const path = freshPath();
    await addLink({ path });
    const s = setup();
    const response = await callRedirect(`https://example.com/go/${path}`, s, { method: "HEAD" });
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      `https://example.com/landing?utm_source=threads&utm_medium=social&utm_campaign=spring`,
    );
    await flush(s);
    expect(s.events).toEqual([]);
    expect(s.dbCalls()).toBeGreaterThan(0);
  });
});

describe("handleRedirect: misses that reach the database", () => {
  it("falls back for a disabled link, records the reason, and caches the record as found", async () => {
    const path = freshPath();
    const id = await addLink({ path, status: "disabled" });
    const s = setup();
    const first = await callRedirect(`https://example.com/go/${path}`, s);
    expect(first.status).toBe(302);
    expect(first.headers.get("Location")).toBe(FALLBACK);
    const miss = missWith(s.events, "disabled");
    expect(miss?.doubles[at(AE_COLUMNS.link_id)]).toBe(id);
    await flush(s);

    const key = lookupCacheKey("example.com", path);
    const cached = await caches.default.match(key);
    expect(cached).toBeDefined();
    expect(cached?.headers.get("Cache-Control")).toBe("public, max-age=60");
    const record = await cached?.json();
    expect(record).toMatchObject({ v: 1, found: true, link_id: id, status: "disabled" });

    // A second request is served from the cache without another database read.
    const callsAfterFirst = s.dbCalls();
    const second = await callRedirect(`https://example.com/go/${path}`, s);
    expect(second.status).toBe(302);
    expect(s.dbCalls()).toBe(callsAfterFirst);
    expect(missWith(s.events, "disabled")).toBeDefined();
  });

  it("falls back for an expired link with reason expired", async () => {
    const path = freshPath();
    const id = await addLink({ path, expires_at: "2026-01-01T00:00:00.000Z" });
    const s = setup();
    const response = await callRedirect(`https://example.com/go/${path}`, s);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(FALLBACK);
    const miss = missWith(s.events, "expired");
    expect(miss?.doubles[at(AE_COLUMNS.link_id)]).toBe(id);
    await flush(s);
  });

  it("treats a deleted link as not found", async () => {
    const path = freshPath();
    await addLink({ path, deleted_at: NOW });
    const s = setup();
    const response = await callRedirect(`https://example.com/go/${path}`, s);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(FALLBACK);
    const miss = missWith(s.events, "not_found");
    expect(miss?.doubles[at(AE_COLUMNS.link_id)]).toBe(0);
    await flush(s);
  });

  it("falls back for an unknown path and caches the not-found miss", async () => {
    const path = freshPath();
    const s = setup();
    const first = await callRedirect(`https://example.com/go/${path}`, s);
    expect(first.status).toBe(302);
    expect(first.headers.get("Location")).toBe(FALLBACK);
    expect(missWith(s.events, "not_found")).toBeDefined();
    expect(s.dbCalls()).toBeGreaterThan(0);
    await flush(s);

    const key = lookupCacheKey("example.com", path);
    const cached = await caches.default.match(key);
    expect(cached).toBeDefined();
    expect(cached?.headers.get("Cache-Control")).toBe("public, max-age=15");
    expect(await cached?.json()).toEqual({ v: 1, found: false });

    const callsAfterFirst = s.dbCalls();
    const second = await callRedirect(`https://example.com/go/${path}`, s);
    expect(second.status).toBe(302);
    expect(second.headers.get("Location")).toBe(FALLBACK);
    expect(s.dbCalls()).toBe(callsAfterFirst);
    expect(missWith(s.events, "not_found")).toBeDefined();
  });
});

describe("handleRedirect: cache semantics", () => {
  it("serves a cached found record without a database read", async () => {
    const path = freshPath();
    const s = setup();
    await caches.default.put(
      lookupCacheKey("example.com", path),
      new Response(
        JSON.stringify({
          v: 1,
          found: true,
          link_id: 4242,
          final_url: "https://example.com/cached",
          redirect_code: 307,
          status: "active",
          expires_at: null,
        }),
        { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" } },
      ),
    );
    const response = await callRedirect(`https://example.com/go/${path}`, s);
    expect(response.status).toBe(307);
    expect(response.headers.get("Location")).toBe("https://example.com/cached");
    expect(s.events.length).toBe(1);
    expect(s.events[0].doubles[at(AE_COLUMNS.link_id)]).toBe(4242);
    await flush(s);
    expect(s.dbCalls()).toBe(0);
  });

  it("re-checks expires_at on a cached hit and falls back for a stale record", async () => {
    const path = freshPath();
    const s = setup();
    await caches.default.put(
      lookupCacheKey("example.com", path),
      new Response(
        JSON.stringify({
          v: 1,
          found: true,
          link_id: 4242,
          final_url: "https://example.com/stale",
          redirect_code: 302,
          status: "active",
          expires_at: "2026-01-01T00:00:00.000Z",
        }),
        { headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=60" } },
      ),
    );
    const response = await callRedirect(`https://example.com/go/${path}`, s);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(FALLBACK);
    const miss = missWith(s.events, "expired");
    expect(miss?.doubles[at(AE_COLUMNS.link_id)]).toBe(4242);
    await flush(s);
    expect(s.dbCalls()).toBe(0);
  });

  it("does not cache the 302 response itself", async () => {
    const path = freshPath();
    await addLink({ path });
    const s = setup();
    await callRedirect(`https://example.com/go/${path}`, s);
    await flush(s);
    // The cache holds the lookup record, keyed on the synthetic host.
    expect(await caches.default.match(lookupCacheKey("example.com", path))).toBeDefined();
    expect(await caches.default.match(`https://example.com/go/${path}`)).toBeUndefined();
    expect(LOOKUP_KEY_PREFIX).toBe("https://cache.signpost.invalid/lookup/v1/");
  });

  it("does not cache a miss when the database read fails", async () => {
    const path = freshPath();
    const s = setup();
    const failing = {
      withSession: () => {
        throw new Error("replica down");
      },
    } as unknown as D1Database;
    const failed: TestSetup = { ...s, e: { ...s.e, DB: failing } };
    const response = await callRedirect(`https://example.com/go/${path}`, failed);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(FALLBACK);
    await flush(failed);
    expect(await caches.default.match(lookupCacheKey("example.com", path))).toBeUndefined();
    expect(missWith(failed.events, "not_found")).toBeDefined();
  });
});

describe("handleRedirect: wiring through the worker", () => {
  it("serves redirects end to end via the router", async () => {
    const path = freshPath();
    await addLink({ path });
    // fetch() follows redirects; we want the redirect itself.
    const response = await SELF.fetch(`https://example.com/go/${path}`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe(
      "https://example.com/landing?utm_source=threads&utm_medium=social&utm_campaign=spring",
    );
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");

    const miss = await SELF.fetch(`https://example.com/go/${path}nope`, { method: "HEAD", redirect: "manual" });
    expect(miss.status).toBe(302);
    expect(miss.headers.get("Location")).toBe(FALLBACK);
  });
});
