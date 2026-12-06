import type { Env } from "../env";
import type { SettingsOverview } from "./admin";
import type { Identity, Page } from "./common";
import type {
  CreateLinkResult,
  Link,
  LinkDeleteOptions,
  LinkFacets,
  LinkInput,
  LinkListItem,
  LinkPatch,
  ListLinksQuery,
} from "./links";
import type { Mount } from "./mounts";
import type { UtmPreset, UtmPresetInput, UtmPresetPatch } from "./presets";
import type { Settings, SettingsPatch } from "./settings";
import type {
  AnalyticsStatus,
  Breakdown,
  BreakdownQuery,
  CampaignDetail,
  CampaignDetailQuery,
  CampaignQuery,
  CampaignReport,
  ClickCounts,
  ClickCountsInput,
  MountTraffic,
  Overview,
  RollupRun,
  Timeseries,
  TimeseriesQuery,
  Totals,
  TotalsQuery,
  UtmMovePreview,
  UtmMovePreviewInput,
} from "./stats";

/**
 * The service layer: the only code that touches D1 for admin traffic. REST, MCP, RPC and the admin UI call these
 * interfaces and nothing else.
 *
 * Rules every implementation follows
 * - **Validation lives here.** Every method re-validates its input with the zod schemas of this contract
 *   (`parseInput`) and the semantic checks (`validateTargetUrl`, `normalizeUtm`, ...), whatever the caller did before.
 *   Failures are `SignpostError("invalid_input")`.
 * - **Primary only.** All reads and writes use `env.DB` directly, never `withSession()`: every writer must see every
 *   other writer's latest change, and stateless MCP cannot carry a bookmark. (Only the redirect path reads replicas.)
 * - **Errors** are `SignpostError`s with the codes in `errors.ts`, nothing else escapes.
 * - **Time** comes from `ServiceDeps.now`, never `Date.now()` inside logic, so tests can fix it.
 * - **D1 limits**: at most 100 bound parameters per statement; ids in `IN` lists go through one JSON parameter
 *   (`WHERE id IN (SELECT value FROM json_each(?))`); batches of statements use `db.batch`.
 */

/** What every service factory receives. */
export interface ServiceDeps {
  env: Env;
  /** Validated mounts (`getMounts(env)`). */
  mounts: Mount[];
  /** Current time. Defaults to `() => new Date()`. */
  now: () => Date;
  /** Random bytes for path generation. Defaults to `crypto.getRandomValues`. */
  random?: (n: number) => Uint8Array;
  /** `fetch` for the Analytics Engine SQL API. Defaults to the global `fetch`; tests inject a fake. */
  fetch?: typeof fetch;
}

/**
 * Signature of every service factory. `services` returns the finished `Services` object lazily, because services call
 * each other (the stats service reads presets and settings; the settings overview reads stats and rollup state).
 * Call it inside methods, never while constructing.
 */
export type ServiceFactory<T> = (deps: ServiceDeps, services: () => Services) => T;

export interface LinkService {
  /**
   * Creates a link.
   *
   * Resolution order: settings, then host (`resolveCreateHost`), path, preset and UTM (`mergeUtm` with no current values,
   * then `normalizeUtm` with the settings' rules), target (`validateTargetUrl`), tags (`normalizeTags`).
   * Missing `status`, `redirect_code` and `expires_at` take the settings default, `active` and none.
   * `created_by` and `updated_by` are `identityToString(actor)`; `version` starts at 1; timestamps come from `now`.
   *
   * **Path.** Given: checked with `validateLinkPath`; a taken path is 409 `path_taken` (also when the holder is soft deleted:
   * deleted links keep their path reserved; `details.deleted` tells). Omitted: `generatePath(settings.defaults.path_length)`;
   * on a unique violation of `(host, path)` try again, up to `PATH_GENERATION_ATTEMPTS` times, then `internal`.
   *
   * **Idempotency with `external_ref`.** If a link with that reference exists (looked up before inserting):
   *  - not deleted and `isSameCreate` -> return it with `created: false`;
   *  - deleted -> 409 `link_deleted`;
   *  - different content -> 409 `external_ref_conflict`.
   * Concurrent creates: INSERT, and when it fails with a unique-constraint error (D1 message
   * `UNIQUE constraint failed: links.external_ref` or `... links.host, links.path`), re-read by `external_ref`
   * and apply the same three rules; if no link has that reference the conflict was the path -> `path_taken`.
   * The loser of a race gets the winner's link or a 409, never a 500.
   */
  create(input: LinkInput, actor: Identity): Promise<CreateLinkResult>;

  /** One link by id, deleted ones included (`deleted_at` is set). 404 `not_found` for an unknown id. */
  get(id: number): Promise<Link>;

  /**
   * Filtered, sorted, keyset-paginated list with per-link `stats` for the query's range (default last 7 days).
   * Sort ties break on `id`; `cursor` is opaque and only valid with the same filters and sort.
   * `q` is escaped (`LIKE ... ESCAPE`); `tag` matches with `EXISTS (SELECT 1 FROM json_each(links.tags) WHERE value = ?)`.
   */
  list(query: ListLinksQuery): Promise<Page<LinkListItem>>;

  /**
   * Updates a link with optimistic locking: ONE conditional statement,
   * `UPDATE links SET ..., version = version + 1, updated_by = ?, updated_at = ? WHERE id = ? AND version = ? AND deleted_at IS NULL`.
   * Zero changed rows: re-read; unknown id -> 404; deleted -> 409 `link_deleted`; otherwise 409 `version_conflict`
   * with `details.current_version`. Never read-then-write.
   * The new UTM values come from `mergeUtm(current, preset, explicit)` then `normalizeUtm`; omitted fields keep their value.
   * Returns the updated link. `host`, `path` and `external_ref` cannot change.
   */
  update(id: number, patch: LinkPatch, actor: Identity): Promise<Link>;

  /**
   * Soft delete: sets `deleted_at`, bumps `version`, records `updated_by`. The row, its path and its click history stay.
   * With `options.version` the delete is conditional like an update. Deleting an already deleted link returns it unchanged.
   */
  delete(id: number, actor: Identity, options?: LinkDeleteOptions): Promise<Link>;

  /** Distinct hosts, tags, campaigns, sources and mediums of links that are not deleted, for dropdowns and suggestions. */
  facets(): Promise<LinkFacets>;
}

export interface PresetService {
  list(): Promise<UtmPreset[]>;
  get(id: number): Promise<UtmPreset>;
  /** Values are normalised with `normalizeUtm(..., { partial: true })`. Duplicate name (ASCII case-insensitive) -> 409 `name_taken`. */
  create(input: UtmPresetInput, actor: Identity): Promise<UtmPreset>;
  update(id: number, patch: UtmPresetPatch, actor: Identity): Promise<UtmPreset>;
  /** Hard delete: links never reference presets (values are copied on apply). */
  delete(id: number): Promise<void>;
  /** By name, ASCII case-insensitive; null if none. Used to resolve `utm_preset`. */
  findByName(name: string): Promise<UtmPreset | null>;
}

export interface SettingsService {
  /** Settings with defaults for missing keys (`settingsFromRows`). */
  get(): Promise<Settings>;
  /** Upserts the keys present in the patch (`settingsPatchToRows`) and returns the new settings. Admin UI only; not exposed over REST or MCP. */
  update(patch: SettingsPatch, actor: Identity): Promise<Settings>;
  /** Everything the settings page shows. */
  overview(): Promise<SettingsOverview>;
}

export interface StatsService {
  /** Links page tiles and 30-day chart (D1). */
  overview(): Promise<Overview>;
  /** From D1 `link_daily`, sources summed. */
  totals(query: TotalsQuery): Promise<Totals>;
  /** Dense daily series from D1. */
  timeseries(query: TimeseriesQuery): Promise<Timeseries>;
  /** Batch counts from D1; the RPC and REST/MCP batch read. */
  clickCounts(input: ClickCountsInput): Promise<ClickCounts>;
  /** From Analytics Engine SQL. Every query input is validated first (`assertSql*`); 502 `analytics_unavailable` on failure. */
  breakdown(query: BreakdownQuery): Promise<Breakdown>;
  campaigns(query: CampaignQuery): Promise<CampaignReport>;
  campaignDetail(query: CampaignDetailQuery): Promise<CampaignDetail>;
  utmMovePreview(input: UtmMovePreviewInput): Promise<UtmMovePreview>;
  /** Requests per mount over the last 7 days (Analytics Engine). */
  mountTraffic(): Promise<MountTraffic[]>;
  /** Cheap probe of the Analytics Engine SQL API (`SELECT 1`-style query); never throws. */
  analyticsStatus(): Promise<AnalyticsStatus>;
  /** CSV text of the links list for the query (no pagination, all pages). Columns in `LINKS_CSV_COLUMNS`. */
  exportLinksCsv(query: ListLinksQuery): Promise<string>;
  /** CSV text of the campaign report. Columns in `CAMPAIGNS_CSV_COLUMNS`. */
  exportCampaignsCsv(query: CampaignQuery): Promise<string>;
}

export interface RollupService {
  /**
   * Recomputes the last `days` REPORT_TZ days (`rollupWindow`) from Analytics Engine into `link_daily` (source `ae`).
   *
   * - Records a `rollup_runs` row (`running`, then `ok` or `error`) and returns it. A failure is recorded, not thrown,
   *   except that `trigger: "manual"` callers get the error status in the returned run.
   * - **Idempotent**: rows for the window are upserted with the recomputed totals (`ON CONFLICT (link_id, day, source) DO UPDATE
   *   SET clicks = excluded.clicks, bot_clicks = excluded.bot_clicks`), never added to; a rerun gives the same table.
   *   Rows for days outside the window are never touched; `import` rows are never touched.
   * - **Batched**: `LINK_DAILY_ROWS_PER_STATEMENT` rows per statement, `LINK_DAILY_STATEMENTS_PER_BATCH` statements per `db.batch`.
   *   Events for unknown link ids are skipped (the foreign key would reject the whole batch).
   * - Concurrent runs are harmless: both write the same values.
   * - Deletes `rollup_runs` rows older than 90 days at the end of a run.
   */
  run(options: { days: number; trigger: "cron" | "manual" }, actor: Identity): Promise<RollupRun>;
  /** Most recent runs first. */
  recentRuns(limit?: number): Promise<RollupRun[]>;
}

export interface Services {
  links: LinkService;
  presets: PresetService;
  settings: SettingsService;
  stats: StatsService;
  rollup: RollupService;
}

/** Identity used by the cron trigger. */
export const CRON_IDENTITY: Identity = { kind: "service", id: "cron" };

// ----- D1 batching constants ---------------------------------------------------------------------------------------

/** Bound parameters per `link_daily` row: link_id, day, clicks, bot_clicks (`source` is the literal 'ae'). */
export const LINK_DAILY_PARAMS_PER_ROW = 4;
/** 20 rows x 4 parameters = 80, under D1's 100-parameter limit with room to spare. */
export const LINK_DAILY_ROWS_PER_STATEMENT = 20;
/** Statements per `db.batch` call: 50 x 20 = 1,000 rows per batch (one transaction). */
export const LINK_DAILY_STATEMENTS_PER_BATCH = 50;

// ----- CSV ---------------------------------------------------------------------------------------------------------

/**
 * CSV rules for both exports: header row first; comma separated; fields quoted with `"` (and `"` doubled) when they
 * contain a comma, quote or newline; and **formula-injection guard**: a text cell that starts with `=`, `+`, `-`, `@`,
 * tab or carriage return gets a leading `'`. Numbers are never guarded. Line ending `\r\n`.
 */
export const LINKS_CSV_COLUMNS = [
  "short_url",
  "target_url",
  "final_url",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "status",
  "expires_at",
  "redirect_code",
  "external_ref",
  "tags",
  "clicks",
  "bot_clicks",
  "created_by",
  "created_at",
] as const;

export const CAMPAIGNS_CSV_COLUMNS = [
  "key",
  "source_medium",
  "links",
  "clicks",
  "bot_clicks",
  "last_click_day",
] as const;
