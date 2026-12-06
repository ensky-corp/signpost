import { z } from "@hono/zod-openapi";
import { LinkIdSchema, TimestampInputSchema, TimestampSchema } from "./common";
import { type Issue, invalidInput, invalidInputIssues } from "./errors";
import { type Mount, pathProblem, pointsAtMount, requireMount, shortUrl } from "./mounts";
import { RangeQueryShape, rangeRefinement } from "./range";
import { RedirectCodeSchema } from "./settings";
import { buildFinalUrl, pickUtm, UtmInputShape, UtmPresetRefSchema } from "./utm";

// ----- Field schemas ---------------------------------------------------------------------------------------------

export const LINK_STATUSES = ["active", "disabled"] as const;
export const LinkStatusSchema = z.enum(LINK_STATUSES);

export const TARGET_URL_MAX_LENGTH = 2048;
export const TAG_MAX_LENGTH = 40;
export const TAGS_MAX = 20;
export const EXTERNAL_REF_MAX_LENGTH = 200;

export const TargetUrlSchema = z.string().min(1).max(TARGET_URL_MAX_LENGTH).openapi({
  example: "https://example.com/blog/hello",
  description: "http(s) URL without UTM parameters. Must not point at a mount.",
});

export const TagsSchema = z
  .array(z.string().min(1).max(TAG_MAX_LENGTH))
  .max(TAGS_MAX)
  .openapi({ example: ["blog", "threads"], description: "Trimmed and lower-cased; duplicates removed." });

export const ExternalRefSchema = z
  .string()
  .min(1)
  .max(EXTERNAL_REF_MAX_LENGTH)
  .regex(/^[A-Za-z0-9._~:@/+-]+$/, "Only A-Z a-z 0-9 . _ ~ : @ / + -")
  .openapi({
    example: "blog:hello-world:threads",
    description: "Caller's own unique key. Repeating a create with the same reference is idempotent.",
  });

// ----- Link ------------------------------------------------------------------------------------------------------

/** A link as every entry point returns it. Includes two derived fields, `short_url` and `final_url`. */
export const LinkSchema = z
  .object({
    id: LinkIdSchema,
    host: z.string(),
    path: z.string(),
    short_url: z
      .string()
      .openapi({ example: "https://example.com/go/x7Kp2Qa", description: "Derived: https://host + prefix + path." }),
    target_url: z.string(),
    final_url: z.string().openapi({ description: "Derived: where a visitor lands (target plus UTM)." }),
    utm_source: z.string().nullable(),
    utm_medium: z.string().nullable(),
    utm_campaign: z.string().nullable(),
    utm_term: z.string().nullable(),
    utm_content: z.string().nullable(),
    status: LinkStatusSchema,
    expires_at: TimestampSchema.nullable(),
    redirect_code: RedirectCodeSchema,
    external_ref: z.string().nullable(),
    tags: z.array(z.string()),
    version: z.number().int().min(1),
    created_by: z.string().openapi({ example: "user:alice@example.com" }),
    updated_by: z.string(),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
    deleted_at: TimestampSchema.nullable().openapi({ description: "Set when soft deleted. The path stays reserved." }),
  })
  .openapi("Link");
export type Link = z.infer<typeof LinkSchema>;

/** Per-link numbers shown in lists. */
export const LinkListStatsSchema = z
  .object({
    clicks: z.number().int().min(0).openapi({ description: "Clicks by people in the query's range." }),
    bot_clicks: z.number().int().min(0).openapi({ description: "Crawler and preview hits in the same range." }),
    trend: z
      .array(z.number().int().min(0))
      .length(14)
      .openapi({ description: "Clicks per day for the last 14 days, oldest first, ending today." }),
  })
  .openapi("LinkListStats");
export type LinkListStats = z.infer<typeof LinkListStatsSchema>;

export const LinkListItemSchema = LinkSchema.extend({ stats: LinkListStatsSchema }).openapi("LinkListItem");
export type LinkListItem = z.infer<typeof LinkListItemSchema>;

/** Result of create. `created: false` means an `external_ref` replay returned the existing link. */
export const CreateLinkResultSchema = z.object({ link: LinkSchema, created: z.boolean() }).openapi("CreateLinkResult");
export type CreateLinkResult = z.infer<typeof CreateLinkResultSchema>;

// ----- Create and update inputs ----------------------------------------------------------------------------------

/**
 * Create. Everything but `target_url` is optional.
 * - `host`: a mount host; defaults to `settings.defaults.host`, else the only mount, else 400.
 * - `path`: omitted means a generated path (length from settings, see `generatePath`).
 * - `utm_preset` and the `utm_*` fields: see `mergeUtm`; validated with the settings' UTM rules.
 * - `status` defaults to active, `redirect_code` to the settings default, `expires_at` to none, `tags` to [].
 * - `external_ref`: makes the create idempotent (see `LinkService.create`).
 * `host` and `path` cannot be changed later.
 */
export const LinkInputSchema = z
  .object({
    host: z.string().max(253).optional().openapi({ example: "example.com" }),
    path: z.string().max(200).optional().openapi({ example: "hello-world" }),
    target_url: TargetUrlSchema,
    ...UtmInputShape,
    utm_preset: UtmPresetRefSchema,
    status: LinkStatusSchema.optional(),
    expires_at: TimestampInputSchema.nullable().optional(),
    redirect_code: RedirectCodeSchema.optional(),
    external_ref: ExternalRefSchema.optional(),
    tags: TagsSchema.optional(),
  })
  .strict()
  .openapi("LinkInput");
export type LinkInput = z.input<typeof LinkInputSchema>;

/**
 * Update. `version` is the version the caller last saw (required). Omitted fields keep their value; for the
 * nullable ones `null` clears. `utm_preset` copies the preset's non-empty values over the current ones,
 * then explicit `utm_*` fields override. `host`, `path` and `external_ref` cannot be changed.
 */
export const LinkPatchSchema = z
  .object({
    version: z.number().int().min(1).openapi({ example: 3 }),
    target_url: TargetUrlSchema.optional(),
    ...UtmInputShape,
    utm_preset: UtmPresetRefSchema,
    status: LinkStatusSchema.optional(),
    expires_at: TimestampInputSchema.nullable().optional(),
    redirect_code: RedirectCodeSchema.optional(),
    tags: TagsSchema.optional(),
  })
  .strict()
  .openapi("LinkPatch");
export type LinkPatch = z.input<typeof LinkPatchSchema>;

/** Soft delete. `version` is optional: when given, the delete is conditional like an update. */
export const LinkDeleteOptionsSchema = z.object({ version: z.coerce.number().int().min(1).optional() });
export type LinkDeleteOptions = z.input<typeof LinkDeleteOptionsSchema>;

// ----- List ------------------------------------------------------------------------------------------------------

export const LIST_LINKS_MAX_LIMIT = 100;
export const LIST_STATUS_FILTERS = ["active", "disabled", "deleted", "all"] as const;
export const LIST_SORTS = ["created_at", "updated_at", "path", "clicks"] as const;

/**
 * Filters of the links list. All optional; filters combine with AND.
 * - `status`: `active` = status active and not deleted; `disabled` = status disabled and not deleted;
 *   `deleted`; `all` (default) = everything including deleted.
 * - `utm=none`: links with no UTM field set; `utm=any`: at least one set.
 * - `external_ref`: exact match (at most one result).
 * - `q`: case-insensitive substring of path, target_url, external_ref or a tag (LIKE with escaping).
 * - `period` / `from` / `to`: the range for the per-link `stats` (default last 7 days).
 * - `sort`: default `created_at` descending. `limit` 1-100, default 50.
 */
export const ListLinksQuerySchema = z
  .object({
    q: z.string().max(100).optional(),
    host: z.string().max(253).optional(),
    status: z.enum(LIST_STATUS_FILTERS).optional(),
    tag: z.string().max(TAG_MAX_LENGTH).optional(),
    utm: z.enum(["none", "any"]).optional(),
    utm_source: z.string().max(100).optional(),
    utm_medium: z.string().max(100).optional(),
    utm_campaign: z.string().max(100).optional(),
    external_ref: z.string().max(EXTERNAL_REF_MAX_LENGTH).optional(),
    created_by: z.string().max(210).optional(),
    ...RangeQueryShape,
    sort: z.enum(LIST_SORTS).optional(),
    order: z.enum(["asc", "desc"]).optional(),
    limit: z.coerce.number().int().min(1).max(LIST_LINKS_MAX_LIMIT).optional(),
    cursor: z.string().max(512).optional(),
  })
  .superRefine(rangeRefinement)
  .openapi("ListLinksQuery");
export type ListLinksQuery = z.input<typeof ListLinksQuerySchema>;

/** Values for filter dropdowns and form suggestions. */
export const LinkFacetsSchema = z
  .object({
    hosts: z.array(z.string()),
    tags: z.array(z.string()),
    campaigns: z.array(z.string()),
    sources: z.array(z.string()),
    mediums: z.array(z.string()),
  })
  .openapi("LinkFacets");
export type LinkFacets = z.infer<typeof LinkFacetsSchema>;

// ----- Pure helpers ----------------------------------------------------------------------------------------------

/** A `links` row as D1 returns it. */
export interface LinkRow {
  id: number;
  host: string;
  path: string;
  target_url: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  status: "active" | "disabled";
  expires_at: string | null;
  redirect_code: 301 | 302 | 307 | 308;
  external_ref: string | null;
  /** JSON array text. */
  tags: string;
  version: number;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

/** Row to API shape: parses tags and adds `short_url` and `final_url`. A row whose host has no mount gets the host with prefix "/". */
export function rowToLink(row: LinkRow, mounts: readonly Mount[]): Link {
  const mount = mounts.find((m) => m.host === row.host) ?? { host: row.host, prefix: "/", fallback: "" };
  let tags: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.tags);
    if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === "string");
  } catch {
    // The CHECK constraint keeps tags valid JSON; an empty list is the safe fallback.
  }
  return {
    id: row.id,
    host: row.host,
    path: row.path,
    short_url: shortUrl(mount, row.path),
    target_url: row.target_url,
    final_url: buildFinalUrl(row.target_url, pickUtm(row)),
    utm_source: row.utm_source,
    utm_medium: row.utm_medium,
    utm_campaign: row.utm_campaign,
    utm_term: row.utm_term,
    utm_content: row.utm_content,
    status: row.status,
    expires_at: row.expires_at,
    redirect_code: row.redirect_code,
    external_ref: row.external_ref,
    tags,
    version: row.version,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  };
}

export type LinkState = "active" | "disabled" | "deleted";

export function linkState(link: Pick<Link, "status" | "deleted_at">): LinkState {
  return link.deleted_at ? "deleted" : link.status;
}

/** True when `expires_at` is set and not after `now` (both ISO strings in `toISOString()` form). */
export function isExpired(link: Pick<Link, "expires_at">, now: string): boolean {
  return link.expires_at !== null && link.expires_at <= now;
}

/**
 * Validates a target and returns it in canonical form (`URL.href`). Rules: http or https, no credentials,
 * at most 2048 characters, and not inside any mount (redirect loop). Throws `invalid_input` on field `target_url`.
 */
export function validateTargetUrl(raw: string, mounts: readonly Mount[]): string {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidInput("target_url", "Not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw invalidInput("target_url", "Must be an http or https URL");
  if (url.username || url.password) throw invalidInput("target_url", "Must not contain credentials");
  if (url.href.length > TARGET_URL_MAX_LENGTH)
    throw invalidInput("target_url", `Must be at most ${TARGET_URL_MAX_LENGTH} characters`);
  const mount = pointsAtMount(url, mounts);
  if (mount) throw invalidInput("target_url", `Must not point at a short-link mount (${mount.host}${mount.prefix})`);
  return url.href;
}

/** Validates a caller-supplied path against its mount (rules in `pathProblem`). */
export function validateLinkPath(path: string): string {
  const problem = pathProblem(path);
  if (problem) throw invalidInput("path", problem);
  return path;
}

/** Trims, lower-cases, removes duplicates (first wins). Rejects commas and control characters. */
export function normalizeTags(tags: readonly string[]): string[] {
  const issues: Issue[] = [];
  const out: string[] = [];
  tags.forEach((raw, i) => {
    const tag = raw.trim().toLowerCase();
    if (tag === "") issues.push({ path: `tags.${i}`, message: "Tag must not be empty" });
    else if (tag.length > TAG_MAX_LENGTH)
      issues.push({ path: `tags.${i}`, message: `Tag must be at most ${TAG_MAX_LENGTH} characters` });
    else if ([...tag].some((c) => c === "," || c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) {
      issues.push({ path: `tags.${i}`, message: "Tag must not contain commas or control characters" });
    } else if (!out.includes(tag)) out.push(tag);
  });
  if (issues.length > 0) throw invalidInputIssues(issues);
  return out;
}

/** Resolves and checks the mount for a create: explicit host, else settings default, else the only mount. */
export function resolveCreateHost(
  host: string | undefined,
  defaultHost: string | null,
  mounts: readonly Mount[],
): Mount {
  const wanted = host ?? defaultHost ?? (mounts.length === 1 ? mounts[0]?.host : undefined);
  if (!wanted)
    throw invalidInput("host", `Required: more than one mount exists (${mounts.map((m) => m.host).join(", ")})`);
  return requireMount(wanted, mounts);
}

// ----- Generated paths -------------------------------------------------------------------------------------------

/** Generated paths use this alphabet: letters and digits without the look-alikes I O l 0 1 (57 characters). */
export const PATH_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
/** Attempts before giving up on a generated path that keeps colliding (then `internal`). */
export const PATH_GENERATION_ATTEMPTS = 5;

/** `length` random characters from `PATH_ALPHABET`, uniform (rejection sampling). `random` is injectable for tests. */
export function generatePath(
  length: number,
  random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n)),
): string {
  const limit = 256 - (256 % PATH_ALPHABET.length);
  let out = "";
  while (out.length < length) {
    for (const byte of random((length - out.length) * 2)) {
      if (byte < limit && out.length < length) out += PATH_ALPHABET[byte % PATH_ALPHABET.length];
    }
  }
  return out;
}

// ----- Idempotency -----------------------------------------------------------------------------------------------

/**
 * Whether an existing link is the same request as a create with the same `external_ref`.
 * Compares host, target_url (canonical) and the five resolved UTM values; compares `path` only when the caller
 * gave one (a generated path differs on every attempt). Everything else (tags, status, expiry, code) is ignored.
 */
export function isSameCreate(
  existing: Pick<
    Link,
    "host" | "path" | "target_url" | "utm_source" | "utm_medium" | "utm_campaign" | "utm_term" | "utm_content"
  >,
  wanted: { host: string; path: string | undefined; target_url: string } & ReturnType<typeof pickUtm>,
): boolean {
  return (
    existing.host === wanted.host &&
    (wanted.path === undefined || existing.path === wanted.path) &&
    existing.target_url === wanted.target_url &&
    existing.utm_source === wanted.utm_source &&
    existing.utm_medium === wanted.utm_medium &&
    existing.utm_campaign === wanted.utm_campaign &&
    existing.utm_term === wanted.utm_term &&
    existing.utm_content === wanted.utm_content
  );
}
