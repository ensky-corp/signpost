import { OpenAPIHono } from "@hono/zod-openapi";
import { expect, it } from "vitest";
import type { CreateLinkResult, McpHandlers, Services } from "../../src/contract";
import { createLinkRoute, fromZodError, getLinkRoute, listLinksRoute, ROUTES } from "../../src/contract";
import type { RestEnv } from "../../src/rest/app";

// Compile-time checks only: this is how U3b and U5 will use the contract.
function wire(app: OpenAPIHono<RestEnv>, getServices: () => Services) {
  app.openapi(listLinksRoute, async (c) => c.json(await getServices().links.list(c.req.valid("query")), 200));
  app.openapi(getLinkRoute, async (c) => c.json(await getServices().links.get(c.req.valid("param").id), 200));
  app.openapi(createLinkRoute, async (c) => {
    const result: CreateLinkResult = await getServices().links.create(c.req.valid("json"), c.get("identity"));
    return result.created ? c.json(result, 201) : c.json(result, 200);
  });
  new OpenAPIHono({
    defaultHook: (result, c) => (result.success ? undefined : c.json(fromZodError(result.error).toBody(), 400)),
  });
}

type CreateHandlerInput = Parameters<McpHandlers["create_link"]>[1];
const input: CreateHandlerInput = { target_url: "https://example.com/" };

it("compiles", () => {
  expect(typeof wire).toBe("function");
  expect(input.target_url).toBe("https://example.com/");
  expect(Object.keys(ROUTES).length).toBeGreaterThan(20);
});
