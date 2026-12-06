import { OpenAPIHono } from "@hono/zod-openapi";
import type { Identity, Services } from "../contract";
import type { Env } from "../env";

/** Hono environment for REST handlers. The auth middleware (U3b) sets `identity` and `services`. */
export interface RestEnv {
  Bindings: Env;
  Variables: { identity: Identity; services: Services };
}

/**
 * The `/api/v1` application. Registers the routes of `src/contract/rest.ts` (U3b: links, presets, settings;
 * U4: stats, rollup, CSV) behind Access authentication (U3b). Nothing is registered yet.
 */
export const app = new OpenAPIHono<RestEnv>();
