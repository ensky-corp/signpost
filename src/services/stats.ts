import { campaignDetail, campaignReport, formatPairs } from "../analytics/campaigns";
import { type AnalyticsClient, createAnalyticsClient, toCount } from "../analytics/client";
import { toCsv } from "../analytics/csv";
import { breakdownItemsQuery, breakdownTotalQuery, mountTrafficQuery, probeQuery } from "../analytics/sql";
import {
  AE_RETENTION_DAYS,
  addDays,
  BreakdownQuerySchema,
  CAMPAIGNS_CSV_COLUMNS,
  CampaignDetailQuerySchema,
  CampaignQuerySchema,
  ClickCountsInputSchema,
  type DailyPoint,
  dayOf,
  daysBetween,
  diffDays,
  invalidInput,
  LINKS_CSV_COLUMNS,
  LIST_LINKS_MAX_LIMIT,
  ListLinksQuerySchema,
  linkState,
  mergeUtm,
  normalizeUtm,
  OVERVIEW_CHART_DAYS,
  type Period,
  parseInput,
  pickUtm,
  type ResolvedRange,
  resolveRange,
  type ServiceFactory,
  SignpostError,
  type StatsService,
  startOfDay,
  TimeseriesQuerySchema,
  TotalsQuerySchema,
  UTM_FIELDS,
  type UtmMovePreview,
  UtmMovePreviewInputSchema,
} from "../contract";

/**
 * StatsService (owner: U4). Totals, series, tiles, campaign reports and the move preview read D1 `link_daily`
 * (both sources summed); breakdowns, mount traffic and the status probe read Analytics Engine through the SQL API.
 */

/** A range can span at most this many days; guards dense series against absurd `from` values. */
export const MAX_RANGE_DAYS = 3660;
/** The CSV export reads the list in pages of 100; this caps one export (about 200 list calls). */
export const EXPORT_MAX_ROWS = 20_000;
const DEFAULT_BREAKDOWN_LIMIT = 10;
const MOUNT_TRAFFIC_DAYS = 7;

interface DailyRow {
  day: string;
  clicks: number;
  bot_clicks: number;
}

export const createStatsService: ServiceFactory<StatsService> = (deps, services) => {
  const { env, mounts } = deps;
  const db = env.DB;
  const tz = () => env.REPORT_TZ;

  let analytics: AnalyticsClient | undefined;
  const ae = (): AnalyticsClient => {
    analytics ??= createAnalyticsClient({ accountId: env.CF_ACCOUNT_ID, token: env.AE_SQL_TOKEN, fetch: deps.fetch });
    return analytics;
  };

  async function requireLink(id: number): Promise<{ id: number; deleted_at: string | null }> {
    const row = await db
      .prepare("SELECT id, deleted_at FROM links WHERE id = ?")
      .bind(id)
      .first<{ id: number; deleted_at: string | null }>();
    if (!row) throw new SignpostError("not_found", `No link with id ${id}`);
    return row;
  }

  async function earliestDay(linkId?: number): Promise<string | null> {
    const row =
      linkId === undefined
        ? await db.prepare("SELECT MIN(day) AS day FROM link_daily").first<{ day: string | null }>()
        : await db
            .prepare("SELECT MIN(day) AS day FROM link_daily WHERE link_id = ?")
            .bind(linkId)
            .first<{ day: string | null }>();
    return row?.day ?? null;
  }

  /** Resolves `period` / `from` / `to` in REPORT_TZ; reads the first day with data only when the range needs it. */
  async function range(
    input: { period?: Period | undefined; from?: string | undefined; to?: string | undefined },
    linkId?: number,
  ): Promise<ResolvedRange> {
    const openStart = input.period === undefined && input.to !== undefined && input.from === undefined;
    const earliest = input.period === "all" || openStart ? await earliestDay(linkId) : null;
    const resolved = resolveRange(input, deps.now(), tz(), { earliestDay: earliest });
    if (diffDays(resolved.from, resolved.to) >= MAX_RANGE_DAYS) {
      throw invalidInput("from", `The range must be at most ${MAX_RANGE_DAYS} days`);
    }
    return resolved;
  }

  async function dailyRows(r: ResolvedRange, linkId?: number): Promise<DailyRow[]> {
    const sql = `SELECT day, SUM(clicks) AS clicks, SUM(bot_clicks) AS bot_clicks FROM link_daily WHERE day >= ? AND day <= ?${linkId === undefined ? "" : " AND link_id = ?"} GROUP BY day ORDER BY day`;
    const stmt = db.prepare(sql);
    const result = await (linkId === undefined
      ? stmt.bind(r.from, r.to)
      : stmt.bind(r.from, r.to, linkId)
    ).all<DailyRow>();
    return result.results;
  }

  function dense(r: ResolvedRange, rows: readonly DailyRow[]): DailyPoint[] {
    const byDay = new Map(rows.map((row) => [row.day, row]));
    return daysBetween(r.from, r.to).map((day) => ({
      day,
      clicks: byDay.get(day)?.clicks ?? 0,
      bot_clicks: byDay.get(day)?.bot_clicks ?? 0,
    }));
  }

  const sum = (points: readonly { clicks: number; bot_clicks: number }[]) => ({
    clicks: points.reduce((n, p) => n + p.clicks, 0),
    bot_clicks: points.reduce((n, p) => n + p.bot_clicks, 0),
  });

  async function totals(rawQuery: unknown) {
    const query = parseInput(TotalsQuerySchema, rawQuery);
    if (query.link_id !== undefined) await requireLink(query.link_id);
    const r = await range(query, query.link_id);
    const stmt = db.prepare(
      `SELECT COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(bot_clicks), 0) AS bot_clicks FROM link_daily WHERE day >= ? AND day <= ?${query.link_id === undefined ? "" : " AND link_id = ?"}`,
    );
    const row = await (query.link_id === undefined
      ? stmt.bind(r.from, r.to)
      : stmt.bind(r.from, r.to, query.link_id)
    ).first<{
      clicks: number;
      bot_clicks: number;
    }>();
    return { range: r, link_id: query.link_id ?? null, clicks: row?.clicks ?? 0, bot_clicks: row?.bot_clicks ?? 0 };
  }

  /** UTC bounds of a range of REPORT_TZ days: local midnight of `from` up to local midnight after `to`. */
  const instants = (r: ResolvedRange) => ({ start: startOfDay(r.from, tz()), end: startOfDay(addDays(r.to, 1), tz()) });

  async function campaigns(rawQuery: unknown) {
    const query = parseInput(CampaignQuerySchema, rawQuery);
    return campaignReport(db, query.group_by ?? "campaign", await range(query));
  }

  return {
    async overview() {
      const today = dayOf(deps.now(), tz());
      const chart: ResolvedRange = { from: addDays(today, -(OVERVIEW_CHART_DAYS - 1)), to: today };
      const daily = dense(chart, await dailyRows(chart));
      const tail = (n: number, skip = 0) => daily.slice(daily.length - n - skip, daily.length - skip);
      const counts = await db
        .prepare(
          "SELECT COALESCE(SUM(deleted_at IS NULL AND status = 'active'), 0) AS active, COALESCE(SUM(deleted_at IS NULL AND status = 'disabled'), 0) AS disabled, COALESCE(SUM(deleted_at IS NOT NULL), 0) AS deleted FROM links",
        )
        .first<{ active: number; disabled: number; deleted: number }>();
      return {
        last_7d: { range: { from: addDays(today, -6), to: today }, ...sum(tail(7)) },
        previous_7d: { range: { from: addDays(today, -13), to: addDays(today, -7) }, ...sum(tail(7, 7)) },
        link_counts: { active: counts?.active ?? 0, disabled: counts?.disabled ?? 0, deleted: counts?.deleted ?? 0 },
        mount_count: mounts.length,
        daily,
      };
    },

    totals,

    async timeseries(rawQuery) {
      const query = parseInput(TimeseriesQuerySchema, rawQuery);
      if (query.link_id !== undefined) await requireLink(query.link_id);
      const r = await range(query, query.link_id);
      return { range: r, link_id: query.link_id ?? null, points: dense(r, await dailyRows(r, query.link_id)) };
    },

    async clickCounts(rawInput) {
      const input = parseInput(ClickCountsInputSchema, rawInput);
      if (input.from !== undefined && input.to !== undefined && input.from > input.to) {
        throw invalidInput("from", "from must not be after to");
      }
      const ids = [...new Set(input.ids)];
      const conditions = [];
      const binds: (string | number)[] = [];
      if (input.from !== undefined) {
        conditions.push("d.day >= ?");
        binds.push(input.from);
      }
      if (input.to !== undefined) {
        conditions.push("d.day <= ?");
        binds.push(input.to);
      }
      const on = conditions.length > 0 ? ` AND ${conditions.join(" AND ")}` : "";
      const result = await db
        .prepare(
          `SELECT l.id AS id, COALESCE(SUM(d.clicks), 0) AS clicks, COALESCE(SUM(d.bot_clicks), 0) AS bot_clicks FROM links l LEFT JOIN link_daily d ON d.link_id = l.id${on} WHERE l.id IN (SELECT value FROM json_each(?)) GROUP BY l.id`,
        )
        .bind(...binds, JSON.stringify(ids))
        .all<{ id: number; clicks: number; bot_clicks: number }>();
      const found = new Map(result.results.map((row) => [row.id, row]));
      return {
        range: { from: input.from ?? null, to: input.to ?? null },
        items: ids.flatMap((id) => {
          const row = found.get(id);
          return row ? [{ id, clicks: row.clicks, bot_clicks: row.bot_clicks }] : [];
        }),
        missing: ids.filter((id) => !found.has(id)),
      };
    },

    async breakdown(rawQuery) {
      const query = parseInput(BreakdownQuerySchema, rawQuery);
      const requested = await range(query, query.link_id);
      // Analytics Engine keeps three months: cut the range to the last AE_RETENTION_DAYS days and say so.
      const oldest = addDays(dayOf(deps.now(), tz()), -(AE_RETENTION_DAYS - 1));
      const clamped = requested.from < oldest;
      const base = {
        range: requested,
        clamped,
        dimension: query.dimension,
        link_id: query.link_id ?? null,
      };
      if (requested.to < oldest) return { ...base, total: 0, items: [], other: 0 };
      const effective: ResolvedRange = { from: clamped ? oldest : requested.from, to: requested.to };
      const { start, end } = instants(effective);
      const common = {
        dataset: env.AE_DATASET,
        dimension: query.dimension,
        linkId: query.link_id,
        bots: query.bots ?? "exclude",
        start,
        end,
      };
      const limit = query.limit ?? DEFAULT_BREAKDOWN_LIMIT;
      const [itemRows, totalRows] = await Promise.all([
        ae().query(breakdownItemsQuery({ ...common, limit })),
        ae().query(breakdownTotalQuery(common)),
      ]);
      const items = itemRows.map((row) => ({ key: String(row.dim ?? ""), count: toCount(row.n) }));
      const shown = items.reduce((n, item) => n + item.count, 0);
      const total = Math.max(toCount(totalRows[0]?.n), shown);
      return { ...base, range: effective, total, items, other: total - shown };
    },

    campaigns,

    async campaignDetail(rawQuery) {
      const query = parseInput(CampaignDetailQuerySchema, rawQuery);
      return campaignDetail(db, mounts, query.group_by ?? "campaign", query.key ?? null, await range(query));
    },

    async utmMovePreview(rawInput): Promise<UtmMovePreview> {
      const input = parseInput(UtmMovePreviewInputSchema, rawInput);
      const link = await db
        .prepare(
          "SELECT id, deleted_at, utm_source, utm_medium, utm_campaign, utm_term, utm_content FROM links WHERE id = ?",
        )
        .bind(input.link_id)
        .first<Record<string, string | number | null>>();
      if (!link) throw new SignpostError("not_found", `No link with id ${input.link_id}`);
      if (link.deleted_at) throw new SignpostError("link_deleted", "The link is deleted, so its UTM cannot change");

      const settings = await services().settings.get();
      let preset = null;
      if (input.utm_preset !== undefined) {
        const found = await services().presets.findByName(input.utm_preset);
        if (!found) throw invalidInput("utm_preset", `No UTM preset named ${input.utm_preset}`);
        preset = pickUtm(found);
      }
      const current = pickUtm(link as Record<string, string | null>);
      const explicit = Object.fromEntries(UTM_FIELDS.filter((f) => input[f] !== undefined).map((f) => [f, input[f]]));
      const next = normalizeUtm(mergeUtm(current, preset, explicit), settings.utm);

      const moves = (["campaign", "source", "medium"] as const).flatMap((dimension) => {
        const field = `utm_${dimension}` as const;
        return current[field] === next[field] ? [] : [{ dimension, from: current[field], to: next[field] }];
      });
      const clicks = await db
        .prepare(
          "SELECT COALESCE(SUM(clicks), 0) AS clicks, COALESCE(SUM(bot_clicks), 0) AS bot_clicks FROM link_daily WHERE link_id = ?",
        )
        .bind(input.link_id)
        .first<{ clicks: number; bot_clicks: number }>();
      return { link_id: input.link_id, clicks: clicks?.clicks ?? 0, bot_clicks: clicks?.bot_clicks ?? 0, moves };
    },

    async mountTraffic() {
      const start = new Date(deps.now().getTime() - MOUNT_TRAFFIC_DAYS * 86_400_000);
      const rows = await ae().query(mountTrafficQuery({ dataset: env.AE_DATASET, start }));
      const byHost = new Map<string, { clicks: number; misses: number }>();
      for (const row of rows) {
        const host = String(row.host ?? "");
        const entry = byHost.get(host) ?? { clicks: 0, misses: 0 };
        if (row.kind === "click") entry.clicks += toCount(row.n);
        else if (row.kind === "miss") entry.misses += toCount(row.n);
        byHost.set(host, entry);
      }
      return mounts.map((m) => ({
        host: m.host,
        clicks: byHost.get(m.host)?.clicks ?? 0,
        misses: byHost.get(m.host)?.misses ?? 0,
      }));
    },

    async analyticsStatus() {
      const checked_at = deps.now().toISOString();
      try {
        await ae().query(probeQuery());
        return { ok: true, checked_at, error: null };
      } catch (e) {
        return {
          ok: false,
          checked_at,
          error: e instanceof SignpostError ? e.message : "Analytics Engine could not be read",
        };
      }
    },

    async exportLinksCsv(rawQuery) {
      const query = parseInput(ListLinksQuerySchema, rawQuery);
      const rows: (string | number | null)[][] = [];
      let cursor: string | undefined;
      do {
        const { cursor: _ignored, ...rest } = query;
        const page = await services().links.list({
          ...rest,
          limit: LIST_LINKS_MAX_LIMIT,
          ...(cursor ? { cursor } : {}),
        });
        for (const link of page.items) {
          rows.push([
            link.short_url,
            link.target_url,
            link.final_url,
            link.utm_source,
            link.utm_medium,
            link.utm_campaign,
            link.utm_term,
            link.utm_content,
            linkState(link),
            link.expires_at,
            link.redirect_code,
            link.external_ref,
            link.tags.join(";"),
            link.stats.clicks,
            link.stats.bot_clicks,
            link.created_by,
            link.created_at,
          ]);
        }
        if (rows.length > EXPORT_MAX_ROWS) {
          throw invalidInput("limit", `The export is limited to ${EXPORT_MAX_ROWS} links; narrow the filters`);
        }
        cursor = page.next_cursor ?? undefined;
      } while (cursor);
      return toCsv(LINKS_CSV_COLUMNS, rows);
    },

    async exportCampaignsCsv(rawQuery) {
      const report = await campaigns(rawQuery);
      return toCsv(
        CAMPAIGNS_CSV_COLUMNS,
        report.rows.map((row) => [
          row.key,
          formatPairs(row.pairs),
          row.link_count,
          row.clicks,
          row.bot_clicks,
          row.last_click_day,
        ]),
      );
    },
  };
};
