import { env } from "cloudflare:workers";
import {
  addDays,
  DEFAULT_SETTINGS,
  getMounts,
  type Identity,
  type Link,
  type ServiceDeps,
  type Services,
  startOfDay,
  type UtmPreset,
} from "../../src/contract";
import type { Env } from "../../src/env";

export const NOW = new Date("2026-12-06T08:30:00.000Z");
export const TOKEN = "test-read-token-do-not-log";
export const ACTOR: Identity = { kind: "user", id: "alice@example.com" };

export type TestEnv = Env;

/** The test Worker's bindings with the SQL token set, and optional overrides (for example another time zone). */
export function testEnv(over: Partial<Env> = {}): Env {
  return {
    DB: env.DB,
    EVENTS: env.EVENTS,
    ADMIN_HOST: env.ADMIN_HOST,
    MOUNTS: env.MOUNTS,
    REPORT_TZ: env.REPORT_TZ,
    ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
    ACCESS_AUD: env.ACCESS_AUD,
    AE_DATASET: env.AE_DATASET,
    CF_ACCOUNT_ID: env.CF_ACCOUNT_ID,
    AE_SQL_TOKEN: TOKEN,
    ...over,
  };
}

export function makeDeps(over: { env?: Partial<Env>; now?: Date; fetch?: typeof fetch } = {}): ServiceDeps {
  const e = testEnv(over.env);
  const now = over.now ?? NOW;
  return { env: e, mounts: getMounts(e), now: () => now, ...(over.fetch ? { fetch: over.fetch } : {}) };
}

export async function resetDb(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM link_daily"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM utm_presets"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare("DELETE FROM rollup_runs"),
  ]);
}

export interface LinkSeed {
  host?: string;
  path?: string;
  status?: "active" | "disabled";
  deleted?: boolean;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_term?: string | null;
  utm_content?: string | null;
  created_at?: string;
}

let counter = 0;

/** Inserts a link and returns its id. */
export async function insertLink(seed: LinkSeed = {}): Promise<number> {
  counter += 1;
  const row = await env.DB.prepare(
    "INSERT INTO links (host, path, target_url, status, utm_source, utm_medium, utm_campaign, utm_term, utm_content, created_by, updated_by, created_at, updated_at, deleted_at) VALUES (?, ?, 'https://example.com/x', ?, ?, ?, ?, ?, ?, 'user:a@example.com', 'user:a@example.com', ?, ?, ?) RETURNING id",
  )
    .bind(
      seed.host ?? "example.com",
      seed.path ?? `p${counter}`,
      seed.status ?? "active",
      seed.utm_source ?? null,
      seed.utm_medium ?? null,
      seed.utm_campaign ?? null,
      seed.utm_term ?? null,
      seed.utm_content ?? null,
      seed.created_at ?? "2026-11-01T00:00:00.000Z",
      seed.created_at ?? "2026-11-01T00:00:00.000Z",
      seed.deleted ? "2026-11-02T00:00:00.000Z" : null,
    )
    .first<{ id: number }>();
  return row?.id as number;
}

export async function insertDaily(
  linkId: number,
  day: string,
  clicks: number,
  botClicks = 0,
  source: "ae" | "import" = "ae",
): Promise<void> {
  await env.DB.prepare("INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, ?, ?, ?, ?)")
    .bind(linkId, day, source, clicks, botClicks)
    .run();
}

export async function allDaily(source?: "ae" | "import") {
  const stmt = source
    ? env.DB.prepare(
        "SELECT link_id, day, source, clicks, bot_clicks FROM link_daily WHERE source = ? ORDER BY day, link_id",
      ).bind(source)
    : env.DB.prepare("SELECT link_id, day, source, clicks, bot_clicks FROM link_daily ORDER BY day, link_id, source");
  return (await stmt.all<{ link_id: number; day: string; source: string; clicks: number; bot_clicks: number }>())
    .results;
}

// ----- A fake Analytics Engine SQL API ----------------------------------------------------------------------------

export interface FakeEvent {
  /** Event instant. */
  at: Date;
  /** Link id as text (`index1`). */
  link: string;
  bot?: boolean;
  /** `_sample_interval`; default 1. */
  weight?: number;
}

export interface FakeAe {
  fetch: typeof fetch;
  /** Every SQL text received, in order. */
  queries: string[];
  /** Every request received. */
  requests: { url: string; init: RequestInit | undefined }[];
}

const TS = /toDateTime\('(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)'\)/g;

/**
 * Answers the rollup query like Analytics Engine would: filters events by the `timestamp` bounds, groups them by
 * (bucket, link, bot), orders them, and honours `LIMIT` / `OFFSET`. Other queries get `others(sql)`.
 */
export function fakeAe(events: FakeEvent[], others: (sql: string) => Record<string, unknown>[] = () => []): FakeAe {
  const queries: string[] = [];
  const requests: FakeAe["requests"] = [];
  const handler = async (input: RequestInfo | URL, init?: RequestInit) => {
    const sql = String(init?.body);
    queries.push(sql);
    requests.push({ url: String(input), init });
    let data: Record<string, unknown>[];
    const interval = /INTERVAL '(\d+)' MINUTE/.exec(sql);
    if (sql.includes("AS bucket") && interval) {
      const width = Number(interval[1]) * 60;
      const [start, end] = [...sql.matchAll(TS)].map((m) => Date.parse(`${m[1]?.replace(" ", "T")}Z`) / 1000);
      const groups = new Map<string, { bucket: number; link: string; bot: number; n: number }>();
      for (const e of events) {
        const t = e.at.getTime() / 1000;
        if (start === undefined || end === undefined || t < start || t >= end) continue;
        const bucket = Math.floor(t / width) * width;
        const key = `${bucket}|${e.link}|${e.bot ? 1 : 0}`;
        const g = groups.get(key) ?? { bucket, link: e.link, bot: e.bot ? 1 : 0, n: 0 };
        g.n += e.weight ?? 1;
        groups.set(key, g);
      }
      const sorted = [...groups.values()].sort(
        (a, b) => a.bucket - b.bucket || (a.link < b.link ? -1 : a.link > b.link ? 1 : 0) || a.bot - b.bot,
      );
      const limit = Number(/LIMIT (\d+)/.exec(sql)?.[1] ?? sorted.length);
      const offset = Number(/OFFSET (\d+)/.exec(sql)?.[1] ?? 0);
      // The real API returns 64-bit sums as strings in the JSON format.
      data = sorted.slice(offset, offset + limit).map((g) => ({ ...g, n: String(g.n) }));
    } else {
      data = others(sql);
    }
    return new Response(JSON.stringify({ meta: [], data, rows: data.length }), {
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetch: handler as typeof fetch, queries, requests };
}

/** An instant `hours` after local midnight of `day` in `tz` (UTC unless given). */
export function at(day: string, hours: number, tz = "UTC", minutes = 0): Date {
  return new Date(startOfDay(day, tz).getTime() + (hours * 60 + minutes) * 60_000);
}

export const today = "2026-12-06";
export const daysAgo = (n: number) => addDays(today, -n);

// ----- Fake sibling services ---------------------------------------------------------------------------------------

export function fakeServices(over: {
  presets?: UtmPreset[];
  links?: (query: Record<string, unknown>) => { items: unknown[]; next_cursor: string | null };
  settings?: typeof DEFAULT_SETTINGS;
}): () => Services {
  const services = {
    settings: { get: async () => over.settings ?? DEFAULT_SETTINGS },
    presets: {
      findByName: async (name: string) =>
        over.presets?.find((p) => p.name.toLowerCase() === name.toLowerCase()) ?? null,
    },
    links: { list: async (query: Record<string, unknown>) => over.links?.(query) ?? { items: [], next_cursor: null } },
  } as unknown as Services;
  return () => services;
}

export function fakeLink(over: Partial<Link> & { stats?: { clicks: number; bot_clicks: number } }) {
  return {
    id: 1,
    host: "example.com",
    path: "abc",
    short_url: "https://example.com/go/abc",
    target_url: "https://example.com/x",
    final_url: "https://example.com/x",
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_term: null,
    utm_content: null,
    status: "active",
    expires_at: null,
    redirect_code: 302,
    external_ref: null,
    tags: [],
    version: 1,
    created_by: "user:a@example.com",
    updated_by: "user:a@example.com",
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    deleted_at: null,
    stats: { clicks: 0, bot_clicks: 0, trend: [] },
    ...over,
  };
}
