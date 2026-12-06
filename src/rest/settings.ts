import type { OpenAPIHono } from "@hono/zod-openapi";
import { getSettingsRoute } from "../contract";
import type { RestEnv } from "./app";

/** `GET /settings`: read-only over REST (settings are changed in the admin UI only). */
export function registerSettingsRoutes(app: OpenAPIHono<RestEnv>): void {
  app.openapi(getSettingsRoute, async (c) => c.json(await c.var.services.settings.overview(), 200));
}
