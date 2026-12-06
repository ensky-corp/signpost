import type { OpenAPIHono } from "@hono/zod-openapi";
import {
  createLinkRoute,
  deleteLinkRoute,
  getLinkRoute,
  linkFacetsRoute,
  listLinksRoute,
  updateLinkRoute,
} from "../contract";
import type { RestEnv } from "./app";

/** Handlers for the links routes (list, create, read, update, delete, facets). Thin: validation and errors live in the services. */
export function registerLinkRoutes(app: OpenAPIHono<RestEnv>): void {
  app.openapi(listLinksRoute, async (c) => c.json(await c.var.services.links.list(c.req.valid("query")), 200));

  app.openapi(createLinkRoute, async (c) => {
    const { link, created } = await c.var.services.links.create(c.req.valid("json"), c.var.identity);
    return c.json({ link, created }, created ? 201 : 200);
  });

  app.openapi(getLinkRoute, async (c) => c.json(await c.var.services.links.get(c.req.valid("param").id), 200));

  app.openapi(updateLinkRoute, async (c) =>
    c.json(await c.var.services.links.update(c.req.valid("param").id, c.req.valid("json"), c.var.identity), 200),
  );

  app.openapi(deleteLinkRoute, async (c) =>
    c.json(await c.var.services.links.delete(c.req.valid("param").id, c.var.identity, c.req.valid("query")), 200),
  );

  app.openapi(linkFacetsRoute, async (c) => c.json(await c.var.services.links.facets(), 200));
}
