import { z } from "@hono/zod-openapi";
import { RedirectCodeSchema } from "./settings";

/**
 * Cache API record for the redirect path. The cache holds the *lookup result*, never the 302 (which is `no-store`).
 *
 * Key: a synthetic URL, so it can never collide with real cached content of the zone:
 *   `https://cache.signpost.invalid/lookup/v1/<host>/<encodeURIComponent(path)>`
 * where `host` is the lower-case mount host and `path` is the validated path after the prefix.
 * Value: a `Response` with a JSON `LookupRecord` body, `Content-Type: application/json` and
 * `Cache-Control: public, max-age=<ttl>`. Put it with `ctx.waitUntil(cache.put(key, response))`.
 * Bump `v1` in the key to invalidate every record after a format change.
 *
 * A hit is used only after checking `expires_at` against the current time and `status`; the record may be up to 60 s old.
 */
export const LOOKUP_TTL_FOUND_SECONDS = 60;
export const LOOKUP_TTL_NOT_FOUND_SECONDS = 15;
export const LOOKUP_KEY_PREFIX = "https://cache.signpost.invalid/lookup/v1/";

export const LookupRecordSchema = z.discriminatedUnion("found", [
  z.object({
    v: z.literal(1),
    found: z.literal(true),
    link_id: z.number().int().positive(),
    /** Target plus UTM, already built with `buildFinalUrl`. */
    final_url: z.string(),
    redirect_code: RedirectCodeSchema,
    /** `disabled` links are cached too, so the miss can be recorded with reason `disabled`. */
    status: z.enum(["active", "disabled"]),
    /** ISO string in `toISOString()` form, or null. Compare with `new Date().toISOString()`. */
    expires_at: z.string().nullable(),
  }),
  z.object({ v: z.literal(1), found: z.literal(false) }),
]);
export type LookupRecord = z.infer<typeof LookupRecordSchema>;

export function lookupCacheKey(host: string, path: string): string {
  return `${LOOKUP_KEY_PREFIX}${host.toLowerCase()}/${encodeURIComponent(path)}`;
}

/** Parses a cached body; anything unexpected is a cache miss (null), never an error. */
export function parseLookupRecord(value: unknown): LookupRecord | null {
  const parsed = LookupRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
