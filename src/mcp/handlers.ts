import type { McpContext, McpHandlers, McpToolName } from "../contract";

/**
 * One handler per MCP tool, exactly the mapped type `McpHandlers` (a missing or mistyped entry is a
 * compile error). Thin by rule: validation and errors live in the service layer, and writes pass the
 * caller's identity so `created_by` / `updated_by` are recorded.
 */
export const MCP_HANDLERS: McpHandlers = {
  list_links: (ctx, input) => ctx.services.links.list(input),
  get_link: (ctx, input) => ctx.services.links.get(input.id),
  create_link: (ctx, input) => ctx.services.links.create(input, ctx.identity),
  update_link: (ctx, input) => {
    // The MCP input merges the link id with the patch; the service takes them apart, and its own
    // strict re-parse rejects anything the schemas do not know.
    const { id, ...patch } = input;
    return ctx.services.links.update(id, patch, ctx.identity);
  },
  delete_link: (ctx, input) => ctx.services.links.delete(input.id, ctx.identity, { version: input.version }),
  get_click_counts: (ctx, input) => ctx.services.stats.clickCounts(input),
  get_totals: (ctx, input) => ctx.services.stats.totals(input),
  get_timeseries: (ctx, input) => ctx.services.stats.timeseries(input),
  get_breakdown: (ctx, input) => ctx.services.stats.breakdown(input),
  get_campaign_report: (ctx, input) => ctx.services.stats.campaigns(input),
  get_campaign_detail: (ctx, input) => ctx.services.stats.campaignDetail(input),
  preview_utm_move: (ctx, input) => ctx.services.stats.utmMovePreview(input),
  list_presets: async (ctx) => ({ items: await ctx.services.presets.list() }),
  create_preset: (ctx, input) => ctx.services.presets.create(input, ctx.identity),
  update_preset: (ctx, input) => {
    const { id, ...patch } = input;
    return ctx.services.presets.update(id, patch, ctx.identity);
  },
  delete_preset: async (ctx, input) => {
    await ctx.services.presets.delete(input.id);
    return { deleted: true };
  },
  list_facets: (ctx) => ctx.services.links.facets(),
  get_settings: (ctx) => ctx.services.settings.overview(),
};

/** The handler for one tool, with its input erased to `unknown` for the registration loop. */
export function mcpHandlerFor(name: McpToolName): (ctx: McpContext, input: unknown) => Promise<unknown> {
  // The mapped type already proved this entry exists and takes exactly `z.output<MCP_TOOLS[name].input>`;
  // the loop dispatches on a runtime name, so the input side is erased once here.
  return MCP_HANDLERS[name] as (ctx: McpContext, input: unknown) => Promise<unknown>;
}
