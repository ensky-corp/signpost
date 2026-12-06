/**
 * Analytics Engine data point layout. One data point per request that reaches a mount, written by the redirect path.
 *
 * Limits relied on (https://developers.cloudflare.com/analytics/analytics-engine/limits/): at most 20 blobs, 20 doubles
 * and one index per data point; an index is at most 96 bytes; all blobs of a data point together at most 16 KB; at most 250
 * data points per Worker invocation (we write one); data is kept for three months.
 *
 * Reading: the SQL API names the slots `index1`, `blob1`..`blob20`, `double1`..`double20`, `timestamp` and `_sample_interval`.
 * Analytics Engine may sample high-volume indexes, so counts must be `SUM(_sample_interval)`, never `COUNT()`.
 *
 * Layout version 1. Slots are append-only: a new field takes the next free slot and bumps `double3`; no slot changes meaning.
 *
 * | slot      | click                         | miss                                                              |
 * | --------- | ----------------------------- | ----------------------------------------------------------------- |
 * | index1    | link id as text               | host                                                              |
 * | blob1     | `click`                       | `miss`                                                            |
 * | blob2     | host                          | host                                                              |
 * | blob3     | empty                         | requested path after the prefix, cut to 200 characters            |
 * | blob4     | country (ISO code or `XX`)    | country                                                           |
 * | blob5     | referrer host or empty        | referrer host or empty                                            |
 * | blob6     | device                        | device                                                            |
 * | blob7     | browser                       | browser                                                           |
 * | blob8     | os                            | os                                                                |
 * | blob9     | empty                         | reason: `invalid_path`, `not_found`, `expired`, `disabled`        |
 * | double1   | link id                       | link id when the link exists (expired, disabled), else 0          |
 * | double2   | bot: 1 crawler/preview, else 0| same                                                              |
 * | double3   | layout version (1)            | same                                                              |
 *
 * Why index1: sampling is per index, so a link with heavy traffic cannot crowd out the samples of a quiet one.
 * Misses use the host because a flood of random paths must not create unbounded index values.
 * What is never stored: IP address, full user agent, query string, path of a click (it is the link's path).
 */

export const AE_LAYOUT_VERSION = 1;

export const CLICK_KIND = "click" as const;
export const MISS_KIND = "miss" as const;

export const DEVICES = ["mobile", "desktop", "tablet", "other"] as const;
export type Device = (typeof DEVICES)[number];

/** In-app browsers (instagram, threads, line, facebook, tiktok, x) are reported as the app, not the engine. */
export const BROWSERS = [
  "chrome",
  "safari",
  "firefox",
  "edge",
  "samsung",
  "opera",
  "instagram",
  "threads",
  "line",
  "facebook",
  "tiktok",
  "x",
  "other",
] as const;
export type Browser = (typeof BROWSERS)[number];

export const OSES = ["ios", "android", "macos", "windows", "linux", "chromeos", "other"] as const;
export type Os = (typeof OSES)[number];

export const MISS_REASONS = ["invalid_path", "not_found", "expired", "disabled"] as const;
export type MissReason = (typeof MISS_REASONS)[number];

/** What the redirect path knows about a visitor, already classified. Classification itself belongs to the redirect path. */
export interface VisitorInfo {
  /** ISO 3166-1 alpha-2 from `request.cf.country`; anything else is stored as `XX`. */
  country: string | null | undefined;
  /** Host of the `Referer` header, or null/empty for a direct visit. */
  referrer_host: string | null | undefined;
  device: Device;
  browser: Browser;
  os: Os;
  bot: boolean;
}

export interface ClickEvent extends VisitorInfo {
  kind: "click";
  link_id: number;
  host: string;
}

export interface MissEvent extends VisitorInfo {
  kind: "miss";
  host: string;
  /** The path after the prefix as requested (may be malformed). */
  path: string;
  reason: MissReason;
  /** Known for `expired` and `disabled`. */
  link_id?: number | undefined;
}

export type AnalyticsEvent = ClickEvent | MissEvent;

/** Shape accepted by `AnalyticsEngineDataset.writeDataPoint`. */
export interface DataPoint {
  indexes: [string];
  blobs: string[];
  doubles: number[];
}

/** Column names for SQL, so queries never spell them by hand. */
export const AE_COLUMNS = {
  index: "index1",
  kind: "blob1",
  host: "blob2",
  path: "blob3",
  country: "blob4",
  referrer: "blob5",
  device: "blob6",
  browser: "blob7",
  os: "blob8",
  reason: "blob9",
  link_id: "double1",
  bot: "double2",
  version: "double3",
} as const;

/** Breakdown dimension to SQL column. The only dynamic column names a query may use. */
export const AE_DIMENSION_COLUMN = {
  country: AE_COLUMNS.country,
  referrer: AE_COLUMNS.referrer,
  device: AE_COLUMNS.device,
  browser: AE_COLUMNS.browser,
  os: AE_COLUMNS.os,
  bot: AE_COLUMNS.bot,
} as const;

const MAX_INDEX_BYTES = 96;
const MAX_PATH_CHARS = 200;
const MAX_REFERRER_CHARS = 100;

function cut(value: string, max: number): string {
  return [...value].slice(0, max).join("");
}

function countryCode(value: string | null | undefined): string {
  const upper = (value ?? "").toUpperCase();
  return /^[A-Z]{2}$/.test(upper) ? upper : "XX";
}

/** Builds the data point for one event. Pure; the redirect path passes the result to `writeDataPoint`. */
export function buildDataPoint(event: AnalyticsEvent): DataPoint {
  const isClick = event.kind === "click";
  const linkId = isClick ? event.link_id : (event.link_id ?? 0);
  const index = isClick ? String(event.link_id) : event.host;
  return {
    indexes: [cut(index, MAX_INDEX_BYTES)],
    blobs: [
      event.kind,
      event.host,
      isClick ? "" : cut(event.path, MAX_PATH_CHARS),
      countryCode(event.country),
      cut((event.referrer_host ?? "").toLowerCase(), MAX_REFERRER_CHARS),
      event.device,
      event.browser,
      event.os,
      isClick ? "" : event.reason,
    ],
    doubles: [linkId, event.bot ? 1 : 0, AE_LAYOUT_VERSION],
  };
}

/** AE SQL cannot bind parameters, so every value interpolated into a query goes through one of these first. */
export function assertSqlIdentifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value)) throw new RangeError("Not a safe SQL identifier");
  return value;
}

export function assertSqlInteger(value: number): number {
  if (!Number.isSafeInteger(value)) throw new RangeError("Not a safe integer");
  return value;
}

/** For `YYYY-MM-DD HH:MM:SS` literals built from `Date`s. */
export function sqlTimestamp(date: Date): string {
  if (Number.isNaN(date.getTime())) throw new RangeError("Invalid date");
  return date.toISOString().slice(0, 19).replace("T", " ");
}
