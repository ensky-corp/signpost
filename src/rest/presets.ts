import type { OpenAPIHono } from "@hono/zod-openapi";
import { createPresetRoute, deletePresetRoute, getPresetRoute, listPresetsRoute, updatePresetRoute } from "../contract";
import type { RestEnv } from "./app";

/** Handlers for the UTM preset routes. Thin: validation and errors live in the services. */
export function registerPresetRoutes(app: OpenAPIHono<RestEnv>): void {
  app.openapi(listPresetsRoute, async (c) => c.json({ items: await c.var.services.presets.list() }, 200));

  app.openapi(createPresetRoute, async (c) =>
    c.json(await c.var.services.presets.create(c.req.valid("json"), c.var.identity), 201),
  );

  app.openapi(getPresetRoute, async (c) => c.json(await c.var.services.presets.get(c.req.valid("param").id), 200));

  app.openapi(updatePresetRoute, async (c) =>
    c.json(await c.var.services.presets.update(c.req.valid("param").id, c.req.valid("json"), c.var.identity), 200),
  );

  app.openapi(deletePresetRoute, async (c) => {
    await c.var.services.presets.delete(c.req.valid("param").id);
    return c.body(null, 204) as never;
  });
}
