import type { Env } from "./env";
import { handleFetch, handleScheduled } from "./router";

export type { Env } from "./env";
export { SignpostRpc } from "./rpc";

/**
 * Worker entry. Deployments re-export it (`export { default, SignpostRpc } from "signpost"`) and add their own
 * wrangler configuration. Types for RPC consumers are in `signpost/contract`.
 */
export default {
  fetch: handleFetch,
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  },
} satisfies ExportedHandler<Env>;
