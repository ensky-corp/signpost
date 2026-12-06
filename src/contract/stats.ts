import { z } from "@hono/zod-openapi";
import { DaySchema, LinkIdSchema, TimestampSchema } from "./common";
import { LinkStatusSchema } from "./links";
import { RangeQueryShape, ResolvedRangeSchema, rangeRefinement } from "./range";
import { UtmInputShape, UtmPresetRefSchema } from "./utm";

/** Analytics Engine keeps data for three months (https://developers.cloudflare.com/analytics/analytics-engine/limits/). */
export const AE_RETENTION_DAYS = 90;

const nonNegInt = z.number().int().min(0);

// ----- Counts ----------------------------------------------------------------------------------------------------

/** Clicks by people and hits by crawlers/previews, always reported separately. */
export const ClickPairSchema = z.object({ clicks: nonNegInt, bot_clicks: nonNegInt });
export type ClickPair = z.infer<typeof ClickPairSchema>;

export const DailyPointSchema = z
  .object({ day: DaySchema, clicks: nonNegInt, bot_clicks: nonNegInt })
  .openapi("DailyPoint");
export type DailyPoint = z.infer<typeof DailyPointSchema>;

/** Filter shared by totals and time series: one link, or all links. */
const scopeShape = { link_id: LinkIdSchema.optional(), ...RangeQueryShape };

export const TotalsQuerySchema = z.object(scopeShape).superRefine(rangeRefinement).openapi("TotalsQuery");
export type TotalsQuery = z.input<typeof TotalsQuerySchema>;

/** From D1 `link_daily`, all sources summed. Counts include rows from the last rollup only (up to about an hour behind). */
export const TotalsSchema = z
  .object({ range: ResolvedRangeSchema, link_id: LinkIdSchema.nullable(), clicks: nonNegInt, bot_clicks: nonNegInt })
  .openapi("Totals");
export type Totals = z.infer<typeof TotalsSchema>;

export const TimeseriesQuerySchema = TotalsQuerySchema;
export type TimeseriesQuery = TotalsQuery;

/** One point per day from `range.from` to `range.to`, zeros included. For `period=all`, `from` is the first day with data. */
export const TimeseriesSchema = z
  .object({ range: ResolvedRangeSchema, link_id: LinkIdSchema.nullable(), points: z.array(DailyPointSchema) })
  .openapi("Timeseries");
export type Timeseries = z.infer<typeof TimeseriesSchema>;

export const CLICK_COUNTS_MAX_IDS = 500;

/**
 * Batch counts for many links (RPC `getClickCounts`, REST and MCP). Without a range: all time.
 * Ids are passed to SQL as one JSON array through `json_each` (one bound parameter), so the batch size is not limited by D1's 100-parameter cap.
 */
export const ClickCountsInputSchema = z
  .object({
    ids: z.array(LinkIdSchema).min(1).max(CLICK_COUNTS_MAX_IDS),
    from: DaySchema.optional(),
    to: DaySchema.optional(),
  })
  .strict()
  .openapi("ClickCountsInput");
export type ClickCountsInput = z.input<typeof ClickCountsInputSchema>;

export const ClickCountsSchema = z
  .object({
    range: z
      .object({ from: DaySchema.nullable(), to: DaySchema.nullable() })
      .openapi({ description: "Null bounds mean open-ended." }),
    items: z.array(z.object({ id: LinkIdSchema, clicks: nonNegInt, bot_clicks: nonNegInt })).openapi({
      description: "One entry per existing link (deleted links included), in request order, duplicates removed.",
    }),
    missing: z.array(LinkIdSchema).openapi({ description: "Ids that match no link." }),
  })
  .openapi("ClickCounts");
export type ClickCounts = z.infer<typeof ClickCountsSchema>;

// ----- Overview (links page tiles and 30-day chart) --------------------------------------------------------------

export const OVERVIEW_CHART_DAYS = 30;

export const OverviewSchema = z
  .object({
    last_7d: z.object({ range: ResolvedRangeSchema, clicks: nonNegInt, bot_clicks: nonNegInt }),
    previous_7d: z.object({ range: ResolvedRangeSchema, clicks: nonNegInt, bot_clicks: nonNegInt }),
    link_counts: z.object({ active: nonNegInt, disabled: nonNegInt, deleted: nonNegInt }),
    mount_count: nonNegInt,
    daily: z
      .array(DailyPointSchema)
      .length(OVERVIEW_CHART_DAYS)
      .openapi({ description: "The last 30 days, oldest first, ending today." }),
  })
  .openapi("Overview");
export type Overview = z.infer<typeof OverviewSchema>;

// ----- Breakdown (Analytics Engine) ------------------------------------------------------------------------------

export const BREAKDOWN_DIMENSIONS = ["country", "referrer", "device", "browser", "os", "bot"] as const;
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

export const BOT_FILTERS = ["exclude", "include", "only"] as const;

export const BreakdownQuerySchema = z
  .object({
    dimension: z.enum(BREAKDOWN_DIMENSIONS),
    link_id: LinkIdSchema.optional(),
    bots: z.enum(BOT_FILTERS).optional().openapi({ description: "Default exclude. Ignored for dimension=bot." }),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .optional()
      .openapi({ description: "Top N values; the rest are summed into other. Default 10." }),
    ...RangeQueryShape,
  })
  .superRefine(rangeRefinement)
  .openapi("BreakdownQuery");
export type BreakdownQuery = z.input<typeof BreakdownQuerySchema>;

/**
 * Counts by one dimension, from Analytics Engine, so only the last 90 days exist. A range reaching further back
 * is cut to 90 days and `clamped` is true (the UI labels it "last 90 days"). Values: country is an ISO 3166-1
 * alpha-2 code or `XX`; referrer is a host or empty for direct visits; device, browser and os use the vocabularies in
 * `analytics.ts`; bot uses `human` and `bot`. Counts are estimates when Analytics Engine sampled the data.
 */
export const BreakdownSchema = z
  .object({
    range: ResolvedRangeSchema,
    clamped: z.boolean(),
    dimension: z.enum(BREAKDOWN_DIMENSIONS),
    link_id: LinkIdSchema.nullable(),
    total: nonNegInt,
    items: z.array(z.object({ key: z.string(), count: nonNegInt })),
    other: nonNegInt,
  })
  .openapi("Breakdown");
export type Breakdown = z.infer<typeof BreakdownSchema>;

// ----- Campaigns -------------------------------------------------------------------------------------------------

export const CAMPAIGN_GROUPS = ["campaign", "source", "medium"] as const;
export type CampaignGroup = (typeof CAMPAIGN_GROUPS)[number];

export const CampaignQuerySchema = z
  .object({
    group_by: z.enum(CAMPAIGN_GROUPS).optional().openapi({ description: "Default campaign." }),
    ...RangeQueryShape,
  })
  .superRefine(rangeRefinement)
  .openapi("CampaignQuery");
export type CampaignQuery = z.input<typeof CampaignQuerySchema>;

export const SourceMediumSchema = z.object({ source: z.string().nullable(), medium: z.string().nullable() });

/**
 * Clicks grouped by each link's *current* UTM values (history regroups when a link's UTM changes).
 * `link_count` counts links that are not deleted; clicks include every link, deleted ones too, so rows add up to the totals.
 * A link with some UTM set but none for the grouped field lands in the row with `key: null`.
 * Links with no UTM at all are not in any row; they are counted in `summary.links_without_utm`.
 */
export const CampaignRowSchema = z
  .object({
    key: z.string().nullable(),
    pairs: z
      .array(SourceMediumSchema)
      .openapi({ description: "Distinct source / medium pairs among the group's links." }),
    link_count: nonNegInt,
    clicks: nonNegInt,
    bot_clicks: nonNegInt,
    trend: z
      .array(nonNegInt)
      .length(14)
      .openapi({ description: "Clicks per day for the last 14 days of the range, oldest first." }),
    last_click_day: DaySchema.nullable(),
  })
  .openapi("CampaignRow");
export type CampaignRow = z.infer<typeof CampaignRowSchema>;

export const CampaignReportSchema = z
  .object({
    range: ResolvedRangeSchema,
    group_by: z.enum(CAMPAIGN_GROUPS),
    summary: z.object({
      groups_with_clicks: nonNegInt,
      grouped_clicks: nonNegInt.openapi({ description: "Clicks of links that have any UTM." }),
      total_clicks: nonNegInt.openapi({ description: "Clicks of all links in the range." }),
      links_without_utm: nonNegInt,
    }),
    rows: z.array(CampaignRowSchema).openapi({ description: "Sorted by clicks, descending." }),
  })
  .openapi("CampaignReport");
export type CampaignReport = z.infer<typeof CampaignReportSchema>;

/** One group in detail. `key` omitted selects the group with no value. */
export const CampaignDetailQuerySchema = z
  .object({ group_by: z.enum(CAMPAIGN_GROUPS).optional(), key: z.string().max(100).optional(), ...RangeQueryShape })
  .superRefine(rangeRefinement)
  .openapi("CampaignDetailQuery");
export type CampaignDetailQuery = z.input<typeof CampaignDetailQuerySchema>;

export const CampaignDetailSchema = z
  .object({
    range: ResolvedRangeSchema,
    group_by: z.enum(CAMPAIGN_GROUPS),
    key: z.string().nullable(),
    link_count: nonNegInt,
    first_created_at: TimestampSchema.nullable().openapi({
      description: "Creation time of the oldest link in the group.",
    }),
    by_source_medium: z.array(
      z.object({ source: z.string().nullable(), medium: z.string().nullable(), clicks: nonNegInt }),
    ),
    by_content: z
      .array(z.object({ content: z.string().nullable(), clicks: nonNegInt }))
      .openapi({ description: "All values, sorted by clicks; the UI folds the tail into 'other'." }),
    links: z.array(
      z.object({
        id: LinkIdSchema,
        short_url: z.string(),
        utm_content: z.string().nullable(),
        clicks: nonNegInt,
        status: LinkStatusSchema,
        deleted: z.boolean(),
      }),
    ),
  })
  .openapi("CampaignDetail");
export type CampaignDetail = z.infer<typeof CampaignDetailSchema>;

// ----- UTM edit preview ------------------------------------------------------------------------------------------

/**
 * "How many clicks would move": the UTM values a link would end up with after an update, same merge and
 * validation as `LinkService.update` (`utm_preset`, then explicit fields over the current values).
 */
export const UtmMovePreviewInputSchema = z
  .object({ link_id: LinkIdSchema, ...UtmInputShape, utm_preset: UtmPresetRefSchema })
  .strict()
  .openapi("UtmMovePreviewInput");
export type UtmMovePreviewInput = z.input<typeof UtmMovePreviewInputSchema>;

/**
 * Reports regroup history by current UTM, so all of the link's clicks move, not just future ones.
 * `moves` has one entry per dimension (campaign, source, medium) whose value changes; empty when nothing changes.
 */
export const UtmMovePreviewSchema = z
  .object({
    link_id: LinkIdSchema,
    clicks: nonNegInt.openapi({ description: "All-time clicks of the link." }),
    bot_clicks: nonNegInt,
    moves: z.array(
      z.object({ dimension: z.enum(CAMPAIGN_GROUPS), from: z.string().nullable(), to: z.string().nullable() }),
    ),
  })
  .openapi("UtmMovePreview");
export type UtmMovePreview = z.infer<typeof UtmMovePreviewSchema>;

// ----- Mounts, rollup and system status --------------------------------------------------------------------------

/** Requests per mount over the last 7 days from Analytics Engine: clicks (including bots) plus misses. */
export const MountTrafficSchema = z
  .object({ host: z.string(), clicks: nonNegInt, misses: nonNegInt })
  .openapi("MountTraffic");
export type MountTraffic = z.infer<typeof MountTrafficSchema>;

export const ROLLUP_TRIGGERS = ["cron", "manual"] as const;
export const RollupRunSchema = z
  .object({
    id: z.number().int().positive(),
    trigger: z.enum(ROLLUP_TRIGGERS),
    status: z.enum(["running", "ok", "error"]),
    first_day: DaySchema,
    last_day: DaySchema,
    days: z.number().int().min(1).max(90),
    rows_written: nonNegInt,
    error: z.string().nullable(),
    started_by: z.string(),
    started_at: TimestampSchema,
    finished_at: TimestampSchema.nullable(),
  })
  .openapi("RollupRun");
export type RollupRun = z.infer<typeof RollupRunSchema>;

export const ROLLUP_CRON_DAYS = 2;
export const RollupRequestSchema = z
  .object({
    days: z
      .number()
      .int()
      .min(1)
      .max(90)
      .optional()
      .openapi({ description: "Days back including today. Default 2 (what cron uses)." }),
  })
  .strict()
  .openapi("RollupRequest");
export type RollupRequest = z.input<typeof RollupRequestSchema>;

export const RollupRunsQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(100).optional() });
export type RollupRunsQuery = z.input<typeof RollupRunsQuerySchema>;

export const AnalyticsStatusSchema = z
  .object({ ok: z.boolean(), checked_at: TimestampSchema, error: z.string().nullable() })
  .openapi("AnalyticsStatus");
export type AnalyticsStatus = z.infer<typeof AnalyticsStatusSchema>;

export const IdentitySummarySchema = z
  .object({ identity: z.string(), links_created: nonNegInt, last_update_at: TimestampSchema.nullable() })
  .openapi("IdentitySummary");
export type IdentitySummary = z.infer<typeof IdentitySummarySchema>;
