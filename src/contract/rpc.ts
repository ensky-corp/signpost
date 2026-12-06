import type { Day, Identity } from "./common";
import { IdentitySchema } from "./common";
import { parseInput } from "./errors";
import type { CreateLinkResult, Link, LinkInput } from "./links";
import type { ClickCounts } from "./stats";

/**
 * RPC interface for other Workers in the same account (service binding with `entrypoint: "SignpostRpc"`).
 * The class is `SignpostRpc` in `src/rpc.ts`; this is its contract, importable without the Workers runtime.
 *
 * Calling convention
 * - Arguments and results are plain structured-clonable objects with the same snake_case fields as REST and MCP.
 * - The caller passes `createdBy` explicitly (a short stable name such as `"social"`). It is stored as `rpc:<createdBy>`
 *   in `created_by` and `updated_by`. RPC has no other identity.
 * - Failures throw. Check `error.code` (one of `ERROR_CODES`) and `error.issues` / `error.details`; do not rely on
 *   `instanceof`. This needs enhanced error serialization (on by default from compatibility date 2026-04-21).
 * - Writes go through the same service layer as REST: same validation, same idempotency, same codes.
 *
 * Consumer example (another Worker, binding `LINKS`):
 *
 *     const { link } = await env.LINKS.createLink({ target_url, external_ref: `social:${actionId}` }, "social");
 *     const counts = await env.LINKS.getClickCounts(ids);
 *
 * Redirect forwarding: a Worker that owns a route on a mount's host may hand the request over with
 * `return env.LINKS.fetch(request)`. Pass the original request unchanged (its URL host and path select the mount;
 * `request.cf.country` should come along; verify this in your deployment). The entrypoint's `fetch` runs the same
 * code as the Worker's own `fetch` handler, so clicks and misses are recorded identically.
 */
export interface SignpostRpcApi {
  /**
   * Creates a link, or returns the existing one for a repeated `external_ref` (`created: false`).
   * Omit `path` to get a generated one (length from settings, default 7). Omit `host` when the deployment has one mount
   * or a default host in settings. `utm_preset` and `utm_*` work as in REST.
   */
  createLink(input: LinkInput, createdBy: string): Promise<CreateLinkResult>;

  /** One link by id (deleted links included). Throws `not_found` for an unknown id. */
  getLink(id: number): Promise<Link>;

  /**
   * Click counts for up to `CLICK_COUNTS_MAX_IDS` (500) links in one call. Without `range`: all time.
   * Numbers come from the hourly rollup, so the newest clicks can be about an hour old.
   * Unknown ids are listed in `missing`; deleted links are counted normally.
   */
  getClickCounts(ids: number[], range?: { from?: Day; to?: Day }): Promise<ClickCounts>;

  /** Redirect entry: see the class comment. */
  fetch(request: Request): Promise<Response>;
}

/** Turns the `createdBy` argument into an `Identity` (`{ kind: "rpc", id }`). Throws `invalid_input` when it is empty or has control characters. */
export function rpcIdentity(createdBy: unknown): Identity {
  return parseInput(IdentitySchema, { kind: "rpc", id: createdBy });
}
