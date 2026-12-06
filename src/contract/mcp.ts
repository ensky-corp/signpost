import { z } from "@hono/zod-openapi";
import { SettingsOverviewSchema } from "./admin";
import { type Identity, LinkIdSchema, pageSchema } from "./common";
import {
  CreateLinkResultSchema,
  LinkFacetsSchema,
  LinkInputSchema,
  LinkListItemSchema,
  LinkPatchSchema,
  LinkSchema,
  ListLinksQuerySchema,
} from "./links";
import { PresetIdSchema, UtmPresetInputSchema, UtmPresetPatchSchema, UtmPresetSchema } from "./presets";
import type { Services } from "./service";
import {
  BreakdownQuerySchema,
  BreakdownSchema,
  CampaignDetailQuerySchema,
  CampaignDetailSchema,
  CampaignQuerySchema,
  CampaignReportSchema,
  ClickCountsInputSchema,
  ClickCountsSchema,
  TimeseriesQuerySchema,
  TimeseriesSchema,
  TotalsQuerySchema,
  TotalsSchema,
  UtmMovePreviewInputSchema,
  UtmMovePreviewSchema,
} from "./stats";

/**
 * MCP tools (U5 registers them with the MCP server; this file is the list). Rules:
 * - One tool maps to one service method. Names are snake_case verbs.
 * - `input` is a zod object (register with `input.shape`); `output` is the structured result.
 * - Errors are returned as MCP tool errors with `SignpostError.toBody()` as the text content (`isError: true`).
 * - Identity for writes: the Access identity of the caller (`user:` email through OAuth, `service:` common name for a token).
 * - Tools that change data carry `readOnlyHint: false`; `delete_*` carry `destructiveHint: true`.
 * Not exposed over MCP: settings changes and manual rollup (admin UI and REST `POST /rollup` only).
 */
export interface McpToolSpec<I extends z.ZodObject, O extends z.ZodType> {
  name: string;
  title: string;
  description: string;
  input: I;
  output: O;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
}

function tool<I extends z.ZodObject, O extends z.ZodType>(
  spec: Omit<McpToolSpec<I, O>, "annotations"> & { kind: "read" | "write" | "idempotent-write" | "destructive" },
): McpToolSpec<I, O> {
  const { kind, ...rest } = spec;
  return {
    ...rest,
    annotations: {
      readOnlyHint: kind === "read",
      destructiveHint: kind === "destructive",
      idempotentHint: kind === "read" || kind === "idempotent-write" || kind === "destructive",
      openWorldHint: false,
    },
  };
}

const idInput = z.object({ id: LinkIdSchema.describe("Link id") });

export const MCP_TOOLS = {
  list_links: tool({
    kind: "read",
    name: "list_links",
    title: "List links",
    description:
      "List short links with click counts for a period. Filters: q (search), host, status (active, disabled, deleted, all), tag, utm=none (links missing UTM), utm_campaign, utm_source, utm_medium, external_ref (find the link for a reference), created_by. Paginate with next_cursor.",
    input: ListLinksQuerySchema,
    output: pageSchema(LinkListItemSchema),
  }),
  get_link: tool({
    kind: "read",
    name: "get_link",
    title: "Get a link",
    description:
      "Get one link by id, including its short_url and the final_url visitors land on. Deleted links are returned with deleted_at set.",
    input: idInput,
    output: LinkSchema,
  }),
  create_link: tool({
    kind: "idempotent-write",
    name: "create_link",
    title: "Create a short link",
    description:
      "Create a short link. Only target_url is required: path is generated when omitted, host defaults to the only/default mount (see get_settings for mounts). Pass utm_preset (a preset name) to copy its UTM values, then utm_source/medium/campaign/term/content to override; UTM values are lower-cased and checked when any is set. Pass external_ref (for example 'blog:my-post:threads') to make the call idempotent: repeating it returns the same link with created=false; different content under the same reference is a 409.",
    input: LinkInputSchema,
    output: CreateLinkResultSchema,
  }),
  update_link: tool({
    kind: "idempotent-write",
    name: "update_link",
    title: "Update a link",
    description:
      "Change a link's target, UTM, status (active or disabled), expiry, redirect_code or tags. Send the version from the link you read; a stale version is a 409 version_conflict, so re-read and retry. Omitted fields stay as they are; null clears expires_at and UTM fields. utm_preset copies the preset's values first, then explicit utm_* fields override. host, path and external_ref cannot change.",
    input: idInput.extend(LinkPatchSchema.shape),
    output: LinkSchema,
  }),
  delete_link: tool({
    kind: "destructive",
    name: "delete_link",
    title: "Delete a link",
    description:
      "Delete a link (soft: it stops redirecting, its path stays reserved and its click history is kept). Optional version makes the delete conditional.",
    input: idInput.extend({ version: z.number().int().min(1).optional() }),
    output: LinkSchema,
  }),
  get_click_counts: tool({
    kind: "read",
    name: "get_click_counts",
    title: "Click counts for many links",
    description:
      "Click counts (people) and bot_clicks (crawlers and previews) for up to 500 link ids, all time or between from and to (YYYY-MM-DD). Numbers lag by up to an hour.",
    input: ClickCountsInputSchema,
    output: ClickCountsSchema,
  }),
  get_totals: tool({
    kind: "read",
    name: "get_totals",
    title: "Click totals",
    description: "Total clicks for one link (link_id) or all links over a period (7d, 30d, 90d, all) or from/to days.",
    input: TotalsQuerySchema,
    output: TotalsSchema,
  }),
  get_timeseries: tool({
    kind: "read",
    name: "get_timeseries",
    title: "Daily clicks",
    description: "Clicks per day, zeros included, for one link or all links.",
    input: TimeseriesQuerySchema,
    output: TimeseriesSchema,
  }),
  get_breakdown: tool({
    kind: "read",
    name: "get_breakdown",
    title: "Clicks by dimension",
    description:
      "Clicks grouped by country, referrer, device, browser, os or bot for the last 90 days at most; optionally for one link.",
    input: BreakdownQuerySchema,
    output: BreakdownSchema,
  }),
  get_campaign_report: tool({
    kind: "read",
    name: "get_campaign_report",
    title: "Campaign report",
    description: "Clicks grouped by campaign, source or medium, using each link's current UTM values.",
    input: CampaignQuerySchema,
    output: CampaignReportSchema,
  }),
  get_campaign_detail: tool({
    kind: "read",
    name: "get_campaign_detail",
    title: "Campaign detail",
    description:
      "One campaign (group_by=campaign, key=<name>) with its source/medium split, utm_content split and links.",
    input: CampaignDetailQuerySchema,
    output: CampaignDetailSchema,
  }),
  preview_utm_move: tool({
    kind: "read",
    name: "preview_utm_move",
    title: "Preview a UTM change",
    description:
      "Before changing a link's UTM, see how many of its clicks would move between campaigns, sources and mediums. Nothing is saved.",
    input: UtmMovePreviewInputSchema,
    output: UtmMovePreviewSchema,
  }),
  list_presets: tool({
    kind: "read",
    name: "list_presets",
    title: "List UTM presets",
    description: "List UTM presets (name and the UTM values they copy into a link).",
    input: z.object({}),
    output: z.object({ items: z.array(UtmPresetSchema) }),
  }),
  create_preset: tool({
    kind: "write",
    name: "create_preset",
    title: "Create a UTM preset",
    description:
      "Create a UTM preset. Typical: utm_source and utm_medium set, campaign and content left empty to fill per link.",
    input: UtmPresetInputSchema,
    output: UtmPresetSchema,
  }),
  update_preset: tool({
    kind: "idempotent-write",
    name: "update_preset",
    title: "Update a UTM preset",
    description: "Change a preset. Links that already used it keep their values.",
    input: z.object({ id: PresetIdSchema }).extend(UtmPresetPatchSchema.shape),
    output: UtmPresetSchema,
  }),
  delete_preset: tool({
    kind: "destructive",
    name: "delete_preset",
    title: "Delete a UTM preset",
    description: "Delete a preset. Links are not affected.",
    input: z.object({ id: PresetIdSchema }),
    output: z.object({ deleted: z.literal(true) }),
  }),
  list_facets: tool({
    kind: "read",
    name: "list_facets",
    title: "Tags, campaigns and hosts in use",
    description: "Distinct hosts, tags, campaigns, sources and mediums in use, to pick consistent values.",
    input: z.object({}),
    output: LinkFacetsSchema,
  }),
  get_settings: tool({
    kind: "read",
    name: "get_settings",
    title: "Settings, mounts and status",
    description:
      "Mounts (hosts and prefixes where links can be created), defaults, UTM rules, rollup and analytics status.",
    input: z.object({}),
    output: SettingsOverviewSchema,
  }),
} as const;

export type McpToolName = keyof typeof MCP_TOOLS;

/** Passed to every handler. */
export interface McpContext {
  services: Services;
  identity: Identity;
}

/** U5 implements exactly this object; the mapped type makes a missing or mistyped handler a compile error. */
export type McpHandlers = {
  [K in McpToolName]: (
    ctx: McpContext,
    input: z.output<(typeof MCP_TOOLS)[K]["input"]>,
  ) => Promise<z.output<(typeof MCP_TOOLS)[K]["output"]>>;
};
