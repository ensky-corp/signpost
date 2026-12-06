import { OpenAPIHono, z } from "@hono/zod-openapi";
import { describe, expect, it } from "vitest";
import * as contract from "../../src/contract";
import { MCP_TOOLS, ROUTES } from "../../src/contract";

describe("REST routes", () => {
  it("registers and produces an OpenAPI document", () => {
    const app = new OpenAPIHono();
    for (const route of Object.values(ROUTES)) {
      app.openapi(route as never, (() => new Response("stub")) as never);
    }
    const doc = app.getOpenAPI31Document({ openapi: "3.1.0", info: { title: "Signpost", version: "0.0.0" } });
    const operations = Object.entries(doc.paths ?? {}).flatMap(([path, item]) =>
      Object.keys(item as object).map((method) => `${method.toUpperCase()} ${path}`),
    );
    expect(operations.sort()).toEqual(
      [
        "GET /api/v1/links",
        "POST /api/v1/links",
        "GET /api/v1/links/{id}",
        "PATCH /api/v1/links/{id}",
        "DELETE /api/v1/links/{id}",
        "GET /api/v1/links/export.csv",
        "GET /api/v1/facets",
        "GET /api/v1/presets",
        "POST /api/v1/presets",
        "GET /api/v1/presets/{id}",
        "PATCH /api/v1/presets/{id}",
        "DELETE /api/v1/presets/{id}",
        "GET /api/v1/stats/overview",
        "GET /api/v1/stats/totals",
        "GET /api/v1/stats/timeseries",
        "POST /api/v1/stats/click-counts",
        "GET /api/v1/stats/breakdown",
        "GET /api/v1/stats/campaigns",
        "GET /api/v1/stats/campaigns/detail",
        "GET /api/v1/stats/campaigns/export.csv",
        "POST /api/v1/stats/utm-move-preview",
        "POST /api/v1/rollup",
        "GET /api/v1/rollup/runs",
        "GET /api/v1/settings",
      ].sort(),
    );
  });

  it("lists every exported route in ROUTES", () => {
    const exported = Object.keys(contract).filter((k) => k.endsWith("Route"));
    expect(Object.keys(ROUTES).sort()).toEqual(exported.sort());
  });
});

describe("MCP tools", () => {
  const tools = Object.entries(MCP_TOOLS);

  it("keys equal tool names, and names are snake_case and unique", () => {
    for (const [key, tool] of tools) {
      expect(tool.name).toBe(key);
      expect(key).toMatch(/^[a-z]+(_[a-z]+)*$/);
    }
    expect(new Set(tools.map(([, t]) => t.name)).size).toBe(tools.length);
  });

  it("has an object input with a usable shape and JSON Schemas for input and output", () => {
    for (const [name, tool] of tools) {
      expect(Object.keys(tool.input.shape), name).toBeDefined();
      expect(() => z.toJSONSchema(tool.input, { io: "input", unrepresentable: "any" }), `${name} input`).not.toThrow();
      expect(() => z.toJSONSchema(tool.output, { unrepresentable: "any" }), `${name} output`).not.toThrow();
      expect(tool.description.length, name).toBeGreaterThan(30);
    }
  });

  it("marks reads read-only and deletes destructive", () => {
    for (const [name, tool] of tools) {
      if (/^(list|get|preview)_/.test(name)) expect(tool.annotations.readOnlyHint, name).toBe(true);
      if (name.startsWith("delete_"))
        expect(tool.annotations).toMatchObject({ destructiveHint: true, readOnlyHint: false });
    }
    expect(MCP_TOOLS.create_link.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    });
  });

  it("validates tool input like the REST body", () => {
    expect(
      MCP_TOOLS.create_link.input.safeParse({ target_url: "https://example.com/", external_ref: "blog:x:threads" })
        .success,
    ).toBe(true);
    expect(MCP_TOOLS.update_link.input.safeParse({ id: 5, version: 2, status: "disabled" }).success).toBe(true);
    expect(MCP_TOOLS.update_link.input.safeParse({ id: 5, status: "disabled" }).success).toBe(false);
    expect(MCP_TOOLS.list_links.input.safeParse({ utm: "none" }).success).toBe(true);
  });
});
