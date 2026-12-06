import { OpenAPIHono } from "@hono/zod-openapi";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { authenticate } from "../auth";
import type { Identity, Services } from "../contract";
import { fromZodError, toSignpostError } from "../contract";
import type { Env } from "../env";
import { createServices } from "../services";
import { registerLinkRoutes } from "./links";
import { registerPresetRoutes } from "./presets";
import { registerSettingsRoutes } from "./settings";
import { registerLinksExportRoute, registerStatsRoutes } from "./stats";

/** Hono environment for REST handlers. The auth middleware sets `identity` and `services`. */
export interface RestEnv {
  Bindings: Env;
  Variables: { identity: Identity; services: Services };
}

/**
 * The `/api/v1` application (docs/api.md "REST"): every route behind Access authentication, one error
 * handler for the contract's error model, JSON responses with `Cache-Control: no-store`, and the
 * generated OpenAPI document at `/openapi.json` (also behind auth).
 *
 * Registration order matters: the export CSV route before `/links/{id}`, so "export.csv" is not read
 * as an id; the stats routes last (U4's handlers).
 */
export const app = new OpenAPIHono<RestEnv>({
  defaultHook: (result) => {
    if (!result.success) throw fromZodError(result.error);
  },
});

app.onError((err, c) => {
  const error = toSignpostError(err);
  c.header("Cache-Control", "no-store");
  return c.json(error.toBody(), error.status as ContentfulStatusCode);
});

app.notFound((c) => {
  c.header("Cache-Control", "no-store");
  return c.json({ error: { code: "not_found", message: "No such API route" } }, 404);
});

app.use("*", async (c, next) => {
  c.set("identity", await authenticate(c.req.raw, c.env));
  c.set("services", createServices(c.env));
  await next();
  c.res.headers.set("Cache-Control", "no-store");
});

registerLinksExportRoute(app);
registerLinkRoutes(app);
registerPresetRoutes(app);
registerStatsRoutes(app);
registerSettingsRoutes(app);

const OPENAPI_INFO = {
  title: "Signpost REST API",
  version: "0.0.0",
  description: "Short links, UTM presets, settings and statistics. Every route needs a Cloudflare Access JWT.",
} as const;

app.get("/api/v1/openapi.json", (c) => c.json(app.getOpenAPI31Document({ openapi: "3.1.0", info: OPENAPI_INFO })));
