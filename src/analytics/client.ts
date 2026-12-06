import { SignpostError } from "../contract";

/**
 * Client for the Analytics Engine SQL API:
 * `POST https://api.cloudflare.com/client/v4/accounts/{account_id}/analytics_engine/sql`, query text as the body,
 * `Authorization: Bearer <token>` (https://developers.cloudflare.com/analytics/analytics-engine/sql-api/).
 *
 * Every failure (no token, network error, timeout, non-2xx, unreadable body) becomes `analytics_unavailable` (502).
 * The token is only ever placed in the request header; it is never logged and never part of an error message.
 */

export interface AnalyticsClientOptions {
  accountId: string;
  token: string | undefined;
  /** Injectable for tests; defaults to the global `fetch`. */
  fetch?: typeof fetch | undefined;
  /** Per-request timeout. Default 20 s. */
  timeoutMs?: number;
}

export interface AnalyticsClient {
  /** Runs one query and returns its `data` rows (the query must end in `FORMAT JSON`). */
  query(sql: string): Promise<Record<string, unknown>[]>;
}

const unavailable = (message: string, details?: Record<string, unknown>) =>
  new SignpostError("analytics_unavailable", message, details ? { details } : undefined);

export function createAnalyticsClient(options: AnalyticsClientOptions): AnalyticsClient {
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 20_000;
  return {
    async query(sql) {
      if (!options.token) throw unavailable("Analytics Engine read token is not configured");
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(options.accountId))
        throw unavailable("Cloudflare account id is not configured");
      const url = `https://api.cloudflare.com/client/v4/accounts/${options.accountId}/analytics_engine/sql`;
      let response: Response;
      try {
        response = await doFetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${options.token}`, "Content-Type": "text/plain" },
          body: sql,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw unavailable("Analytics Engine SQL API is unreachable");
      }
      if (!response.ok) {
        // 401/403: token missing the Account Analytics Read permission or expired. Never echo the body (it may repeat the query).
        throw unavailable(`Analytics Engine SQL API rejected the request (HTTP ${response.status})`, {
          status: response.status,
        });
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw unavailable("Analytics Engine SQL API returned an unreadable response");
      }
      const data = (body as { data?: unknown } | null)?.data;
      if (!Array.isArray(data)) throw unavailable("Analytics Engine SQL API returned an unexpected response");
      return data as Record<string, unknown>[];
    },
  };
}

/**
 * A count from an AE row. The JSON format may quote 64-bit integers and `SUM` of a sampled column can be fractional;
 * anything that is not a finite non-negative number is treated as 0.
 */
export function toCount(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}
