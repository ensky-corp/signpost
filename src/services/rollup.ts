import { bucketMinutesFor, createDayMapper, sliceWindow } from "../analytics/buckets";
import { createAnalyticsClient, toCount } from "../analytics/client";
import { rollupQuery } from "../analytics/sql";
import {
  addDays,
  type Day,
  identityToString,
  invalidInput,
  LINK_DAILY_ROWS_PER_STATEMENT,
  LINK_DAILY_STATEMENTS_PER_BATCH,
  parseInput,
  type RollupRun,
  RollupRunsQuerySchema,
  type RollupService,
  rollupWindow,
  type ServiceFactory,
  SignpostError,
  startOfDay,
} from "../contract";

/**
 * Rollup of Analytics Engine into D1 `link_daily` (source `ae`). Owner: U4. Behaviour: docs/api.md "Rollup".
 *
 * What bounds the work (a manual 90-day run included):
 * - Analytics Engine: one query per `ROLLUP_SLICE_DAYS` (7) days, so at most 13 queries for 90 days. Each query returns
 *   one row per (bucket, link, bot flag) that had clicks; a slice with more than `AE_PAGE_ROWS` rows is read in pages
 *   (`LIMIT`/`OFFSET` over a total order), at most `AE_MAX_PAGES` pages per slice.
 *   No documented row limit for the Analytics Engine SQL API was found
 *   (https://developers.cloudflare.com/analytics/analytics-engine/sql-api/ and .../sql-reference/statements/ only
 *   document `LIMIT`/`OFFSET`), so the page size is our own bound on response size.
 * - Memory: results are folded into one entry per (link, day), at most active links x 90.
 * - D1: 20 rows per statement, 50 statements per `db.batch`, so 1,000 rows per transaction; 9,000 rows (100 active links
 *   x 90 days) is 450 statements in 9 batches. Link ids are checked with one query per 2,000 ids.
 * - Subrequests (fetch + D1 calls) therefore stay in the tens for realistic data, under the 50 of the Free plan only
 *   for small deployments and far under the 1,000 of the Paid plan.
 */

/** A `running` row older than this is treated as abandoned (the Worker died before recording the result). */
export const ROLLUP_ABANDONED_AFTER_MS = 15 * 60 * 1000;
export const AE_PAGE_ROWS = 10_000;
export const AE_MAX_PAGES = 100;
/**
 * Analytics Engine keeps "three months" (https://developers.cloudflare.com/analytics/analytics-engine/limits/), which can
 * be as short as 89 days. A recompute of a day whose events are partly expired would lower the stored numbers (or zero
 * them), so the oldest days of a 90-day window are not recomputed: rows older than this many days before the last day are
 * left as an earlier run wrote them.
 */
export const ROLLUP_SAFE_DAYS_BACK = 87;
const LINK_ID_CHUNK = 2000;
const RUN_RETENTION_DAYS = 90;
const ABANDONED_MESSAGE = "Abandoned: the run never recorded a result";

interface RunRow {
  id: number;
  trigger: "cron" | "manual";
  status: "running" | "ok" | "error";
  first_day: string;
  last_day: string;
  days: number;
  rows_written: number;
  error: string | null;
  started_by: string;
  started_at: string;
  finished_at: string | null;
}

/** A `running` row past the cutoff is reported as an error, whether or not a later run has persisted that. */
export function rowToRun(row: RunRow, now: Date): RollupRun {
  const abandoned = row.status === "running" && Date.parse(row.started_at) < now.getTime() - ROLLUP_ABANDONED_AFTER_MS;
  return {
    id: row.id,
    trigger: row.trigger,
    status: abandoned ? "error" : row.status,
    first_day: row.first_day,
    last_day: row.last_day,
    days: row.days,
    rows_written: row.rows_written,
    error: abandoned ? ABANDONED_MESSAGE : row.error,
    started_by: row.started_by,
    started_at: row.started_at,
    finished_at: row.finished_at,
  };
}

interface DayCount {
  link: number;
  day: Day;
  clicks: number;
  bot_clicks: number;
}

export const createRollupService: ServiceFactory<RollupService> = (deps) => {
  const { env } = deps;
  const db = env.DB;

  /** Reads every click count of the window from Analytics Engine, folded into one entry per (link, day). */
  async function collect(window: ReturnType<typeof rollupWindow>): Promise<Map<string, DayCount>> {
    const tz = env.REPORT_TZ;
    const client = createAnalyticsClient({ accountId: env.CF_ACCOUNT_ID, token: env.AE_SQL_TOKEN, fetch: deps.fetch });
    const bucketMinutes = bucketMinutesFor(window, tz);
    const dayOfBucket = createDayMapper(tz);
    const counts = new Map<string, DayCount>();
    for (const slice of sliceWindow(window, tz)) {
      for (let page = 0; ; page++) {
        if (page >= AE_MAX_PAGES) {
          throw new SignpostError("analytics_unavailable", "Analytics Engine returned too many rows for one slice");
        }
        const rows = await client.query(
          rollupQuery({
            dataset: env.AE_DATASET,
            start: slice.start,
            end: slice.end,
            bucketMinutes,
            limit: AE_PAGE_ROWS,
            offset: page * AE_PAGE_ROWS,
          }),
        );
        for (const row of rows) {
          const link = Number(row.link);
          const bucket = Number(row.bucket);
          if (!/^[1-9]\d{0,15}$/.test(String(row.link)) || !Number.isSafeInteger(link) || !Number.isFinite(bucket))
            continue;
          const day = dayOfBucket(bucket);
          const key = `${link}|${day}`;
          const entry = counts.get(key) ?? { link, day, clicks: 0, bot_clicks: 0 };
          if (Number(row.bot) === 1) entry.bot_clicks += toCount(row.n);
          else entry.clicks += toCount(row.n);
          counts.set(key, entry);
        }
        if (rows.length < AE_PAGE_ROWS) break;
      }
    }
    return counts;
  }

  /** The ids among `ids` that exist. Events for unknown ids are dropped, because one foreign key failure aborts a batch. */
  async function existingLinkIds(ids: number[]): Promise<Set<number>> {
    const known = new Set<number>();
    for (let i = 0; i < ids.length; i += LINK_ID_CHUNK) {
      const chunk = ids.slice(i, i + LINK_ID_CHUNK);
      const result = await db
        .prepare("SELECT id FROM links WHERE id IN (SELECT value FROM json_each(?))")
        .bind(JSON.stringify(chunk))
        .all<{ id: number }>();
      for (const row of result.results) known.add(row.id);
    }
    return known;
  }

  /**
   * Upserts the rows (set, not add). Rows are written in 20-row statements, 50 statements per batch.
   * A run that fails midway leaves some days updated; the next run recomputes them all, so the table converges.
   */
  async function write(rows: DayCount[]): Promise<number> {
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < rows.length; i += LINK_DAILY_ROWS_PER_STATEMENT) {
      const chunk = rows.slice(i, i + LINK_DAILY_ROWS_PER_STATEMENT);
      const values = chunk.map(() => "(?, ?, 'ae', ?, ?)").join(", ");
      statements.push(
        db
          .prepare(
            `INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES ${values} ON CONFLICT (link_id, day, source) DO UPDATE SET clicks = excluded.clicks, bot_clicks = excluded.bot_clicks`,
          )
          .bind(...chunk.flatMap((r) => [r.link, r.day, r.clicks, r.bot_clicks])),
      );
    }
    for (let i = 0; i < statements.length; i += LINK_DAILY_STATEMENTS_PER_BATCH) {
      await db.batch(statements.slice(i, i + LINK_DAILY_STATEMENTS_PER_BATCH));
    }
    return rows.length;
  }

  async function compute(requested: ReturnType<typeof rollupWindow>, tz: string): Promise<number> {
    const safeFrom = addDays(requested.last_day, -ROLLUP_SAFE_DAYS_BACK);
    const window =
      requested.first_day >= safeFrom
        ? requested
        : { ...requested, first_day: safeFrom, start: startOfDay(safeFrom, tz) };
    const counts = await collect(window);
    const known = await existingLinkIds([...new Set([...counts.values()].map((c) => c.link))]);
    const rows: DayCount[] = [...counts.values()].filter((c) => known.has(c.link));
    // Rows that were non-zero and now have no events must drop to zero. They are written as zero rows in the same
    // upserts, so there is no moment when a day is blanked first and refilled later.
    const existing = await db
      .prepare(
        "SELECT link_id, day FROM link_daily WHERE source = 'ae' AND day >= ? AND day <= ? AND (clicks <> 0 OR bot_clicks <> 0)",
      )
      .bind(window.first_day, window.last_day)
      .all<{ link_id: number; day: string }>();
    for (const row of existing.results) {
      if (!counts.has(`${row.link_id}|${row.day}`))
        rows.push({ link: row.link_id, day: row.day, clicks: 0, bot_clicks: 0 });
    }
    rows.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.link - b.link));
    return write(rows);
  }

  async function readRun(id: number, now: Date): Promise<RollupRun> {
    const row = await db.prepare("SELECT * FROM rollup_runs WHERE id = ?").bind(id).first<RunRow>();
    if (!row) throw new SignpostError("internal", "Internal error");
    return rowToRun(row, now);
  }

  return {
    async run(options, actor) {
      if (options.trigger !== "cron" && options.trigger !== "manual") throw invalidInput("trigger", "Unknown trigger");
      let window: ReturnType<typeof rollupWindow>;
      const now = deps.now();
      try {
        window = rollupWindow(options.days, now, env.REPORT_TZ);
      } catch {
        throw invalidInput("days", "days must be an integer from 1 to 90");
      }

      // Persist the abandoned state so later readers (and the settings page) do not see a run that is "running" forever.
      await db
        .prepare(
          "UPDATE rollup_runs SET status = 'error', error = ?, finished_at = ? WHERE status = 'running' AND started_at < ?",
        )
        .bind(ABANDONED_MESSAGE, now.toISOString(), new Date(now.getTime() - ROLLUP_ABANDONED_AFTER_MS).toISOString())
        .run();

      const started = await db
        .prepare(
          "INSERT INTO rollup_runs (trigger, status, first_day, last_day, days, rows_written, started_by, started_at) VALUES (?, 'running', ?, ?, ?, 0, ?, ?) RETURNING id",
        )
        .bind(
          options.trigger,
          window.first_day,
          window.last_day,
          options.days,
          identityToString(actor),
          now.toISOString(),
        )
        .first<{ id: number }>();
      if (!started) throw new SignpostError("internal", "Internal error");

      let rowsWritten = 0;
      let error: string | null = null;
      try {
        rowsWritten = await compute(window, env.REPORT_TZ);
      } catch (e) {
        // Recorded, not thrown (docs/api.md). The message is ours or generic; never the token or SQL.
        error = e instanceof SignpostError ? e.message : "Unexpected error while rolling up";
        if (!(e instanceof SignpostError)) console.error("rollup failed", e);
      }

      const finished = deps.now();
      await db
        .prepare("UPDATE rollup_runs SET status = ?, rows_written = ?, error = ?, finished_at = ? WHERE id = ?")
        .bind(error === null ? "ok" : "error", rowsWritten, error, finished.toISOString(), started.id)
        .run();

      try {
        const cutoff = new Date(finished.getTime() - RUN_RETENTION_DAYS * 86_400_000).toISOString();
        await db.prepare("DELETE FROM rollup_runs WHERE started_at < ?").bind(cutoff).run();
      } catch (e) {
        console.error("rollup run pruning failed", e);
      }
      return readRun(started.id, finished);
    },

    async recentRuns(limit) {
      const { limit: n } = parseInput(RollupRunsQuerySchema, { limit });
      const result = await db
        .prepare("SELECT * FROM rollup_runs ORDER BY started_at DESC, id DESC LIMIT ?")
        .bind(n ?? 20)
        .all<RunRow>();
      const now = deps.now();
      return result.results.map((row) => rowToRun(row, now));
    },
  };
};
