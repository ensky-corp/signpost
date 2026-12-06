import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type ClickCounts,
  ClickCountsInputSchema,
  type CreateLinkResult,
  type Day,
  type Link,
  type LinkInput,
  parseInput,
  rpcIdentity,
  type SignpostRpcApi,
} from "./contract";
import type { Env } from "./env";
import { handleFetch } from "./router";
import { createServices } from "./services";

/**
 * RPC entrypoint for other Workers; the contract and a usage example are on `SignpostRpcApi`
 * (src/contract/rpc.ts). Owner: U3a (everything but `fetch`, which is wired already).
 *
 * Arguments are passed through to the service layer unchanged: the services re-validate everything,
 * and `SignpostError`s propagate with their `code`, `issues` and `details` (enhanced error serialization).
 */
export class SignpostRpc extends WorkerEntrypoint<Env> implements SignpostRpcApi {
  async createLink(input: LinkInput, createdBy: string): Promise<CreateLinkResult> {
    return createServices(this.env).links.create(input, rpcIdentity(createdBy));
  }

  async getLink(id: number): Promise<Link> {
    return createServices(this.env).links.get(id);
  }

  async getClickCounts(ids: number[], range?: { from?: Day; to?: Day }): Promise<ClickCounts> {
    return getClickCounts(this.env.DB, ids, range);
  }

  override async fetch(request: Request): Promise<Response> {
    return handleFetch(request, this.env, this.ctx);
  }
}

/**
 * Batch click counts for the RPC entrypoint: up to 500 ids, the id list bound as one JSON array
 * through `json_each` (never one parameter per id), and the `ae` and `import` sources of `link_daily`
 * summed. This is the same read the stats service exposes to REST and MCP (`stats.clickCounts`, U4);
 * it lives here until that unit lands so the RPC surface is complete.
 */
async function getClickCounts(db: D1Database, ids: number[], range?: { from?: Day; to?: Day }): Promise<ClickCounts> {
  const input = parseInput(ClickCountsInputSchema, { ids, from: range?.from, to: range?.to });
  // Request order, duplicates removed.
  const unique = [...new Set(input.ids)];
  const json = JSON.stringify(unique);
  const links = await db
    .prepare("SELECT id FROM links WHERE id IN (SELECT value FROM json_each(?))")
    .bind(json)
    .all<{ id: number }>();
  const found = new Set(links.results.map((row) => row.id));
  let sql =
    "SELECT link_id, SUM(clicks) AS clicks, SUM(bot_clicks) AS bot_clicks FROM link_daily " +
    "WHERE link_id IN (SELECT value FROM json_each(?))";
  const params: unknown[] = [json];
  if (input.from !== undefined) {
    sql += " AND day >= ?";
    params.push(input.from);
  }
  if (input.to !== undefined) {
    sql += " AND day <= ?";
    params.push(input.to);
  }
  sql += " GROUP BY link_id";
  const sums = await db
    .prepare(sql)
    .bind(...params)
    .all<{ link_id: number; clicks: number | null; bot_clicks: number | null }>();
  const byId = new Map(sums.results.map((row) => [row.link_id, row]));
  return {
    range: { from: input.from ?? null, to: input.to ?? null },
    items: unique
      .filter((id) => found.has(id))
      .map((id) => ({ id, clicks: byId.get(id)?.clicks ?? 0, bot_clicks: byId.get(id)?.bot_clicks ?? 0 })),
    missing: unique.filter((id) => !found.has(id)),
  };
}
