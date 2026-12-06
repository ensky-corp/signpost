import type { OpenAPIHono } from "@hono/zod-openapi";
import {
  breakdownRoute,
  campaignDetailRoute,
  campaignsRoute,
  clickCountsRoute,
  exportCampaignsCsvRoute,
  exportLinksCsvRoute,
  listRollupRunsRoute,
  overviewRoute,
  ROLLUP_CRON_DAYS,
  runRollupRoute,
  timeseriesRoute,
  totalsRoute,
  utmMovePreviewRoute,
} from "../../contract";
import type { RestEnv } from "../app";

/**
 * REST handlers of unit U4: statistics, campaign reports, CSV exports and the manual rollup.
 * Handlers are thin: validation and errors live in the services (`parseInput`, `SignpostError`); the app's error
 * handler (U3b) turns a `SignpostError` into the JSON error body.
 *
 * Wiring (in `src/rest/app.ts`, after the auth middleware sets `identity` and `services`):
 *
 *   registerLinksExportRoute(app);   // BEFORE the `/links/{id}` routes, or "export.csv" is read as an id
 *   registerStatsRoutes(app);
 */

const CSV_HEADERS = (filename: string) => ({
  "Content-Type": "text/csv; charset=utf-8",
  "Content-Disposition": `attachment; filename="${filename}"`,
  "Cache-Control": "no-store",
});

/** `GET /links/export.csv`. Register it before the `/links/{id}` routes. */
export function registerLinksExportRoute(app: OpenAPIHono<RestEnv>): void {
  app.openapi(exportLinksCsvRoute, async (c) => {
    const csv = await c.var.services.stats.exportLinksCsv(c.req.valid("query"));
    return c.body(csv, 200, CSV_HEADERS("links.csv")) as never;
  });
}

/** Statistics, campaign reports (JSON and CSV), the manual rollup and its run list. */
export function registerStatsRoutes(app: OpenAPIHono<RestEnv>): void {
  app.openapi(overviewRoute, async (c) => c.json(await c.var.services.stats.overview(), 200));
  app.openapi(totalsRoute, async (c) => c.json(await c.var.services.stats.totals(c.req.valid("query")), 200));
  app.openapi(timeseriesRoute, async (c) => c.json(await c.var.services.stats.timeseries(c.req.valid("query")), 200));
  app.openapi(clickCountsRoute, async (c) => c.json(await c.var.services.stats.clickCounts(c.req.valid("json")), 200));
  app.openapi(breakdownRoute, async (c) => c.json(await c.var.services.stats.breakdown(c.req.valid("query")), 200));
  app.openapi(campaignsRoute, async (c) => c.json(await c.var.services.stats.campaigns(c.req.valid("query")), 200));
  app.openapi(campaignDetailRoute, async (c) =>
    c.json(await c.var.services.stats.campaignDetail(c.req.valid("query")), 200),
  );
  app.openapi(exportCampaignsCsvRoute, async (c) => {
    const csv = await c.var.services.stats.exportCampaignsCsv(c.req.valid("query"));
    return c.body(csv, 200, CSV_HEADERS("campaigns.csv")) as never;
  });
  app.openapi(utmMovePreviewRoute, async (c) =>
    c.json(await c.var.services.stats.utmMovePreview(c.req.valid("json")), 200),
  );
  app.openapi(runRollupRoute, async (c) => {
    // The body is optional: no body means the cron default.
    const body = c.req.valid("json") as { days?: number } | undefined;
    const run = await c.var.services.rollup.run(
      { days: body?.days ?? ROLLUP_CRON_DAYS, trigger: "manual" },
      c.var.identity,
    );
    return c.json(run, 200);
  });
  app.openapi(listRollupRunsRoute, async (c) => {
    const { limit } = c.req.valid("query");
    return c.json({ items: await c.var.services.rollup.recentRuns(limit) }, 200);
  });
}
