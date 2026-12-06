import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { LINK_DAILY_PARAMS_PER_ROW, LINK_DAILY_ROWS_PER_STATEMENT } from "../src/contract";

const NOW = "2026-12-06T08:00:00.000Z";

async function insertLink(over: Record<string, unknown> = {}) {
  const row = {
    host: "example.com",
    path: "abc",
    target_url: "https://example.com/x",
    external_ref: null,
    created_by: "user:a@example.com",
    updated_by: "user:a@example.com",
    created_at: NOW,
    updated_at: NOW,
    ...over,
  };
  const result = await env.DB.prepare(
    "INSERT INTO links (host, path, target_url, external_ref, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
  )
    .bind(
      row.host,
      row.path,
      row.target_url,
      row.external_ref,
      row.created_by,
      row.updated_by,
      row.created_at,
      row.updated_at,
    )
    .first<{ id: number }>();
  return result?.id as number;
}

async function rejects(promise: Promise<unknown>, message: RegExp) {
  await expect(promise).rejects.toThrow(message);
}

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM link_daily"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM utm_presets"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare("DELETE FROM rollup_runs"),
  ]);
});

describe("migration 0001", () => {
  it("rejects a duplicate (host, path)", async () => {
    await insertLink();
    await rejects(insertLink(), /UNIQUE constraint failed: links\.host, links\.path/);
    // Same path on another host is fine.
    await insertLink({ host: "shop.example" });
  });

  it("keeps the path reserved after a soft delete", async () => {
    const id = await insertLink();
    await env.DB.prepare("UPDATE links SET deleted_at = ? WHERE id = ?").bind(NOW, id).run();
    await rejects(insertLink(), /UNIQUE constraint failed: links\.host, links\.path/);
  });

  it("rejects a duplicate external_ref but allows many nulls", async () => {
    await insertLink({ path: "a", external_ref: "blog:x:threads" });
    await rejects(
      insertLink({ path: "b", external_ref: "blog:x:threads" }),
      /UNIQUE constraint failed: links\.external_ref/,
    );
    await insertLink({ path: "c" });
    await insertLink({ path: "d" });
  });

  it("enforces column checks", async () => {
    const id = await insertLink();
    await rejects(
      env.DB.prepare("UPDATE links SET status = 'gone' WHERE id = ?").bind(id).run(),
      /CHECK constraint failed/,
    );
    await rejects(
      env.DB.prepare("UPDATE links SET redirect_code = 200 WHERE id = ?").bind(id).run(),
      /CHECK constraint failed/,
    );
    await rejects(
      env.DB.prepare("UPDATE links SET tags = 'nope' WHERE id = ?").bind(id).run(),
      /CHECK constraint failed/,
    );
    await rejects(
      env.DB.prepare("UPDATE links SET tags = '{}' WHERE id = ?").bind(id).run(),
      /CHECK constraint failed/,
    );
  });

  it("rejects a duplicate preset name, ignoring ASCII case", async () => {
    const insert = (name: string) =>
      env.DB.prepare(
        "INSERT INTO utm_presets (name, created_by, updated_by, created_at, updated_at) VALUES (?, 'user:a', 'user:a', ?, ?)",
      )
        .bind(name, NOW, NOW)
        .run();
    await insert("blog-x");
    await rejects(insert("blog-x"), /UNIQUE constraint failed: utm_presets\.name/);
    await rejects(insert("Blog-X"), /UNIQUE constraint failed: utm_presets\.name/);
    const found = await env.DB.prepare("SELECT name FROM utm_presets WHERE name = ?").bind("BLOG-X").first();
    expect(found).toEqual({ name: "blog-x" });
  });

  it("link_daily: primary key, sources and foreign key", async () => {
    const id = await insertLink();
    const insert = (linkId: number, day: string, source: string) =>
      env.DB.prepare("INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, ?, ?, 1, 0)")
        .bind(linkId, day, source)
        .run();
    await insert(id, "2026-12-05", "ae");
    await insert(id, "2026-12-05", "import"); // another source, same day: allowed
    await rejects(insert(id, "2026-12-05", "ae"), /UNIQUE constraint failed: link_daily/);
    await rejects(insert(id, "2026-12-05", "other"), /CHECK constraint failed/);
    await rejects(insert(id, "12/05/2026", "ae"), /CHECK constraint failed/);
    await rejects(insert(id + 999, "2026-12-05", "ae"), /FOREIGN KEY constraint failed/);
  });

  it("link_daily: batched upsert stays under the bind limit and is idempotent", async () => {
    expect(LINK_DAILY_ROWS_PER_STATEMENT * LINK_DAILY_PARAMS_PER_ROW).toBeLessThanOrEqual(100);
    const id = await insertLink();
    const rows = Array.from({ length: LINK_DAILY_ROWS_PER_STATEMENT }, (_, i) => ({
      day: `2026-11-${String(i + 1).padStart(2, "0")}`,
      clicks: i + 1,
      bots: i % 3,
    }));
    const statement = () =>
      env.DB.prepare(
        `INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES ${rows.map(() => "(?, ?, 'ae', ?, ?)").join(", ")}
         ON CONFLICT (link_id, day, source) DO UPDATE SET clicks = excluded.clicks, bot_clicks = excluded.bot_clicks`,
      ).bind(...rows.flatMap((r) => [id, r.day, r.clicks, r.bots]));
    await env.DB.batch([statement()]);
    await env.DB.batch([statement()]); // rerun: same table
    const sum = await env.DB.prepare("SELECT COUNT(*) AS n, SUM(clicks) AS c FROM link_daily WHERE link_id = ?")
      .bind(id)
      .first();
    expect(sum).toEqual({ n: rows.length, c: rows.reduce((a, r) => a + r.clicks, 0) });
  });

  it("an id list passed as one JSON parameter works with IN (json_each)", async () => {
    const a = await insertLink({ path: "a" });
    const b = await insertLink({ path: "b" });
    await insertLink({ path: "c" });
    await env.DB.prepare(
      "INSERT INTO link_daily (link_id, day, source, clicks) VALUES (?, '2026-12-01', 'ae', 5), (?, '2026-12-01', 'import', 7)",
    )
      .bind(a, b)
      .run();
    const { results } = await env.DB.prepare(
      "SELECT link_id, SUM(clicks) AS clicks FROM link_daily WHERE link_id IN (SELECT value FROM json_each(?)) GROUP BY link_id ORDER BY link_id",
    )
      .bind(JSON.stringify([a, b, 99999]))
      .all();
    expect(results).toEqual([
      { link_id: a, clicks: 5 },
      { link_id: b, clicks: 7 },
    ]);
  });

  it("the tag filter works through json_each", async () => {
    await insertLink({ path: "a" });
    await env.DB.prepare("UPDATE links SET tags = ? WHERE path = 'a'")
      .bind(JSON.stringify(["blog", "threads"]))
      .run();
    const hit = await env.DB.prepare(
      "SELECT path FROM links WHERE EXISTS (SELECT 1 FROM json_each(links.tags) WHERE value = ?)",
    )
      .bind("threads")
      .all();
    expect(hit.results).toEqual([{ path: "a" }]);
  });

  it("settings and rollup_runs accept their rows and reject bad values", async () => {
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('utm.lowercase', 'true', 'user:a', ?)",
    )
      .bind(NOW)
      .run();
    await rejects(
      env.DB.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('x', 'not json', 'user:a', ?)")
        .bind(NOW)
        .run(),
      /CHECK constraint failed/,
    );
    const run = (days: number) =>
      env.DB.prepare(
        "INSERT INTO rollup_runs (trigger, status, first_day, last_day, days, started_by, started_at) VALUES ('manual', 'running', '2026-12-05', '2026-12-06', ?, 'user:a', ?)",
      )
        .bind(days, NOW)
        .run();
    await run(2);
    await run(2); // runs are a log: no uniqueness
    await rejects(run(91), /CHECK constraint failed/);
  });
});
