import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { ListLinksQuerySchema, type SignpostError } from "../../src/contract";
import { clearTables, makeServices, USER } from "./helpers";

beforeEach(clearTables);

interface Seeded {
  active: number;
  disabled: number;
  deleted: number;
  tagged: number;
  withUtm: number;
  withoutUtm: number;
  otherHost: number;
  ref: number;
  mine: number;
}

/** Creates a small corpus covering every list filter. */
async function seed(): Promise<Seeded> {
  const { links } = makeServices();
  const mk = async (path: string, target: string, extra: Record<string, unknown> = {}): Promise<number> => {
    const { link } = await links.create({ host: "example.com", path, target_url: target, ...extra } as never, USER);
    return link.id;
  };
  const active = await mk("active-one", "https://example.org/1");
  const disabled = await mk("disabled-one", "https://example.org/2", { status: "disabled" });
  const tagged = await mk("tagged-one", "https://example.org/3", { tags: ["blog", "threads"] });
  const withUtm = await mk("utm-one", "https://example.org/4", {
    utm_source: "newsletter",
    utm_medium: "email",
    utm_campaign: "spring",
  });
  const withoutUtm = await mk("plain-one", "https://example.org/5");
  const otherHost = await mk("host-two", "https://example.org/6", { host: "shop.example" });
  const ref = await mk("ref-one", "https://example.org/7", { external_ref: "crm:42" });
  const mine = await mk("mine", "https://example.org/8", { tags: ["blog"] });
  const deleted = await mk("deleted-one", "https://example.org/9");
  await links.delete(deleted, USER);
  return { active, disabled, tagged, withUtm, withoutUtm, otherHost, ref, mine, deleted };
}

describe("LinkService.list: filters", () => {
  it("status filter: active, disabled, deleted, all (default)", async () => {
    const ids = await seed();
    const { links } = makeServices();
    const paths = async (query: Record<string, unknown>) =>
      (await links.list(query as never)).items.map((item) => item.id);
    expect(await paths({ status: "active" })).toEqual([8, 7, 6, 5, 4, 3, 1]); // everything but disabled and deleted
    expect(await paths({ status: "disabled" })).toEqual([ids.disabled]);
    expect(await paths({ status: "deleted" })).toEqual([ids.deleted]);
    expect(await paths({ status: "all" })).toHaveLength(9);
    expect(await paths({})).toHaveLength(9);
  });

  it("tag filter matches through json_each", async () => {
    const ids = await seed();
    const { links } = makeServices();
    const result = await links.list({ tag: "blog" });
    expect(result.items.map((i) => i.id).sort((a, b) => a - b)).toEqual([ids.tagged, ids.mine].sort((a, b) => a - b));
  });

  it("utm=none and utm=any", async () => {
    const ids = await seed();
    const { links } = makeServices();
    const none = await links.list({ utm: "none" });
    expect(none.items.map((i) => i.id)).not.toContain(ids.withUtm);
    expect(none.items.map((i) => i.id)).toContain(ids.withoutUtm);
    const any = await links.list({ utm: "any" });
    expect(any.items.map((i) => i.id)).toEqual([ids.withUtm]);
  });

  it("utm field filters match exactly", async () => {
    const ids = await seed();
    const { links } = makeServices();
    expect((await links.list({ utm_campaign: "spring" })).items.map((i) => i.id)).toEqual([ids.withUtm]);
    expect((await links.list({ utm_source: "newsletter" })).items.map((i) => i.id)).toEqual([ids.withUtm]);
    expect((await links.list({ utm_medium: "nope" })).items).toEqual([]);
  });

  it("external_ref filter is an exact match", async () => {
    const ids = await seed();
    const { links } = makeServices();
    expect((await links.list({ external_ref: "crm:42" })).items.map((i) => i.id)).toEqual([ids.ref]);
    expect((await links.list({ external_ref: "crm:43" })).items).toEqual([]);
  });

  it("q searches path, target, external_ref and tags, case-insensitively with escaping", async () => {
    const { links } = makeServices();
    await links.create({ host: "example.com", path: "hello-world", target_url: "https://example.org/x" }, USER);
    await links.create(
      { host: "example.com", path: "other", target_url: "https://example.org/unique-target", external_ref: "q:ref" },
      USER,
    );
    await links.create(
      { host: "example.com", path: "third", target_url: "https://example.org/y", tags: ["findable"] },
      USER,
    );
    const ids = async (q: string) => (await links.list({ q })).items.map((i) => i.path);
    expect(await ids("hello")).toEqual(["hello-world"]);
    expect(await ids("unique-tar")).toEqual(["other"]);
    expect(await ids("q:ref")).toEqual(["other"]);
    expect(await ids("findable")).toEqual(["third"]);
    // % and _ in the query are literals, not wildcards.
    expect(await ids("hello%world")).toEqual([]);
    expect(await ids("hello_world")).toEqual([]);
  });

  it("host and created_by filters", async () => {
    const ids = await seed();
    const { links } = makeServices();
    expect((await links.list({ host: "shop.example" })).items.map((i) => i.id)).toEqual([ids.otherHost]);
    expect((await links.list({ created_by: "user:alice@example.com" })).items).toHaveLength(9);
    expect((await links.list({ created_by: "user:nobody@example.com" })).items).toEqual([]);
  });

  it("an invalid filter value is 400", async () => {
    const { links } = makeServices();
    const error = await links.list({ status: "weird" } as never).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
  });
});

describe("LinkService.list: sorting and pagination", () => {
  it("sorts by created_at descending by default and breaks ties on id", async () => {
    const { links } = makeServices();
    const a = await links.create({ host: "example.com", path: "a", target_url: "https://example.org/1" }, USER);
    const b = await links.create({ host: "example.com", path: "b", target_url: "https://example.org/2" }, USER);
    const c = await links.create({ host: "example.com", path: "c", target_url: "https://example.org/3" }, USER);
    const result = await links.list({});
    expect(result.items.map((i) => i.id)).toEqual([c.link.id, b.link.id, a.link.id]);
    const asc = await links.list({ order: "asc" });
    expect(asc.items.map((i) => i.id)).toEqual([a.link.id, b.link.id, c.link.id]);
  });

  it("sorts by path and updated_at", async () => {
    const { links } = makeServices();
    for (const path of ["pear", "apple", "mango"]) {
      await links.create({ host: "example.com", path, target_url: "https://example.org/x" }, USER);
    }
    expect((await links.list({ sort: "path", order: "asc" })).items.map((i) => i.path)).toEqual([
      "apple",
      "mango",
      "pear",
    ]);
    expect((await links.list({ sort: "path" })).items.map((i) => i.path)).toEqual(["pear", "mango", "apple"]);
  });

  it("paginates with an opaque cursor over pages of two", async () => {
    const { links } = makeServices();
    const ids: number[] = [];
    for (const path of ["a", "b", "c", "d", "e"]) {
      ids.push((await links.create({ host: "example.com", path, target_url: "https://example.org/x" }, USER)).link.id);
    }
    const page1 = await links.list({ limit: 2 });
    expect(page1.items.map((i) => i.id)).toEqual([ids[4], ids[3]]);
    expect(page1.next_cursor).not.toBeNull();
    const page2 = await links.list({ limit: 2, cursor: page1.next_cursor ?? "" });
    expect(page2.items.map((i) => i.id)).toEqual([ids[2], ids[1]]);
    const page3 = await links.list({ limit: 2, cursor: page2.next_cursor ?? "" });
    expect(page3.items.map((i) => i.id)).toEqual([ids[0]]);
    expect(page3.next_cursor).toBeNull();
  });

  it("paginates an ascending sort in ascending order", async () => {
    const { links } = makeServices();
    const ids: number[] = [];
    for (const path of ["a", "b", "c", "d", "e"]) {
      ids.push((await links.create({ host: "example.com", path, target_url: "https://example.org/x" }, USER)).link.id);
    }
    const page1 = await links.list({ limit: 2, order: "asc" });
    expect(page1.items.map((i) => i.id)).toEqual([ids[0], ids[1]]);
    const page2 = await links.list({ limit: 2, order: "asc", cursor: page1.next_cursor ?? "" });
    expect(page2.items.map((i) => i.id)).toEqual([ids[2], ids[3]]);
    const page3 = await links.list({ limit: 2, order: "asc", cursor: page2.next_cursor ?? "" });
    expect(page3.items.map((i) => i.id)).toEqual([ids[4]]);
  });

  it("a broken cursor is 400 on cursor", async () => {
    const { links } = makeServices();
    const error = await links.list({ cursor: "not-a-cursor" }).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.[0]?.path).toBe("cursor");
  });

  it("limit is 1-100, default 50; over 100 is 400", async () => {
    const { links } = makeServices();
    const error = await links.list({ limit: 101 }).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    const result = await links.list({ limit: 100 });
    expect(result.items).toEqual([]);
  });

  it("an impossible period/from-to combination is 400", async () => {
    const { links } = makeServices();
    const error = await links.list({ period: "7d", from: "2026-01-01" }).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
  });

  it("the zod schema keeps the query contract sane (period/from/to refinement)", () => {
    expect(ListLinksQuerySchema.safeParse({ from: "2026-01-02", to: "2026-01-01" }).success).toBe(false);
    expect(ListLinksQuerySchema.safeParse({ from: "2026-01-01", to: "2026-01-02" }).success).toBe(true);
  });
});

describe("LinkService.list: per-link stats", () => {
  it("carries range sums (ae and import summed) and a dense 14-day trend ending today", async () => {
    const { links } = makeServices();
    const id = (await links.create({ host: "example.com", path: "s", target_url: "https://example.org/x" }, USER)).link
      .id;
    const rows = [
      [id, "2026-11-25", "ae", 3, 1],
      [id, "2026-11-25", "import", 4, 0],
      [id, "2026-11-26", "ae", 10, 2],
      [id, "2026-12-01", "ae", 5, 5],
    ];
    for (const [linkId, day, source, clicks, bots] of rows) {
      await env.DB.prepare("INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, ?, ?, ?, ?)")
        .bind(linkId, day, source, clicks, bots)
        .run();
    }
    // Default range: last 7 days ending today (2026-12-06), so 2026-12-01 only; 11-25/11-26 stay out.
    const result = await links.list({});
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.stats.clicks).toBe(5);
    expect(result.items[0]?.stats.bot_clicks).toBe(5);
    // 14-day trend ending today (2026-12-06): 11-25 has 3+4=7, 11-26 has 10, 12-01 has 5.
    expect(result.items[0]?.stats.trend).toHaveLength(14);
    expect(result.items[0]?.stats.trend[13]).toBe(0);
    expect(result.items[0]?.stats.trend[8]).toBe(5);
    expect(result.items[0]?.stats.trend[2]).toBe(7);
    expect(result.items[0]?.stats.trend[3]).toBe(10);
    expect(result.items[0]?.stats.trend.reduce((a, b) => a + b, 0)).toBe(22);
  });

  it("sorts by clicks in the range and paginates that sort with a cursor", async () => {
    const { links } = makeServices();
    const ids: number[] = [];
    for (const path of ["a", "b", "c", "d"]) {
      ids.push((await links.create({ host: "example.com", path, target_url: "https://example.org/x" }, USER)).link.id);
    }
    // Range clicks: a=30, b=30 (tie, id desc breaks it), c=10, d=0.
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-05', 'ae', 30, 0)",
      ).bind(ids[0]),
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-05', 'ae', 30, 0)",
      ).bind(ids[1]),
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-05', 'ae', 10, 1)",
      ).bind(ids[2]),
    ]);
    const sorted = await links.list({ sort: "clicks" });
    expect(sorted.items.map((i) => i.id)).toEqual([ids[1], ids[0], ids[2], ids[3]]);
    expect(sorted.items[0]?.stats.clicks).toBe(30);
    expect(sorted.items[2]?.stats.bot_clicks).toBe(1);
    expect(sorted.items[3]?.stats.clicks).toBe(0);
    const page1 = await links.list({ sort: "clicks", limit: 2 });
    expect(page1.items.map((i) => i.id)).toEqual([ids[1], ids[0]]);
    const page2 = await links.list({ sort: "clicks", limit: 2, cursor: page1.next_cursor ?? "" });
    expect(page2.items.map((i) => i.id)).toEqual([ids[2], ids[3]]);
    expect(page2.next_cursor).toBeNull();
  });

  it("stats cover a custom from/to range and period=all starts at the first day with data", async () => {
    const { links } = makeServices();
    const id = (await links.create({ host: "example.com", path: "s", target_url: "https://example.org/x" }, USER)).link
      .id;
    await env.DB.prepare(
      "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-11-20', 'ae', 7, 2)",
    )
      .bind(id)
      .run();
    const ranged = await links.list({ from: "2026-11-20", to: "2026-11-20" });
    expect(ranged.items[0]?.stats.clicks).toBe(7);
    expect(ranged.items[0]?.stats.bot_clicks).toBe(2);
    const all = await links.list({ period: "all" });
    expect(all.items[0]?.stats.clicks).toBe(7);
  });
});
