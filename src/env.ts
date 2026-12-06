import type { MountConfig } from "./contract/mounts";

/**
 * Worker bindings, variables and secrets. `wrangler.jsonc` is the source for the names;
 * keep this type in step with it.
 */
export interface Env {
  /** D1 database. Services use it directly (primary); only the redirect path opens a replica session. */
  DB: D1Database;
  /** Analytics Engine dataset that receives one data point per request (see src/contract/analytics.ts). */
  EVENTS: AnalyticsEngineDataset;

  /** Host of the admin UI, REST API and MCP endpoint. No mount may use it. */
  ADMIN_HOST: string;
  /**
   * Mount list. A JSON array in wrangler.jsonc arrives as an array; a value set from the dashboard or
   * `.dev.vars` arrives as JSON text. `parseMounts` accepts both.
   */
  MOUNTS: string | readonly MountConfig[];
  /** IANA time zone name, for example "UTC" or "Asia/Taipei". */
  REPORT_TZ: string;

  /** Cloudflare Access team domain, for example "example.cloudflareaccess.com" (no scheme). */
  ACCESS_TEAM_DOMAIN: string;
  /** Application Audience (AUD) tag the Access JWT must carry. */
  ACCESS_AUD: string;

  /** Analytics Engine dataset name used in SQL; must match the `EVENTS` binding's dataset. */
  AE_DATASET: string;
  /** Cloudflare account id, part of the Analytics Engine SQL API URL. */
  CF_ACCOUNT_ID: string;
  /** Secret: API token with Account Analytics read permission. */
  AE_SQL_TOKEN: string;
}
