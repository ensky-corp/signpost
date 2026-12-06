import { createRoute, z } from "@hono/zod-openapi";
import { SettingsOverviewSchema } from "./admin";
import { LinkIdSchema, pageSchema } from "./common";
import { ErrorBodySchema } from "./errors";
import {
  CreateLinkResultSchema,
  LinkDeleteOptionsSchema,
  LinkFacetsSchema,
  LinkInputSchema,
  LinkListItemSchema,
  LinkPatchSchema,
  LinkSchema,
  ListLinksQuerySchema,
} from "./links";
import { PresetIdSchema, UtmPresetInputSchema, UtmPresetPatchSchema, UtmPresetSchema } from "./presets";
import {
  BreakdownQuerySchema,
  BreakdownSchema,
  CampaignDetailQuerySchema,
  CampaignDetailSchema,
  CampaignQuerySchema,
  CampaignReportSchema,
  ClickCountsInputSchema,
  ClickCountsSchema,
  OverviewSchema,
  RollupRequestSchema,
  RollupRunSchema,
  RollupRunsQuerySchema,
  TimeseriesQuerySchema,
  TimeseriesSchema,
  TotalsQuerySchema,
  TotalsSchema,
  UtmMovePreviewInputSchema,
  UtmMovePreviewSchema,
} from "./stats";

/**
 * REST route definitions (`@hono/zod-openapi`). Handlers are written by U3b (links, presets, settings) and U4 (stats,
 * rollup, CSV); this file is the contract both implement. Paths are absolute so `app.openapi(route, handler)` needs no
 * base-path handling and the generated OpenAPI document is correct as is.
 *
 * Conventions
 * - Auth: Cloudflare Access JWT on every route (see docs/api.md). Browser writes also need a matching `Origin`.
 * - Bodies are JSON; unknown body fields are rejected with 400.
 * - Errors: `ErrorBodySchema` with the status from `ERROR_STATUS`. Install `fromZodError` as the validation hook so
 *   schema failures use the same shape.
 * - Statuses: create 201 (200 on an idempotent replay), reads and updates 200, delete 200 with the deleted link.
 */
export const API_BASE = "/api/v1";

const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorBodySchema } },
});

const commonErrors = {
  400: errorResponse("Invalid input"),
  401: errorResponse("Not authenticated"),
  403: errorResponse("Forbidden"),
  500: errorResponse("Unexpected error"),
};

const json = <S extends z.ZodType>(schema: S, description: string) => ({
  description,
  content: { "application/json": { schema } },
});

const idParams = z.object({ id: LinkIdSchema });
const presetParams = z.object({ id: PresetIdSchema });
const tags = { links: ["Links"], presets: ["UTM presets"], stats: ["Statistics"], settings: ["Settings"] } as const;

// ----- Links -------------------------------------------------------------------------------------------------------

export const listLinksRoute = createRoute({
  method: "get",
  path: "/api/v1/links",
  tags: [...tags.links],
  summary: "List links",
  description:
    "Filters combine with AND. Use utm=none to find links without UTM and external_ref to look up one by reference.",
  request: { query: ListLinksQuerySchema },
  responses: { 200: json(pageSchema(LinkListItemSchema, "LinkPage"), "A page of links"), ...commonErrors },
});

export const createLinkRoute = createRoute({
  method: "post",
  path: "/api/v1/links",
  tags: [...tags.links],
  summary: "Create a link",
  description:
    "Omit path to generate one. With external_ref the call is idempotent: repeating it returns the existing link (200) when host, path (if given), target_url and UTM match, 409 otherwise.",
  request: { body: { required: true, content: { "application/json": { schema: LinkInputSchema } } } },
  responses: {
    201: json(CreateLinkResultSchema, "Created"),
    200: json(CreateLinkResultSchema, "Idempotent replay: the existing link"),
    ...commonErrors,
    409: errorResponse("path_taken, external_ref_conflict or link_deleted"),
  },
});

export const getLinkRoute = createRoute({
  method: "get",
  path: "/api/v1/links/{id}",
  tags: [...tags.links],
  summary: "Get a link",
  request: { params: idParams },
  responses: {
    200: json(LinkSchema, "The link (deleted links included)"),
    ...commonErrors,
    404: errorResponse("not_found"),
  },
});

export const updateLinkRoute = createRoute({
  method: "patch",
  path: "/api/v1/links/{id}",
  tags: [...tags.links],
  summary: "Update a link",
  description: "Send the version you last saw. A stale version returns 409 version_conflict.",
  request: { params: idParams, body: { required: true, content: { "application/json": { schema: LinkPatchSchema } } } },
  responses: {
    200: json(LinkSchema, "The updated link"),
    ...commonErrors,
    404: errorResponse("not_found"),
    409: errorResponse("version_conflict or link_deleted"),
  },
});

export const deleteLinkRoute = createRoute({
  method: "delete",
  path: "/api/v1/links/{id}",
  tags: [...tags.links],
  summary: "Delete a link (soft)",
  description:
    "The link stays, with deleted_at set, and keeps its path reserved. Optional ?version= makes it conditional.",
  request: { params: idParams, query: LinkDeleteOptionsSchema },
  responses: {
    200: json(LinkSchema, "The deleted link"),
    ...commonErrors,
    404: errorResponse("not_found"),
    409: errorResponse("version_conflict"),
  },
});

export const linkFacetsRoute = createRoute({
  method: "get",
  path: "/api/v1/facets",
  tags: [...tags.links],
  summary: "Hosts, tags, campaigns, sources and mediums in use",
  responses: { 200: json(LinkFacetsSchema, "Facets"), ...commonErrors },
});

export const exportLinksCsvRoute = createRoute({
  method: "get",
  path: "/api/v1/links/export.csv",
  tags: [...tags.links],
  summary: "Export the filtered list as CSV",
  description: "Same filters as the list, all pages. Cells that could be read as formulas are prefixed with a quote.",
  request: { query: ListLinksQuerySchema },
  responses: { 200: { description: "CSV", content: { "text/csv": { schema: z.string() } } }, ...commonErrors },
});

// ----- Presets -----------------------------------------------------------------------------------------------------

export const listPresetsRoute = createRoute({
  method: "get",
  path: "/api/v1/presets",
  tags: [...tags.presets],
  summary: "List UTM presets",
  responses: { 200: json(z.object({ items: z.array(UtmPresetSchema) }), "All presets, by name"), ...commonErrors },
});

export const createPresetRoute = createRoute({
  method: "post",
  path: "/api/v1/presets",
  tags: [...tags.presets],
  summary: "Create a UTM preset",
  request: { body: { required: true, content: { "application/json": { schema: UtmPresetInputSchema } } } },
  responses: { 201: json(UtmPresetSchema, "Created"), ...commonErrors, 409: errorResponse("name_taken") },
});

export const getPresetRoute = createRoute({
  method: "get",
  path: "/api/v1/presets/{id}",
  tags: [...tags.presets],
  summary: "Get a UTM preset",
  request: { params: presetParams },
  responses: { 200: json(UtmPresetSchema, "The preset"), ...commonErrors, 404: errorResponse("not_found") },
});

export const updatePresetRoute = createRoute({
  method: "patch",
  path: "/api/v1/presets/{id}",
  tags: [...tags.presets],
  summary: "Update a UTM preset",
  description: "Links that already used the preset are not changed.",
  request: {
    params: presetParams,
    body: { required: true, content: { "application/json": { schema: UtmPresetPatchSchema } } },
  },
  responses: {
    200: json(UtmPresetSchema, "The updated preset"),
    ...commonErrors,
    404: errorResponse("not_found"),
    409: errorResponse("name_taken"),
  },
});

export const deletePresetRoute = createRoute({
  method: "delete",
  path: "/api/v1/presets/{id}",
  tags: [...tags.presets],
  summary: "Delete a UTM preset",
  request: { params: presetParams },
  responses: { 204: { description: "Deleted" }, ...commonErrors, 404: errorResponse("not_found") },
});

// ----- Statistics --------------------------------------------------------------------------------------------------

export const overviewRoute = createRoute({
  method: "get",
  path: "/api/v1/stats/overview",
  tags: [...tags.stats],
  summary: "Seven-day totals, link counts and the 30-day chart",
  responses: { 200: json(OverviewSchema, "Overview"), ...commonErrors },
});

export const totalsRoute = createRoute({
  method: "get",
  path: "/api/v1/stats/totals",
  tags: [...tags.stats],
  summary: "Click totals for one link or all links",
  request: { query: TotalsQuerySchema },
  responses: { 200: json(TotalsSchema, "Totals"), ...commonErrors, 404: errorResponse("not_found") },
});

export const timeseriesRoute = createRoute({
  method: "get",
  path: "/api/v1/stats/timeseries",
  tags: [...tags.stats],
  summary: "Daily clicks",
  request: { query: TimeseriesQuerySchema },
  responses: {
    200: json(TimeseriesSchema, "One point per day, zeros included"),
    ...commonErrors,
    404: errorResponse("not_found"),
  },
});

export const clickCountsRoute = createRoute({
  method: "post",
  path: "/api/v1/stats/click-counts",
  tags: [...tags.stats],
  summary: "Click counts for many links",
  description: "Up to 500 ids. Read-only despite POST.",
  request: { body: { required: true, content: { "application/json": { schema: ClickCountsInputSchema } } } },
  responses: { 200: json(ClickCountsSchema, "Counts"), ...commonErrors },
});

export const breakdownRoute = createRoute({
  method: "get",
  path: "/api/v1/stats/breakdown",
  tags: [...tags.stats],
  summary: "Clicks by country, referrer, device, browser, OS or bot (last 90 days at most)",
  request: { query: BreakdownQuerySchema },
  responses: {
    200: json(BreakdownSchema, "Breakdown"),
    ...commonErrors,
    502: errorResponse("analytics_unavailable"),
  },
});

export const campaignsRoute = createRoute({
  method: "get",
  path: "/api/v1/stats/campaigns",
  tags: [...tags.stats],
  summary: "Campaign report grouped by each link's current UTM values",
  request: { query: CampaignQuerySchema },
  responses: { 200: json(CampaignReportSchema, "Report"), ...commonErrors },
});

export const campaignDetailRoute = createRoute({
  method: "get",
  path: "/api/v1/stats/campaigns/detail",
  tags: [...tags.stats],
  summary: "One campaign (or source, or medium) in detail",
  request: { query: CampaignDetailQuerySchema },
  responses: { 200: json(CampaignDetailSchema, "Detail"), ...commonErrors, 404: errorResponse("not_found") },
});

export const exportCampaignsCsvRoute = createRoute({
  method: "get",
  path: "/api/v1/stats/campaigns/export.csv",
  tags: [...tags.stats],
  summary: "Export the campaign report as CSV",
  request: { query: CampaignQuerySchema },
  responses: { 200: { description: "CSV", content: { "text/csv": { schema: z.string() } } }, ...commonErrors },
});

export const utmMovePreviewRoute = createRoute({
  method: "post",
  path: "/api/v1/stats/utm-move-preview",
  tags: [...tags.stats],
  summary: "How many clicks would move between campaigns if a link's UTM changed",
  description: "Read-only. Applies the same preset and override rules as a link update, without saving.",
  request: { body: { required: true, content: { "application/json": { schema: UtmMovePreviewInputSchema } } } },
  responses: { 200: json(UtmMovePreviewSchema, "Preview"), ...commonErrors, 404: errorResponse("not_found") },
});

export const runRollupRoute = createRoute({
  method: "post",
  path: "/api/v1/rollup",
  tags: [...tags.stats],
  summary: "Run the rollup now",
  description:
    "Recomputes the last N days (1-90, default 2) from Analytics Engine into D1. Use a larger N to recover after the read token was broken.",
  request: { body: { required: false, content: { "application/json": { schema: RollupRequestSchema } } } },
  responses: { 200: json(RollupRunSchema, "The finished run (status ok or error)"), ...commonErrors },
});

export const listRollupRunsRoute = createRoute({
  method: "get",
  path: "/api/v1/rollup/runs",
  tags: [...tags.stats],
  summary: "Recent rollup runs",
  request: { query: RollupRunsQuerySchema },
  responses: { 200: json(z.object({ items: z.array(RollupRunSchema) }), "Most recent first"), ...commonErrors },
});

// ----- Settings ----------------------------------------------------------------------------------------------------

export const getSettingsRoute = createRoute({
  method: "get",
  path: "/api/v1/settings",
  tags: [...tags.settings],
  summary: "Settings, mounts and system status",
  description: "Read-only over REST. Settings are changed in the admin UI.",
  responses: { 200: json(SettingsOverviewSchema, "Overview"), ...commonErrors },
});

/** Every route, for registration and for the docs-drift test. */
export const ROUTES = {
  listLinksRoute,
  createLinkRoute,
  getLinkRoute,
  updateLinkRoute,
  deleteLinkRoute,
  linkFacetsRoute,
  exportLinksCsvRoute,
  listPresetsRoute,
  createPresetRoute,
  getPresetRoute,
  updatePresetRoute,
  deletePresetRoute,
  overviewRoute,
  totalsRoute,
  timeseriesRoute,
  clickCountsRoute,
  breakdownRoute,
  campaignsRoute,
  campaignDetailRoute,
  exportCampaignsCsvRoute,
  utmMovePreviewRoute,
  runRollupRoute,
  listRollupRunsRoute,
  getSettingsRoute,
} as const;
