import {
  type AnalyticsEvent,
  buildDataPoint,
  buildFinalUrl,
  isExpired,
  LOOKUP_TTL_FOUND_SECONDS,
  LOOKUP_TTL_NOT_FOUND_SECONDS,
  type LookupRecord,
  lookupCacheKey,
  type MissReason,
  parseLookupRecord,
  pickUtm,
  type ResolvedMount,
  type VisitorInfo,
} from "../contract";
import type { Env } from "../env";
import { parseUserAgent } from "./user-agent";

/**
 * The public redirect path: path check, Cache API lookup record, replica read, Analytics Engine write, response.
 * Called by `handleFetch` for every request that resolves to a mount (valid or not). Owner: U2.
 *
 * Flow (docs/design.md "Redirect path", docs/api.md "Redirect path contract"):
 *   1. Wrong method -> 405 (a wrong method is neither a click nor a miss; nothing is counted or read).
 *   2. Invalid path -> fallback, no database read, miss recorded with reason `invalid_path`.
 *   3. Cache API lookup of the lookup record (never the 302 itself). A cached hit re-checks `status` and
 *      `expires_at`, so a record may be up to one TTL old without redirecting to a dead link.
 *   4. Cache miss -> one replica read (`withSession("first-unconstrained")`), then the record is cached
 *      (found: 60 s, not found: 15 s) through `ctx.waitUntil`, so the put never delays the response.
 *   5. Found, active and not expired -> redirect with the record's code; `GET` writes a click event, `HEAD` none.
 *      Not found / disabled / expired / deleted -> fallback, miss recorded.
 *
 * Analytics Engine `writeDataPoint` is synchronous and non-blocking; the data point is built by the contract's
 * `buildDataPoint`. Never stored: IP address, full user agent, query string.
 */

/** The only columns the redirect path needs; one statement, at most one query per request. */
const LOOKUP_SQL =
  "SELECT id, target_url, utm_source, utm_medium, utm_campaign, utm_term, utm_content, status, expires_at, redirect_code FROM links WHERE host = ? AND path = ? AND deleted_at IS NULL LIMIT 1";

interface LinkLookupRow {
  id: number;
  target_url: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  status: "active" | "disabled";
  expires_at: string | null;
  redirect_code: 301 | 302 | 307 | 308;
}

export async function handleRedirect(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  resolved: ResolvedMount,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed();

  const visitor = visitorInfo(request);
  const host = resolved.mount.host;

  // Invalid path: fallback without touching the database.
  if (!resolved.valid) {
    writeEvent(env, { kind: "miss", host, path: resolved.path, reason: "invalid_path", ...visitor });
    return fallbackResponse(resolved.mount.fallback);
  }

  const key = lookupCacheKey(host, resolved.path);
  let record = await readCache(key);

  if (record === null) {
    const { row, failed } = await readLink(env, host, resolved.path);
    if (row === null) {
      // Unknown, or soft deleted (the query filters `deleted_at IS NULL`). A failed read is not cached, so the
      // next request retries the database instead of serving the miss for a whole TTL.
      if (!failed) ctx.waitUntil(putCache(key, { v: 1, found: false }, LOOKUP_TTL_NOT_FOUND_SECONDS));
      writeEvent(env, { kind: "miss", host, path: resolved.path, reason: "not_found", ...visitor });
      return fallbackResponse(resolved.mount.fallback);
    }
    record = recordFromRow(row);
    ctx.waitUntil(putCache(key, record, LOOKUP_TTL_FOUND_SECONDS));
  }

  // Every hit, cached or fresh, re-checks status and expiry before redirecting.
  if (record.found) {
    if (record.status === "active" && !isExpired({ expires_at: record.expires_at }, new Date().toISOString())) {
      if (request.method === "GET") {
        writeEvent(env, { kind: "click", link_id: record.link_id, host, ...visitor });
      }
      return redirectResponse(record.final_url, record.redirect_code);
    }
    const reason: MissReason = record.status === "disabled" ? "disabled" : "expired";
    writeEvent(env, { kind: "miss", host, path: resolved.path, reason, link_id: record.link_id, ...visitor });
    return fallbackResponse(resolved.mount.fallback);
  }

  writeEvent(env, { kind: "miss", host, path: resolved.path, reason: "not_found", ...visitor });
  return fallbackResponse(resolved.mount.fallback);
}

// ----- Visitor classification -------------------------------------------------------------------------------------

/** Visitor facts for the Analytics Engine write. Country falls back to `XX` when `request.cf` is missing. */
function visitorInfo(request: Request): VisitorInfo {
  const parsed = parseUserAgent(request.headers.get("User-Agent") ?? "");
  // `cf` is absent when the request arrives through a service binding; `buildDataPoint` stores `XX` then.
  const cf = request.cf as { country?: string } | undefined;
  return {
    country: cf?.country ?? null,
    referrer_host: referrerHost(request.headers.get("Referer")),
    device: parsed.device,
    browser: parsed.browser,
    os: parsed.os,
    bot: parsed.bot,
  };
}

/** Host of the `Referer` header only; a header that does not parse as a URL counts as a direct visit. */
function referrerHost(value: string | null): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname || null;
  } catch {
    return null;
  }
}

function writeEvent(env: Env, event: AnalyticsEvent): void {
  env.EVENTS.writeDataPoint(buildDataPoint(event));
}

// ----- Lookup record ----------------------------------------------------------------------------------------------

/** Builds the cached record: the final URL is resolved now, so a cache hit needs no URL work. */
function recordFromRow(row: LinkLookupRow): LookupRecord {
  return {
    v: 1,
    found: true,
    link_id: row.id,
    final_url: buildFinalUrl(row.target_url, pickUtm(row)),
    redirect_code: row.redirect_code,
    status: row.status,
    expires_at: row.expires_at,
  };
}

/** Cache API read of the lookup record. Anything unexpected is a cache miss, never an error. */
async function readCache(key: string): Promise<LookupRecord | null> {
  try {
    const cached = await caches.default.match(key);
    if (!cached) return null;
    return parseLookupRecord(await cached.json());
  } catch {
    return null;
  }
}

/** Cache API write of the lookup record. Always called through `ctx.waitUntil`. */
function putCache(key: string, record: LookupRecord, ttlSeconds: number): Promise<void> {
  return caches.default.put(
    key,
    new Response(JSON.stringify(record), {
      headers: { "Content-Type": "application/json", "Cache-Control": `public, max-age=${ttlSeconds}` },
    }),
  );
}

/** One replica read; only this path opens a session. An unreachable replica sends the visitor to the fallback. */
async function readLink(env: Env, host: string, path: string): Promise<{ row: LinkLookupRow | null; failed: boolean }> {
  try {
    const session = env.DB.withSession("first-unconstrained");
    const row = await session.prepare(LOOKUP_SQL).bind(host, path).first<LinkLookupRow>();
    return { row, failed: false };
  } catch {
    return { row: null, failed: true };
  }
}

// ----- Responses --------------------------------------------------------------------------------------------------

/** Redirect or fallback: both are `no-store` (nothing about the response may be cached) and hide the referrer. */
function redirectResponse(location: string, status: 301 | 302 | 307 | 308): Response {
  const headers = new Headers();
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(null, { status, headers });
}

function fallbackResponse(fallback: string): Response {
  return redirectResponse(fallback, 302);
}

function methodNotAllowed(): Response {
  const headers = new Headers();
  headers.set("Allow", "GET, HEAD");
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 405, headers });
}
