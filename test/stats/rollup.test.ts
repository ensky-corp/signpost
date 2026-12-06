import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { addDays, LINK_DAILY_ROWS_PER_STATEMENT, LINK_DAILY_STATEMENTS_PER_BATCH } from "../../src/contract";
import { createRollupService, ROLLUP_ABANDONED_AFTER_MS, ROLLUP_SAFE_DAYS_BACK } from "../../src/services/rollup";
import {
  ACTOR,
  allDaily,
  at,
  daysAgo,
  fakeAe,
  insertDaily,
  insertLink,
  makeDeps,
  NOW,
  resetDb,
  today,
} from "./helpers";

const noServices = () => {
  throw new Error("not used");
};

function service(over: Parameters<typeof makeDeps>[0] = {}) {
  return createRollupService(makeDeps(over), noServices);
}

beforeEach(resetDb);

describe("rollup window and upsert", () => {
  it("queries from local midnight two days back up to now, in one query, and writes ae rows", async () => {
    const a = await insertLink();
    const b = await insertLink();
    const ae = fakeAe([
      { at: at(daysAgo(1), 3), link: String(a) },
      { at: at(daysAgo(1), 4), link: String(a) },
      { at: at(daysAgo(1), 4), link: String(a), bot: true },
      { at: at(today, 1), link: String(a), weight: 5 },
      { at: at(today, 2), link: String(b) },
      // Before the window and after now: not read.
      { at: at(daysAgo(2), 23), link: String(a) },
      { at: new Date(NOW.getTime() + 60_000), link: String(a) },
    ]);
    const run = await service({ fetch: ae.fetch }).run({ days: 2, trigger: "manual" }, ACTOR);

    expect(run).toMatchObject({
      trigger: "manual",
      status: "ok",
      first_day: daysAgo(1),
      last_day: today,
      days: 2,
      rows_written: 3,
      error: null,
      started_by: "user:alice@example.com",
      started_at: NOW.toISOString(),
    });
    expect(run.finished_at).not.toBeNull();
    expect(ae.queries).toHaveLength(1);
    expect(ae.queries[0]).toContain("timestamp >= toDateTime('2026-12-05 00:00:00')");
    expect(ae.queries[0]).toContain("timestamp < toDateTime('2026-12-06 08:30:00')");
    expect(ae.requests[0]?.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/analytics_engine/sql`,
    );
    expect(await allDaily()).toEqual([
      { link_id: a, day: daysAgo(1), source: "ae", clicks: 2, bot_clicks: 1 },
      { link_id: a, day: today, source: "ae", clicks: 5, bot_clicks: 0 },
      { link_id: b, day: today, source: "ae", clicks: 1, bot_clicks: 0 },
    ]);
  });

  it("is idempotent: reruns give the same table and set rather than add", async () => {
    const a = await insertLink();
    const ae = fakeAe([
      { at: at(today, 1), link: String(a) },
      { at: at(today, 2), link: String(a) },
    ]);
    const svc = service({ fetch: ae.fetch });
    await svc.run({ days: 2, trigger: "cron" }, ACTOR);
    const first = await allDaily();
    await svc.run({ days: 2, trigger: "cron" }, ACTOR);
    await svc.run({ days: 2, trigger: "cron" }, ACTOR);
    expect(await allDaily()).toEqual(first);
    expect(first).toEqual([{ link_id: a, day: today, source: "ae", clicks: 2, bot_clicks: 0 }]);

    // New numbers for the same day replace the old ones.
    const more = fakeAe([{ at: at(today, 1), link: String(a), weight: 7 }]);
    await service({ fetch: more.fetch }).run({ days: 2, trigger: "cron" }, ACTOR);
    expect(await allDaily()).toEqual([{ link_id: a, day: today, source: "ae", clicks: 7, bot_clicks: 0 }]);
  });

  it("drops a day to zero when its events are gone, and touches nothing outside the window", async () => {
    const a = await insertLink();
    await insertDaily(a, today, 9, 2);
    await insertDaily(a, daysAgo(1), 4, 1);
    await insertDaily(a, daysAgo(5), 3, 0); // outside a two-day window
    const run = await service({ fetch: fakeAe([]).fetch }).run({ days: 2, trigger: "cron" }, ACTOR);
    expect(run.status).toBe("ok");
    expect(run.rows_written).toBe(2);
    expect(await allDaily()).toEqual([
      { link_id: a, day: daysAgo(5), source: "ae", clicks: 3, bot_clicks: 0 },
      { link_id: a, day: daysAgo(1), source: "ae", clicks: 0, bot_clicks: 0 },
      { link_id: a, day: today, source: "ae", clicks: 0, bot_clicks: 0 },
    ]);
  });

  it("never touches import rows", async () => {
    const a = await insertLink();
    await insertDaily(a, today, 100, 10, "import");
    await insertDaily(a, daysAgo(1), 50, 5, "import");
    const ae = fakeAe([{ at: at(today, 1), link: String(a) }]);
    await service({ fetch: ae.fetch }).run({ days: 2, trigger: "cron" }, ACTOR);
    await service({ fetch: fakeAe([]).fetch }).run({ days: 2, trigger: "cron" }, ACTOR);
    expect(await allDaily("import")).toEqual([
      { link_id: a, day: daysAgo(1), source: "import", clicks: 50, bot_clicks: 5 },
      { link_id: a, day: today, source: "import", clicks: 100, bot_clicks: 10 },
    ]);
  });

  it("skips events for unknown link ids and non-numeric index values", async () => {
    const a = await insertLink();
    const ae = fakeAe([
      { at: at(today, 1), link: String(a) },
      { at: at(today, 1), link: "99999" },
      { at: at(today, 1), link: "not-a-number" },
      { at: at(today, 1), link: "0" },
    ]);
    const run = await service({ fetch: ae.fetch }).run({ days: 1, trigger: "cron" }, ACTOR);
    expect(run.status).toBe("ok");
    expect(run.rows_written).toBe(1);
    expect(await allDaily()).toEqual([{ link_id: a, day: today, source: "ae", clicks: 1, bot_clicks: 0 }]);
  });

  it("counts a soft-deleted link's clicks too (its row still exists)", async () => {
    const a = await insertLink({ deleted: true });
    await service({ fetch: fakeAe([{ at: at(today, 1), link: String(a) }]).fetch }).run(
      { days: 1, trigger: "cron" },
      ACTOR,
    );
    expect(await allDaily()).toHaveLength(1);
  });
});

describe("rollup time zones", () => {
  it("cuts days in REPORT_TZ", async () => {
    const a = await insertLink();
    const tz = "Asia/Taipei"; // UTC+8: local midnight is 16:00 UTC
    // 2026-12-06T08:30Z is 16:30 local on 2026-12-06.
    const ae = fakeAe([
      { at: new Date("2026-12-05T15:59:00Z"), link: String(a) }, // 23:59 local on 12-05
      { at: new Date("2026-12-05T16:00:00Z"), link: String(a) }, // 00:00 local on 12-06
      { at: new Date("2026-12-06T07:00:00Z"), link: String(a) }, // 15:00 local on 12-06
    ]);
    await service({ env: { REPORT_TZ: tz }, fetch: ae.fetch }).run({ days: 2, trigger: "cron" }, ACTOR);
    expect(ae.queries[0]).toContain("timestamp >= toDateTime('2026-12-04 16:00:00')");
    expect(ae.queries[0]).toContain("INTERVAL '60' MINUTE");
    expect(await allDaily()).toEqual([
      { link_id: a, day: "2026-12-05", source: "ae", clicks: 1, bot_clicks: 0 },
      { link_id: a, day: "2026-12-06", source: "ae", clicks: 2, bot_clicks: 0 },
    ]);
  });

  it("uses 15-minute buckets for a zone with a half-hour offset", async () => {
    const a = await insertLink();
    const ae = fakeAe([
      { at: new Date("2026-12-05T18:29:00Z"), link: String(a) }, // 23:59 IST on 12-05
      { at: new Date("2026-12-05T18:30:00Z"), link: String(a) }, // 00:00 IST on 12-06
    ]);
    await service({ env: { REPORT_TZ: "Asia/Kolkata" }, fetch: ae.fetch }).run({ days: 2, trigger: "cron" }, ACTOR);
    expect(ae.queries[0]).toContain("INTERVAL '15' MINUTE");
    expect(await allDaily()).toEqual([
      { link_id: a, day: "2026-12-05", source: "ae", clicks: 1, bot_clicks: 0 },
      { link_id: a, day: "2026-12-06", source: "ae", clicks: 1, bot_clicks: 0 },
    ]);
  });
});

describe("rollup batching", () => {
  function countingDb() {
    const calls: number[] = [];
    const db = {
      prepare: (sql: string) => env.DB.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        calls.push(statements.length);
        return env.DB.batch(statements);
      },
    } as unknown as D1Database;
    return { db, calls };
  }

  async function links(n: number) {
    const ids: number[] = [];
    for (let i = 0; i < n; i++) ids.push(await insertLink());
    return ids;
  }

  it("writes more than 20 rows in 20-row statements", async () => {
    const [a] = await links(1);
    const events = Array.from({ length: 21 }, (_, i) => ({ at: at(daysAgo(i), 1), link: String(a) }));
    const { db, calls } = countingDb();
    const run = await service({ env: { DB: db }, fetch: fakeAe(events).fetch }).run(
      { days: 21, trigger: "manual" },
      ACTOR,
    );
    expect(run.rows_written).toBe(21);
    expect((await allDaily()).length).toBe(21);
    expect(calls).toEqual([Math.ceil(21 / LINK_DAILY_ROWS_PER_STATEMENT)]);
  });

  it("splits more than 1,000 rows into batches of 50 statements", async () => {
    const ids = await links(15);
    const days = 70;
    const events = ids.flatMap((id) =>
      Array.from({ length: days }, (_, i) => ({ at: at(daysAgo(i), 1), link: String(id), weight: i + 1 })),
    );
    const { db, calls } = countingDb();
    const run = await service({ env: { DB: db }, fetch: fakeAe(events).fetch }).run({ days, trigger: "manual" }, ACTOR);
    expect(run.status).toBe("ok");
    expect(run.rows_written).toBe(1050);
    expect((await allDaily()).length).toBe(1050);
    const statements = Math.ceil(1050 / LINK_DAILY_ROWS_PER_STATEMENT);
    expect(statements).toBeGreaterThan(LINK_DAILY_STATEMENTS_PER_BATCH);
    expect(calls).toEqual([LINK_DAILY_STATEMENTS_PER_BATCH, statements - LINK_DAILY_STATEMENTS_PER_BATCH]);
    // Spot check a value: weight is days-ago + 1.
    const row = await env.DB.prepare("SELECT clicks FROM link_daily WHERE link_id = ? AND day = ?")
      .bind(ids[3], daysAgo(10))
      .first<{ clicks: number }>();
    expect(row?.clicks).toBe(11);
  });

  it("reads a busy slice in pages", async () => {
    const [a] = await links(1);
    // 10,001 distinct links in one bucket: unknown ids are skipped, one real link is kept.
    const events = Array.from({ length: 10_001 }, (_, i) => ({ at: at(today, 1), link: String(i + 1000) }));
    events.push({ at: at(today, 1), link: String(a) });
    const ae = fakeAe(events);
    const run = await service({ fetch: ae.fetch }).run({ days: 1, trigger: "cron" }, ACTOR);
    expect(run.status).toBe("ok");
    expect(ae.queries).toHaveLength(2);
    expect(ae.queries[0]).toContain("LIMIT 10000 OFFSET 0");
    expect(ae.queries[1]).toContain("LIMIT 10000 OFFSET 10000");
    expect(run.rows_written).toBe(1);
    expect(await allDaily()).toEqual([{ link_id: a, day: today, source: "ae", clicks: 1, bot_clicks: 0 }]);
  });

  it("uses one query per 7 days for a 90-day run and leaves the oldest days alone", async () => {
    const [a] = await links(1);
    const oldest = daysAgo(89);
    await insertDaily(a as number, oldest, 8);
    const ae = fakeAe([
      { at: at(daysAgo(ROLLUP_SAFE_DAYS_BACK), 1), link: String(a) },
      { at: at(daysAgo(89), 1), link: String(a) },
    ]);
    const run = await service({ fetch: ae.fetch }).run({ days: 90, trigger: "manual" }, ACTOR);
    expect(run).toMatchObject({ status: "ok", days: 90, first_day: oldest, last_day: today });
    expect(ae.queries.length).toBeLessThanOrEqual(13);
    expect(ae.queries[0]).toContain(`timestamp >= toDateTime('${daysAgo(ROLLUP_SAFE_DAYS_BACK)} 00:00:00')`);
    const rows = await allDaily();
    expect(rows.find((r) => r.day === oldest)?.clicks).toBe(8);
    expect(rows.find((r) => r.day === daysAgo(ROLLUP_SAFE_DAYS_BACK))?.clicks).toBe(1);
    expect(addDays(today, -ROLLUP_SAFE_DAYS_BACK)).toBe(daysAgo(87));
  });
});

describe("rollup runs", () => {
  it("records a failed run instead of throwing, keeps the token out of it and leaves link_daily alone", async () => {
    const a = await insertLink();
    await insertDaily(a, today, 4);
    const failing = (async () => new Response("denied", { status: 403 })) as unknown as typeof fetch;
    const run = await service({ fetch: failing }).run({ days: 2, trigger: "manual" }, ACTOR);
    expect(run.status).toBe("error");
    expect(run.error).toContain("403");
    expect(run.rows_written).toBe(0);
    expect(run.finished_at).not.toBeNull();
    expect(JSON.stringify(run)).not.toContain("test-read-token");
    expect(await allDaily()).toEqual([{ link_id: a, day: today, source: "ae", clicks: 4, bot_clicks: 0 }]);
  });

  it("records an unexpected failure with a generic message", async () => {
    await insertLink();
    const broken = (async () => {
      throw new Error("secret detail");
    }) as unknown as typeof fetch;
    const run = await service({ fetch: broken }).run({ days: 1, trigger: "cron" }, ACTOR);
    // A network failure is analytics_unavailable; the raw error text is never stored.
    expect(run.status).toBe("error");
    expect(run.error).not.toContain("secret detail");
  });

  it("rejects days outside 1-90 and unknown triggers", async () => {
    const svc = service({ fetch: fakeAe([]).fetch });
    for (const days of [0, 91, 1.5, Number.NaN]) {
      await expect(svc.run({ days, trigger: "manual" }, ACTOR), String(days)).rejects.toMatchObject({
        code: "invalid_input",
      });
    }
    await expect(svc.run({ days: 2, trigger: "other" as "cron" }, ACTOR)).rejects.toMatchObject({
      code: "invalid_input",
    });
  });

  it("reports a running row older than 15 minutes as abandoned, and persists that on the next run", async () => {
    const old = new Date(NOW.getTime() - ROLLUP_ABANDONED_AFTER_MS - 60_000).toISOString();
    const recent = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const insert = (startedAt: string) =>
      env.DB.prepare(
        "INSERT INTO rollup_runs (trigger, status, first_day, last_day, days, started_by, started_at) VALUES ('cron', 'running', ?, ?, 2, 'service:cron', ?)",
      )
        .bind(daysAgo(1), today, startedAt)
        .run();
    await insert(old);
    await insert(recent);
    const svc = service({ fetch: fakeAe([]).fetch });
    const before = await svc.recentRuns();
    expect(before.map((r) => r.status)).toEqual(["running", "error"]);
    expect(before[1]?.error).toMatch(/abandoned/i);

    await svc.run({ days: 1, trigger: "cron" }, ACTOR);
    const stored = await env.DB.prepare("SELECT status FROM rollup_runs WHERE started_at = ?")
      .bind(old)
      .first<{ status: string }>();
    expect(stored?.status).toBe("error");
    const stillRunning = await env.DB.prepare("SELECT status FROM rollup_runs WHERE started_at = ?")
      .bind(recent)
      .first<{ status: string }>();
    expect(stillRunning?.status).toBe("running");
  });

  it("lists recent runs, newest first, and prunes runs older than 90 days", async () => {
    await env.DB.prepare(
      "INSERT INTO rollup_runs (trigger, status, first_day, last_day, days, started_by, started_at, finished_at) VALUES ('cron', 'ok', '2026-08-01', '2026-08-02', 2, 'service:cron', '2026-08-02T00:05:00.000Z', '2026-08-02T00:05:01.000Z')",
    ).run();
    const svc = service({ fetch: fakeAe([]).fetch });
    const first = await svc.run({ days: 1, trigger: "cron" }, ACTOR);
    const second = await svc.run({ days: 1, trigger: "manual" }, ACTOR);
    const runs = await svc.recentRuns();
    expect(runs.map((r) => r.id)).toEqual([second.id, first.id]);
    expect(await svc.recentRuns(1)).toHaveLength(1);
    await expect(svc.recentRuns(0)).rejects.toMatchObject({ code: "invalid_input" });
  });
});
