import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeEach, describe, expect, it } from "vitest";
import { fromZodError, type Services, toSignpostError } from "../../src/contract";
import type { RestEnv } from "../../src/rest/app";
import { registerLinksExportRoute, registerStatsRoutes } from "../../src/rest/stats";
import { createRollupService } from "../../src/services/rollup";
import { createStatsService } from "../../src/services/stats";
import {
  ACTOR,
  fakeAe,
  fakeLink,
  fakeServices,
  insertDaily,
  insertLink,
  makeDeps,
  resetDb,
  testEnv,
  today,
} from "./helpers";

/** A REST app the way U3b will build it: validation hook, error handler, and a middleware that sets identity and services. */
function buildApp(fetchImpl: typeof fetch) {
  const deps = makeDeps({ fetch: fetchImpl });
  const sibling = fakeServices({
    links: () => ({ items: [fakeLink({ short_url: "https://example.com/go/abc" })], next_cursor: null }),
  });
  const services = {
    stats: createStatsService(deps, () => services),
    rollup: createRollupService(deps, () => services),
    links: sibling().links,
    settings: sibling().settings,
    presets: sibling().presets,
  } as unknown as Services;
  const app = new OpenAPIHono<RestEnv>({
    defaultHook: (result) => {
      if (!result.success) throw fromZodError(result.error);
    },
  });
  app.onError((err, c) => {
    const e = toSignpostError(err);
    return c.json(e.toBody(), e.status as 400);
  });
  app.use("*", async (c, next) => {
    c.set("identity", ACTOR);
    c.set("services", services);
    await next();
  });
  // The links CSV route first, then a catch-all like `/links/{id}` that would swallow it.
  registerLinksExportRoute(app);
  app.get("/api/v1/links/:id", (c) => c.json({ id: c.req.param("id") }));
  registerStatsRoutes(app);
  return app;
}

const call = (app: ReturnType<typeof buildApp>, path: string, init?: RequestInit) =>
  app.request(`https://admin.example.com${path}`, init, testEnv());

// biome-ignore lint/suspicious/noExplicitAny: test helper reading arbitrary JSON bodies
type Json = any;
const read = async (response: Response): Promise<Json> => response.json();

beforeEach(resetDb);

describe("REST: statistics", () => {
  it("serves overview, totals, time series, click counts, campaigns and detail", async () => {
    const id = await insertLink({ utm_source: "threads", utm_medium: "social", utm_campaign: "spring" });
    await insertDaily(id, today, 5, 1);
    const app = buildApp(fakeAe([]).fetch);

    const overview = await call(app, "/api/v1/stats/overview");
    expect(overview.status).toBe(200);
    expect((await read(overview)).daily).toHaveLength(30);

    const totals = await call(app, "/api/v1/stats/totals?period=7d");
    expect(await read(totals)).toMatchObject({ clicks: 5, bot_clicks: 1, link_id: null });

    const one = await call(app, `/api/v1/stats/totals?link_id=${id}&period=7d`);
    expect(await read(one)).toMatchObject({ link_id: id, clicks: 5 });

    const series = await call(app, "/api/v1/stats/timeseries?period=7d");
    expect((await read(series)).points).toHaveLength(7);

    const counts = await call(app, "/api/v1/stats/click-counts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: [id, 999] }),
    });
    expect(await read(counts)).toMatchObject({ items: [{ id, clicks: 5 }], missing: [999] });

    const campaigns = await call(app, "/api/v1/stats/campaigns?period=7d&group_by=source");
    expect((await read(campaigns)).rows[0]).toMatchObject({ key: "threads", clicks: 5 });

    const detail = await call(app, "/api/v1/stats/campaigns/detail?period=7d&key=spring");
    expect(detail.status).toBe(200);
    expect((await call(app, "/api/v1/stats/campaigns/detail?period=7d&key=none")).status).toBe(404);
  });

  it("serves breakdowns and maps Analytics Engine failures to 502", async () => {
    const ae = fakeAe([], (sql) => (sql.includes("GROUP BY dim") ? [{ dim: "TW", n: "4" }] : [{ n: "4" }]));
    const ok = await call(buildApp(ae.fetch), "/api/v1/stats/breakdown?dimension=country&period=7d");
    expect(ok.status).toBe(200);
    expect(await read(ok)).toMatchObject({ total: 4, items: [{ key: "TW", count: 4 }], other: 0 });

    const denied = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    const bad = await call(buildApp(denied), "/api/v1/stats/breakdown?dimension=country");
    expect(bad.status).toBe(502);
    expect((await read(bad)).error.code).toBe("analytics_unavailable");
  });

  it("answers 400 with the error shape for invalid queries and unknown fields", async () => {
    const app = buildApp(fakeAe([]).fetch);
    const badDimension = await call(app, "/api/v1/stats/breakdown?dimension=nope");
    expect(badDimension.status).toBe(400);
    expect((await read(badDimension)).error.code).toBe("invalid_input");
    expect((await call(app, "/api/v1/stats/totals?period=7d&from=2026-12-01")).status).toBe(400);
    const preview = await call(app, "/api/v1/stats/utm-move-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link_id: 1, utm_campain: "x" }),
    });
    expect(preview.status).toBe(400);
  });

  it("serves the UTM move preview", async () => {
    const id = await insertLink({ utm_source: "a", utm_medium: "b", utm_campaign: "c" });
    const response = await call(buildApp(fakeAe([]).fetch), "/api/v1/stats/utm-move-preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link_id: id, utm_campaign: "d" }),
    });
    expect(await read(response)).toMatchObject({ link_id: id, moves: [{ dimension: "campaign", from: "c", to: "d" }] });
  });
});

describe("REST: CSV", () => {
  it("serves the campaign report as UTF-8 CSV", async () => {
    const id = await insertLink({ utm_source: "threads", utm_medium: "social", utm_campaign: "春季" });
    await insertDaily(id, today, 2);
    const response = await call(buildApp(fakeAe([]).fetch), "/api/v1/stats/campaigns/export.csv?period=7d");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("content-disposition")).toContain("campaigns.csv");
    expect(await response.text()).toBe(
      `key,source_medium,links,clicks,bot_clicks,last_click_day\r\n春季,threads / social,1,2,0,${today}\r\n`,
    );
  });

  it("serves the links export before a /links/{id} route can claim it", async () => {
    const app = buildApp(fakeAe([]).fetch);
    const response = await call(app, "/api/v1/links/export.csv?status=active");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const text = await response.text();
    expect(text.split("\r\n")[0]).toContain("short_url,target_url");
    expect(text).toContain("https://example.com/go/abc");
    expect(await read(await call(app, "/api/v1/links/7"))).toEqual({ id: "7" });
  });
});

describe("REST: rollup", () => {
  it("runs the rollup with and without a body", async () => {
    const id = await insertLink();
    const ae = fakeAe([{ at: new Date("2026-12-06T01:00:00Z"), link: String(id) }]);
    const app = buildApp(ae.fetch);

    const withBody = await call(app, "/api/v1/rollup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ days: 7 }),
    });
    expect(withBody.status).toBe(200);
    expect(await read(withBody)).toMatchObject({
      trigger: "manual",
      status: "ok",
      days: 7,
      rows_written: 1,
      started_by: "user:alice@example.com",
    });

    const noBody = await call(app, "/api/v1/rollup", { method: "POST" });
    expect(noBody.status).toBe(200);
    expect(await read(noBody)).toMatchObject({ days: 2, status: "ok" });

    const empty = await call(app, "/api/v1/rollup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect((await read(empty)).days).toBe(2);

    for (const days of [0, 91]) {
      const bad = await call(app, "/api/v1/rollup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days }),
      });
      expect(bad.status, String(days)).toBe(400);
    }
    const unknown = await call(app, "/api/v1/rollup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ days: 2, force: true }),
    });
    expect(unknown.status).toBe(400);
  });

  it("returns a failed run as a 200 with status error and lists runs", async () => {
    const denied = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    const app = buildApp(denied);
    const run = await call(app, "/api/v1/rollup", { method: "POST" });
    expect(run.status).toBe(200);
    expect(await read(run)).toMatchObject({ status: "error" });
    const list = await call(app, "/api/v1/rollup/runs?limit=5");
    const body = await read(list);
    expect(body.items).toHaveLength(1);
    expect(body.items[0].status).toBe("error");
    expect((await call(app, "/api/v1/rollup/runs?limit=0")).status).toBe(400);
  });
});
