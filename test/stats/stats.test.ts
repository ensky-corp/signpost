import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type UtmPreset } from "../../src/contract";
import { createStatsService } from "../../src/services/stats";
import { daysAgo, fakeAe, fakeLink, fakeServices, insertDaily, insertLink, makeDeps, resetDb, today } from "./helpers";

function stats(over: Parameters<typeof makeDeps>[0] = {}, services = fakeServices({})) {
  return createStatsService(makeDeps(over), services);
}

beforeEach(resetDb);

describe("totals and time series (D1)", () => {
  it("sums both sources and keeps people and bots apart", async () => {
    const a = await insertLink();
    const b = await insertLink();
    await insertDaily(a, today, 5, 1, "ae");
    await insertDaily(a, today, 10, 2, "import");
    await insertDaily(a, daysAgo(2), 3, 0, "ae");
    await insertDaily(b, today, 7, 4, "ae");
    await insertDaily(a, daysAgo(40), 100, 0, "import");

    expect(await stats().totals({ period: "7d" })).toEqual({
      range: { from: daysAgo(6), to: today },
      link_id: null,
      clicks: 25,
      bot_clicks: 7,
    });
    expect(await stats().totals({ period: "7d", link_id: a })).toMatchObject({ link_id: a, clicks: 18, bot_clicks: 3 });
    expect(await stats().totals({})).toMatchObject({ range: { from: daysAgo(29), to: today }, clicks: 25 });
  });

  it("resolves all from the first day with data, and explicit ranges", async () => {
    const a = await insertLink();
    await insertDaily(a, daysAgo(40), 100, 0, "import");
    await insertDaily(a, today, 1);
    const all = await stats().totals({ period: "all" });
    expect(all).toMatchObject({ range: { from: daysAgo(40), to: today }, clicks: 101 });
    expect(await stats().totals({ from: daysAgo(41), to: daysAgo(39) })).toMatchObject({ clicks: 100 });
    expect(await stats().totals({ to: daysAgo(30) })).toMatchObject({
      range: { from: daysAgo(40), to: daysAgo(30) },
      clicks: 100,
    });
  });

  it("returns zeros for an empty table and 404 for an unknown link", async () => {
    expect(await stats().totals({ period: "all" })).toMatchObject({
      clicks: 0,
      bot_clicks: 0,
      range: { from: today, to: today },
    });
    await expect(stats().totals({ link_id: 999 })).rejects.toMatchObject({ code: "not_found" });
    await expect(stats().timeseries({ link_id: 999 })).rejects.toMatchObject({ code: "not_found" });
  });

  it("validates ranges", async () => {
    await expect(stats().totals({ period: "7d", from: daysAgo(3) })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(stats().totals({ from: today, to: daysAgo(3) })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(stats().totals({ period: "bogus" as "7d" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(stats().timeseries({ from: "1900-01-01" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("returns a dense time series with zeros, sources summed", async () => {
    const a = await insertLink();
    await insertDaily(a, daysAgo(2), 3, 1, "ae");
    await insertDaily(a, daysAgo(2), 4, 0, "import");
    await insertDaily(a, today, 1);
    const series = await stats().timeseries({ period: "7d" });
    expect(series.range).toEqual({ from: daysAgo(6), to: today });
    expect(series.points).toHaveLength(7);
    expect(series.points[0]).toEqual({ day: daysAgo(6), clicks: 0, bot_clicks: 0 });
    expect(series.points[4]).toEqual({ day: daysAgo(2), clicks: 7, bot_clicks: 1 });
    expect(series.points[6]).toEqual({ day: today, clicks: 1, bot_clicks: 0 });
    const one = await stats().timeseries({ from: daysAgo(2), to: daysAgo(1), link_id: a });
    expect(one.points.map((p) => p.clicks)).toEqual([7, 0]);
  });

  it("uses REPORT_TZ for today", async () => {
    // 2026-12-06T08:30Z is still 2026-12-06 in UTC+8 and 2026-12-05 in UTC-12.
    expect((await stats().totals({ period: "7d" })).range.to).toBe(today);
    expect((await stats({ env: { REPORT_TZ: "Etc/GMT+12" } }).totals({ period: "7d" })).range.to).toBe(daysAgo(1));
  });
});

describe("click counts (D1)", () => {
  it("returns counts in request order, dedupes, reports missing ids and includes deleted links", async () => {
    const a = await insertLink();
    const b = await insertLink({ deleted: true });
    await insertDaily(a, today, 5, 1);
    await insertDaily(a, daysAgo(10), 2, 0, "import");
    await insertDaily(b, today, 3);
    const all = await stats().clickCounts({ ids: [b, a, 999, a] });
    expect(all).toEqual({
      range: { from: null, to: null },
      items: [
        { id: b, clicks: 3, bot_clicks: 0 },
        { id: a, clicks: 7, bot_clicks: 1 },
      ],
      missing: [999],
    });
    const ranged = await stats().clickCounts({ ids: [a], from: daysAgo(3), to: today });
    expect(ranged.items).toEqual([{ id: a, clicks: 5, bot_clicks: 1 }]);
    expect(ranged.range).toEqual({ from: daysAgo(3), to: today });
    const none = await stats().clickCounts({ ids: [a], to: daysAgo(20) });
    expect(none.items).toEqual([{ id: a, clicks: 0, bot_clicks: 0 }]);
  });

  it("handles 500 ids with one JSON parameter and rejects bad input", async () => {
    const a = await insertLink();
    const ids = [a, ...Array.from({ length: 499 }, (_, i) => 10_000 + i)];
    const result = await stats().clickCounts({ ids });
    expect(result.items).toHaveLength(1);
    expect(result.missing).toHaveLength(499);
    await expect(stats().clickCounts({ ids: [] })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(stats().clickCounts({ ids: Array.from({ length: 501 }, (_, i) => i + 1) })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(stats().clickCounts({ ids: [a], from: today, to: daysAgo(2) })).rejects.toMatchObject({
      code: "invalid_input",
    });
  });
});

describe("overview", () => {
  it("builds tiles with the previous period, link counts and a dense 30-day chart", async () => {
    const a = await insertLink();
    await insertLink({ status: "disabled" });
    await insertLink({ deleted: true });
    await insertDaily(a, today, 10, 1);
    await insertDaily(a, daysAgo(6), 5, 0, "import");
    await insertDaily(a, daysAgo(7), 4, 2);
    await insertDaily(a, daysAgo(13), 6, 0);
    await insertDaily(a, daysAgo(14), 99, 0);
    await insertDaily(a, daysAgo(29), 2, 0);
    const o = await stats().overview();
    expect(o.last_7d).toEqual({ range: { from: daysAgo(6), to: today }, clicks: 15, bot_clicks: 1 });
    expect(o.previous_7d).toEqual({ range: { from: daysAgo(13), to: daysAgo(7) }, clicks: 10, bot_clicks: 2 });
    expect(o.link_counts).toEqual({ active: 1, disabled: 1, deleted: 1 });
    expect(o.mount_count).toBe(2);
    expect(o.daily).toHaveLength(30);
    expect(o.daily[0]).toEqual({ day: daysAgo(29), clicks: 2, bot_clicks: 0 });
    expect(o.daily[29]).toEqual({ day: today, clicks: 10, bot_clicks: 1 });
    expect(o.daily[15]).toEqual({ day: daysAgo(14), clicks: 99, bot_clicks: 0 });
  });

  it("has zeros and no NaN on an empty database", async () => {
    const o = await stats().overview();
    expect(o.last_7d.clicks).toBe(0);
    expect(o.previous_7d.clicks).toBe(0);
    expect(o.link_counts).toEqual({ active: 0, disabled: 0, deleted: 0 });
    expect(o.daily.every((p) => p.clicks === 0)).toBe(true);
  });
});

describe("campaign reports", () => {
  async function seed() {
    const threads1 = await insertLink({
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring",
      utm_content: "a",
      created_at: "2026-10-01T00:00:00.000Z",
    });
    const threads2 = await insertLink({
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring",
      utm_content: "b",
    });
    const line = await insertLink({
      utm_source: "line",
      utm_medium: "social",
      utm_campaign: "spring",
      utm_content: "a",
    });
    const mail = await insertLink({ utm_source: "newsletter", utm_medium: "email", utm_campaign: "winter" });
    const noCampaign = await insertLink({ utm_source: "x", utm_medium: "social" });
    const plain1 = await insertLink();
    const plain2 = await insertLink();
    const goneSpring = await insertLink({
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring",
      deleted: true,
    });
    const idle = await insertLink({ utm_source: "idle", utm_medium: "social", utm_campaign: "idle" });
    await insertDaily(threads1, today, 10, 1);
    await insertDaily(threads1, daysAgo(1), 5, 0, "import");
    await insertDaily(threads2, today, 3, 0);
    await insertDaily(line, daysAgo(2), 4, 2);
    await insertDaily(mail, daysAgo(3), 7, 0);
    await insertDaily(noCampaign, today, 2, 0);
    await insertDaily(plain1, today, 100, 0);
    await insertDaily(goneSpring, today, 6, 0);
    await insertDaily(threads1, daysAgo(40), 50, 0);
    return { threads1, threads2, line, mail, noCampaign, plain1, plain2, goneSpring, idle };
  }

  it("groups clicks by each link's current campaign, counting links without UTM only in the summary", async () => {
    await seed();
    const report = await stats().campaigns({ period: "7d" });
    expect(report.group_by).toBe("campaign");
    expect(report.range).toEqual({ from: daysAgo(6), to: today });
    expect(report.summary).toEqual({
      groups_with_clicks: 3,
      grouped_clicks: 10 + 5 + 3 + 4 + 7 + 2 + 6,
      total_clicks: 10 + 5 + 3 + 4 + 7 + 2 + 100 + 6,
      links_without_utm: 2,
    });
    expect(report.rows.map((r) => [r.key, r.link_count, r.clicks, r.bot_clicks])).toEqual([
      ["spring", 3, 28, 3],
      ["winter", 1, 7, 0],
      [null, 1, 2, 0],
      ["idle", 1, 0, 0],
    ]);
    const spring = report.rows[0];
    expect(spring?.pairs).toEqual([
      { source: "line", medium: "social" },
      { source: "threads", medium: "social" },
    ]);
    expect(spring?.last_click_day).toBe(today);
    expect(spring?.trend).toHaveLength(14);
    expect(spring?.trend[13]).toBe(19);
    expect(spring?.trend[12]).toBe(5);
    expect(spring?.trend[11]).toBe(4);
    expect(report.rows.find((r) => r.key === "idle")?.last_click_day).toBeNull();
  });

  it("rows add up to the totals once links without UTM are added", async () => {
    await seed();
    const report = await stats().campaigns({ period: "7d" });
    const rowsTotal = report.rows.reduce((n, r) => n + r.clicks, 0);
    expect(rowsTotal).toBe(report.summary.grouped_clicks);
    const totals = await stats().totals({ period: "7d" });
    expect(report.summary.total_clicks).toBe(totals.clicks);
  });

  it("groups by source and by medium", async () => {
    await seed();
    const bySource = await stats().campaigns({ period: "7d", group_by: "source" });
    expect(bySource.rows.map((r) => [r.key, r.clicks])).toEqual([
      ["threads", 24],
      ["newsletter", 7],
      ["line", 4],
      ["x", 2],
      ["idle", 0],
    ]);
    const byMedium = await stats().campaigns({ period: "7d", group_by: "medium" });
    expect(byMedium.rows.map((r) => [r.key, r.clicks])).toEqual([
      ["social", 10 + 5 + 3 + 4 + 2 + 6],
      ["email", 7],
    ]);
  });

  it("regroups history when a link's UTM changes", async () => {
    const { threads1 } = await seed();
    await env.DB.prepare("UPDATE links SET utm_campaign = 'winter' WHERE id = ?").bind(threads1).run();
    const report = await stats().campaigns({ period: "7d" });
    expect(report.rows.find((r) => r.key === "winter")?.clicks).toBe(22);
    expect(report.rows.find((r) => r.key === "spring")?.clicks).toBe(13);
  });

  it("is empty and finite on an empty database", async () => {
    const report = await stats().campaigns({ period: "7d" });
    expect(report.rows).toEqual([]);
    expect(report.summary).toEqual({ groups_with_clicks: 0, grouped_clicks: 0, total_clicks: 0, links_without_utm: 0 });
  });

  it("shows one campaign in detail", async () => {
    const { threads1, threads2, line, goneSpring } = await seed();
    const detail = await stats().campaignDetail({ period: "7d", key: "spring" });
    expect(detail.group_by).toBe("campaign");
    expect(detail.key).toBe("spring");
    expect(detail.link_count).toBe(3);
    expect(detail.first_created_at).toBe("2026-10-01T00:00:00.000Z");
    expect(detail.by_source_medium).toEqual([
      { source: "threads", medium: "social", clicks: 24 },
      { source: "line", medium: "social", clicks: 4 },
    ]);
    expect(detail.by_content).toEqual([
      { content: "a", clicks: 19 },
      { content: null, clicks: 6 },
      { content: "b", clicks: 3 },
    ]);
    expect(detail.links.map((l) => [l.id, l.clicks, l.deleted])).toEqual([
      [threads1, 15, false],
      [goneSpring, 6, true],
      [line, 4, false],
      [threads2, 3, false],
    ]);
    expect(detail.links[0]?.short_url).toMatch(/^https:\/\/example\.com\/go\//);
  });

  it("selects the group without a value when key is omitted, and 404s for an empty group", async () => {
    await seed();
    const detail = await stats().campaignDetail({ period: "7d" });
    expect(detail.key).toBeNull();
    expect(detail.links).toHaveLength(1);
    await expect(stats().campaignDetail({ period: "7d", key: "nope" })).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("UTM move preview", () => {
  const preset: UtmPreset = {
    id: 1,
    name: "blog-threads",
    utm_source: "threads",
    utm_medium: "social",
    utm_campaign: null,
    utm_term: null,
    utm_content: null,
    created_by: "user:a@example.com",
    updated_by: "user:a@example.com",
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
  };

  it("counts the link's all-time clicks and lists each dimension that changes", async () => {
    const id = await insertLink({ utm_source: "line", utm_medium: "social", utm_campaign: "spring" });
    await insertDaily(id, today, 5, 1);
    await insertDaily(id, daysAgo(100), 20, 3, "import");
    const svc = stats({}, fakeServices({ presets: [preset] }));
    expect(await svc.utmMovePreview({ link_id: id, utm_campaign: "winter" })).toEqual({
      link_id: id,
      clicks: 25,
      bot_clicks: 4,
      moves: [{ dimension: "campaign", from: "spring", to: "winter" }],
    });
    // A preset applies first; explicit fields override it; unchanged values are not moves.
    expect(
      (await svc.utmMovePreview({ link_id: id, utm_preset: "BLOG-threads", utm_campaign: "spring" })).moves,
    ).toEqual([{ dimension: "source", from: "line", to: "threads" }]);
    expect((await svc.utmMovePreview({ link_id: id })).moves).toEqual([]);
    expect((await svc.utmMovePreview({ link_id: id, utm_campaign: "Spring" })).moves).toEqual([]);
  });

  it("clears with null and rejects invalid results like an update", async () => {
    const id = await insertLink({ utm_source: "line", utm_medium: "social", utm_campaign: "spring", utm_term: "t" });
    const svc = stats({}, fakeServices({}));
    expect((await svc.utmMovePreview({ link_id: id, utm_term: null })).moves).toEqual([]);
    // Clearing a required field is invalid while another field stays set.
    await expect(svc.utmMovePreview({ link_id: id, utm_campaign: null })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(svc.utmMovePreview({ link_id: id, utm_source: "bad value!" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(svc.utmMovePreview({ link_id: id, utm_preset: "missing" })).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("moves a link out of every group when all UTM is cleared", async () => {
    const id = await insertLink({ utm_source: "line", utm_medium: "social", utm_campaign: "spring" });
    const svc = stats({}, fakeServices({ settings: DEFAULT_SETTINGS }));
    const preview = await svc.utmMovePreview({ link_id: id, utm_source: null, utm_medium: null, utm_campaign: null });
    expect(preview.moves.map((m) => [m.dimension, m.from, m.to])).toEqual([
      ["campaign", "spring", null],
      ["source", "line", null],
      ["medium", "social", null],
    ]);
  });

  it("404s for an unknown link and 409s for a deleted one", async () => {
    const gone = await insertLink({ deleted: true, utm_source: "a", utm_medium: "b", utm_campaign: "c" });
    await expect(stats().utmMovePreview({ link_id: 999 })).rejects.toMatchObject({ code: "not_found" });
    await expect(stats().utmMovePreview({ link_id: gone })).rejects.toMatchObject({ code: "link_deleted" });
    await expect(stats().utmMovePreview({ link_id: 1, extra: 1 } as never)).rejects.toMatchObject({
      code: "invalid_input",
    });
  });
});

describe("breakdowns (Analytics Engine)", () => {
  const rows = (items: [string, number][], total: number) => (sql: string) =>
    sql.includes("GROUP BY dim") ? items.map(([dim, n]) => ({ dim, n: String(n) })) : [{ n: String(total) }];

  it("returns items, total and other, filtering one link by its index text", async () => {
    const ae = fakeAe(
      [],
      rows(
        [
          ["TW", 50],
          ["JP", 30],
          ["", 5],
        ],
        100,
      ),
    );
    const result = await stats({ fetch: ae.fetch }).breakdown({ dimension: "country", link_id: 42, period: "7d" });
    expect(result).toEqual({
      range: { from: daysAgo(6), to: today },
      clamped: false,
      dimension: "country",
      link_id: 42,
      total: 100,
      items: [
        { key: "TW", count: 50 },
        { key: "JP", count: 30 },
        { key: "", count: 5 },
      ],
      other: 15,
    });
    expect(ae.queries).toHaveLength(2);
    for (const sql of ae.queries) {
      expect(sql).toContain("index1 = '42'");
      expect(sql).not.toContain("double1");
      expect(sql).toContain("double2 = 0");
      expect(sql).toContain("timestamp >= toDateTime('2026-11-30 00:00:00')");
      expect(sql).toContain("timestamp < toDateTime('2026-12-07 00:00:00')");
    }
    expect(ae.queries[0]).toContain("LIMIT 10");
  });

  it("honours limit, bots and the bot dimension", async () => {
    const ae = fakeAe(
      [],
      rows(
        [
          ["human", 9],
          ["bot", 1],
        ],
        10,
      ),
    );
    const result = await stats({ fetch: ae.fetch }).breakdown({ dimension: "bot", limit: 2, bots: "only" });
    expect(result.items).toEqual([
      { key: "human", count: 9 },
      { key: "bot", count: 1 },
    ]);
    expect(result.other).toBe(0);
    expect(ae.queries[0]).toContain("LIMIT 2");
    expect(ae.queries[0]).not.toContain("double2 = 1 AND");
    const only = fakeAe([], rows([], 0));
    await stats({ fetch: only.fetch }).breakdown({ dimension: "browser", bots: "only" });
    expect(only.queries[0]).toContain("AND double2 = 1");
    const incl = fakeAe([], rows([], 0));
    await stats({ fetch: incl.fetch }).breakdown({ dimension: "os", bots: "include" });
    expect(incl.queries[0]).not.toContain("double2");
  });

  it("is zero, not NaN, with no data", async () => {
    const ae = fakeAe([], () => []);
    const result = await stats({ fetch: ae.fetch }).breakdown({ dimension: "device" });
    expect(result).toMatchObject({ total: 0, items: [], other: 0, clamped: false });
  });

  it("cuts a range reaching past retention to the last 90 days and says so", async () => {
    const ae = fakeAe([], rows([["TW", 1]], 1));
    const result = await stats({ fetch: ae.fetch }).breakdown({ dimension: "country", period: "all" });
    expect(result.clamped).toBe(false); // no data in D1: all means today only
    const id = await insertLink();
    await insertDaily(id, daysAgo(200), 1, 0, "import");
    const clamped = await stats({ fetch: ae.fetch }).breakdown({ dimension: "country", period: "all" });
    expect(clamped.clamped).toBe(true);
    expect(clamped.range).toEqual({ from: daysAgo(89), to: today });
    const outside = await stats({ fetch: ae.fetch }).breakdown({
      dimension: "country",
      from: daysAgo(200),
      to: daysAgo(150),
    });
    expect(outside).toMatchObject({ clamped: true, total: 0, items: [] });
    const queriesBefore = ae.queries.length;
    await stats({ fetch: ae.fetch }).breakdown({ dimension: "country", from: daysAgo(200), to: daysAgo(150) });
    expect(ae.queries.length).toBe(queriesBefore);
  });

  it("maps Analytics Engine failures to analytics_unavailable", async () => {
    const denied = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(stats({ fetch: denied }).breakdown({ dimension: "country" })).rejects.toMatchObject({
      code: "analytics_unavailable",
      status: 502,
    });
    await expect(
      stats({ env: { AE_SQL_TOKEN: "" }, fetch: fakeAe([]).fetch }).breakdown({ dimension: "country" }),
    ).rejects.toMatchObject({
      code: "analytics_unavailable",
    });
  });

  it("validates its input before any query", async () => {
    const ae = fakeAe([]);
    const svc = stats({ fetch: ae.fetch });
    await expect(svc.breakdown({ dimension: "blob1; DROP" as "country" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(
      svc.breakdown({ dimension: "country", link_id: "1' OR '1'='1" as unknown as number }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(svc.breakdown({ dimension: "country", bots: "x" as "only" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(svc.breakdown({ dimension: "country", limit: 51 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(svc.breakdown({ dimension: "country", from: "2026-12-06' --" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(ae.queries).toHaveLength(0);
  });

  it("rejects an injected dataset name from the environment", async () => {
    const ae = fakeAe([]);
    await expect(
      stats({ env: { AE_DATASET: "events; DROP TABLE x" }, fetch: ae.fetch }).breakdown({ dimension: "country" }),
    ).rejects.toBeInstanceOf(RangeError);
    expect(ae.queries).toHaveLength(0);
  });
});

describe("mount traffic and status", () => {
  it("returns clicks and misses per mount for the last 7 days, zeros for quiet mounts", async () => {
    const ae = fakeAe([], () => [
      { host: "example.com", kind: "click", n: "10" },
      { host: "example.com", kind: "miss", n: "3" },
      { host: "other.example", kind: "click", n: "99" },
    ]);
    const traffic = await stats({ fetch: ae.fetch }).mountTraffic();
    expect(traffic).toEqual([
      { host: "example.com", clicks: 10, misses: 3 },
      { host: "shop.example", clicks: 0, misses: 0 },
    ]);
    expect(ae.queries[0]).toContain("timestamp >= toDateTime('2026-11-29 08:30:00')");
  });

  it("probes the SQL API and never throws", async () => {
    const ok = await stats({ fetch: fakeAe([], () => [{ ok: 1 }]).fetch }).analyticsStatus();
    expect(ok).toEqual({ ok: true, checked_at: "2026-12-06T08:30:00.000Z", error: null });
    const denied = (async () => new Response("no", { status: 403 })) as unknown as typeof fetch;
    const bad = await stats({ fetch: denied }).analyticsStatus();
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("403");
    expect(JSON.stringify(bad)).not.toContain("test-read-token");
    const down = await stats({ env: { AE_SQL_TOKEN: "" }, fetch: denied }).analyticsStatus();
    expect(down.ok).toBe(false);
  });
});

describe("CSV exports", () => {
  it("exports every page of the links list with the contract columns and the formula guard", async () => {
    const calls: Record<string, unknown>[] = [];
    const services = fakeServices({
      links: (query) => {
        calls.push(query);
        if (!query.cursor) {
          return {
            items: [
              fakeLink({
                short_url: "https://example.com/go/abc",
                target_url: "https://example.com/a,b",
                utm_campaign: "=HYPERLINK(1)",
                tags: ["x", "y"],
                stats: { clicks: 3, bot_clicks: 1 },
              }),
            ],
            next_cursor: "c1",
          };
        }
        return {
          items: [
            fakeLink({
              id: 2,
              status: "disabled",
              external_ref: "@ref",
              expires_at: "2026-12-31T00:00:00.000Z",
              deleted_at: "2026-11-02T00:00:00.000Z",
            }),
          ],
          next_cursor: null,
        };
      },
    });
    const csv = await stats({}, services).exportLinksCsv({ status: "active", q: "x", limit: 5 });
    const lines = csv.split("\r\n");
    expect(lines[0]).toBe(
      "short_url,target_url,final_url,utm_source,utm_medium,utm_campaign,utm_term,utm_content,status,expires_at,redirect_code,external_ref,tags,clicks,bot_clicks,created_by,created_at",
    );
    expect(lines[1]).toBe(
      'https://example.com/go/abc,"https://example.com/a,b",https://example.com/x,,,\'=HYPERLINK(1),,,active,,302,,x;y,3,1,user:a@example.com,2026-11-01T00:00:00.000Z',
    );
    expect(lines[2]).toContain(",deleted,2026-12-31T00:00:00.000Z,302,'@ref,");
    expect(lines[3]).toBe("");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ status: "active", q: "x", limit: 100 });
    expect(calls[1]).toMatchObject({ cursor: "c1", limit: 100 });
  });

  it("refuses an export larger than the cap", async () => {
    const page = { items: Array.from({ length: 100 }, () => fakeLink({})), next_cursor: "more" };
    await expect(stats({}, fakeServices({ links: () => page })).exportLinksCsv({})).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("exports the campaign report with the contract columns", async () => {
    const a = await insertLink({ utm_source: "threads", utm_medium: "social", utm_campaign: "=cmd" });
    const b = await insertLink({ utm_source: "x", utm_medium: "social" });
    await insertDaily(a, today, 4, 1);
    await insertDaily(b, daysAgo(2), 2);
    const csv = await stats().exportCampaignsCsv({ period: "7d" });
    expect(csv.split("\r\n")).toEqual([
      "key,source_medium,links,clicks,bot_clicks,last_click_day",
      `'=cmd,threads / social,1,4,1,${today}`,
      `,x / social,1,2,0,${daysAgo(2)}`,
      "",
    ]);
  });
});
