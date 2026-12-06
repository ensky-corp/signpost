import { z } from "@hono/zod-openapi";
import { MountSchema } from "./mounts";
import { SettingsSchema } from "./settings";
import { AnalyticsStatusSchema, IdentitySummarySchema, RollupRunSchema } from "./stats";

export const MountSummarySchema = MountSchema.extend({
  link_count: z.number().int().min(0).openapi({ description: "Links on this host, deleted ones excluded." }),
  requests_7d: z
    .number()
    .int()
    .min(0)
    .nullable()
    .openapi({ description: "Clicks plus misses in the last 7 days; null when Analytics Engine could not be read." }),
}).openapi("MountSummary");
export type MountSummary = z.infer<typeof MountSummarySchema>;

/** Everything the settings page shows, and what `GET /settings` returns. */
export const SettingsOverviewSchema = z
  .object({
    settings: SettingsSchema,
    mounts: z.array(MountSummarySchema),
    admin_host: z.string(),
    report_tz: z.string(),
    identities: z.array(IdentitySummarySchema).openapi({ description: "Everyone who created or changed a link." }),
    analytics: AnalyticsStatusSchema,
    last_rollup: RollupRunSchema.nullable(),
    schema_version: z
      .string()
      .nullable()
      .openapi({ description: "Name of the last applied D1 migration, for example 0001_init.sql." }),
    retention_days: z.literal(90),
  })
  .openapi("SettingsOverview");
export type SettingsOverview = z.infer<typeof SettingsOverviewSchema>;
