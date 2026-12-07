import { env, SELF } from "cloudflare:test";
import { generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { type AccessKeySource, useAccessKeys } from "../../src/auth";
import type { Identity } from "../../src/contract";
import { createServices } from "../../src/services";
import {
  BREAKDOWN_SHARES,
  DEMO_KEY,
  DEMO_LINK,
  dailySeries,
  LINKS,
  MEDIA_NOW,
  PRESETS,
  WINDOW_DAYS,
  WINDOW_START,
} from "./seed";

/**
 * The workerd half of `pnpm media` (started by scripts/media/build.mjs, not part of `pnpm test`).
 *
 * It seeds a local D1 with invented data, then produces — with the Worker's own code —
 *   - the real HTML of the admin pages (through `SELF.fetch`, the way a browser would get them),
 *   - the real answer of the MCP `create_link` tool (a JSON-RPC call to `/mcp`, through the same handler a client hits).
 * The results are printed as `@@MEDIA <name> <base64>` lines for the Node side to pick up.
 *
 * Only Analytics Engine is stubbed: it is a Cloudflare service that does not exist locally, so its SQL API answers
 * come from `aeAnswer` below (the Worker's own query builders and parsers run unchanged).
 */

const ADMIN = "https://admin.example.com";
const ALICE: Identity = { kind: "user", id: "alice@example.com" };
const CI: Identity = { kind: "service", id: "release-bot.access" };

const emit = (name: string, text: string): void => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  console.log(`@@MEDIA ${name} ${btoa(binary)}`);
};

// ----- Analytics Engine stub ---------------------------------------------------------------------------------------

const TIMESTAMP = /toDateTime\('(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)'\)/g;

/** Human clicks of one link in `[start, end)` days, from the seeded D1 (what the breakdown shares apply to). */
async function humanClicks(linkId: number, startDay: string, endDay: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(clicks), 0) AS n FROM link_daily WHERE link_id = ? AND day >= ? AND day < ?",
  )
    .bind(linkId, startDay, endDay)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

async function aeAnswer(sql: string): Promise<Record<string, unknown>[]> {
  if (sql.startsWith("SELECT 1 AS ok")) return [{ ok: 1 }];
  const stamps = [...sql.matchAll(TIMESTAMP)].map((m) => m[1] as string);
  if (sql.includes("AS host")) {
    // Requests per mount over the last 7 days: the seeded human clicks plus bots, and a few misses.
    const rows = await env.DB.prepare(
      "SELECT l.host AS host, SUM(d.clicks + d.bot_clicks) AS n FROM link_daily d JOIN links l ON l.id = d.link_id WHERE d.day >= ? GROUP BY l.host",
    )
      .bind(stamps[0] ?? "")
      .all<{ host: string; n: number }>();
    return rows.results.flatMap((row) => [
      { host: row.host, kind: "click", n: String(row.n) },
      { host: row.host, kind: "miss", n: String(row.host === "shop.example" ? 212 : 64) },
    ]);
  }
  const link = /index1 = '(\d+)'/.exec(sql);
  const linkId = Number(link?.[1] ?? 0);
  const total = await humanClicks(linkId, stamps[0] ?? "", stamps[1] ?? "9999-12-31");
  if (!sql.includes("AS dim")) return [{ n: String(total) }];
  const dimension = (["country", "referrer", "device", "browser", "os"] as const).find((name) => {
    const column = { country: "blob4", referrer: "blob5", device: "blob6", browser: "blob7", os: "blob8" }[name];
    return sql.includes(`SELECT ${column} AS dim`);
  });
  const shares = dimension ? (BREAKDOWN_SHARES[dimension] ?? []) : [];
  return shares.map(([key, share]) => ({ dim: key, n: String(Math.round(total * share)) }));
}

function stubAnalyticsEngine(): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://api.cloudflare.com/client/v4/accounts/") || !url.endsWith("/analytics_engine/sql")) {
      return real(input, init);
    }
    const data = await aeAnswer(String(init?.body));
    return new Response(JSON.stringify({ meta: [], data, rows: data.length }), {
      headers: { "Content-Type": "application/json" },
    });
  });
}

// ----- The run ------------------------------------------------------------------------------------------------------

describe("media render", () => {
  it("seeds the demo data and renders the pages and the MCP answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    stubAnalyticsEngine();

    // Access: a locally generated key pair stands in for Cloudflare Access (no network).
    const pair = await generateKeyPair("RS256", { extractable: true });
    useAccessKeys(env.ACCESS_TEAM_DOMAIN, pair.publicKey as AccessKeySource);
    const token = (): Promise<string> =>
      new SignJWT({ email: ALICE.id })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuedAt()
        .setExpirationTime("10m")
        .setIssuer(`https://${env.ACCESS_TEAM_DOMAIN}`)
        .setAudience(env.ACCESS_AUD)
        .sign(pair.privateKey as CryptoKey);
    const adminFetch = async (path: string, init: RequestInit = {}): Promise<Response> =>
      SELF.fetch(`${ADMIN}${path}`, {
        ...init,
        headers: {
          Host: "admin.example.com",
          "Cf-Access-Jwt-Assertion": await token(),
          "Accept-Language": "en",
          ...(init.headers as Record<string, string> | undefined),
        },
      });

    const services = createServices(env);
    const clock = (iso: string) => vi.setSystemTime(new Date(iso));

    // ----- Links, in creation order (ids follow it) ----------------------------------------------------------------
    clock("2026-10-12T08:00:00.000Z");
    for (const preset of PRESETS) await services.presets.create(preset, ALICE);

    const ids = new Map<string, number>();
    const timeline: { at: string; run: () => Promise<void> }[] = LINKS.map((seed) => ({
      at: seed.created_at,
      run: async () => {
        const { link } = await services.links.create(
          {
            host: seed.host,
            path: seed.path,
            target_url: seed.target_url,
            ...(seed.utm_source ? { utm_source: seed.utm_source } : {}),
            ...(seed.utm_medium ? { utm_medium: seed.utm_medium } : {}),
            ...(seed.utm_campaign ? { utm_campaign: seed.utm_campaign } : {}),
            ...(seed.utm_content ? { utm_content: seed.utm_content } : {}),
            tags: seed.tags ?? [],
          },
          seed.by === "ci" ? CI : ALICE,
        );
        ids.set(seed.key, link.id);
      },
    }));

    // The agent's call: a real JSON-RPC `tools/call` to /mcp, answered by the Worker's MCP handler.
    let mcpRequest: unknown;
    let mcpResponse: unknown;
    timeline.push({
      at: DEMO_LINK.created_at,
      run: async () => {
        mcpRequest = {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "create_link", arguments: DEMO_LINK.input },
        };
        const response = await adminFetch("/mcp", {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
          body: JSON.stringify(mcpRequest),
        });
        expect(response.status).toBe(200);
        const body = await response.text();
        const frames = body
          .split("\n")
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice("data:".length).trim());
        mcpResponse = JSON.parse(frames.length > 0 ? (frames[frames.length - 1] as string) : body);
        const structured = (mcpResponse as { result: { structuredContent: { link: { id: number } } } }).result
          .structuredContent;
        ids.set(DEMO_KEY, structured.link.id);
      },
    });

    for (const step of timeline.sort((a, b) => a.at.localeCompare(b.at))) {
      clock(step.at);
      await step.run();
    }
    const demoId = ids.get(DEMO_KEY);
    expect(demoId).toBeGreaterThan(0);

    // ----- Click history: 30 days of daily counts, as the hourly rollup would have written them -------------------
    const dailyStatements = [
      ...LINKS.map((seed) => ({ key: seed.key, bots: seed.bots })),
      { key: DEMO_KEY, bots: DEMO_LINK.bots },
    ].flatMap(({ key, bots }) =>
      dailySeries(key, bots).map((point) =>
        env.DB.prepare(
          "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, ?, 'ae', ?, ?)",
        ).bind(ids.get(key), point.day, point.clicks, point.bot_clicks),
      ),
    );
    await env.DB.batch(dailyStatements);
    await env.DB.prepare(
      "INSERT INTO rollup_runs (trigger, status, first_day, last_day, days, rows_written, started_by, started_at, finished_at) VALUES ('cron', 'ok', '2026-12-04', '2026-12-06', 3, 21, 'system:cron', '2026-12-06T11:05:00.000Z', '2026-12-06T11:05:04.000Z')",
    ).run();

    // ----- Pages ----------------------------------------------------------------------------------------------------
    clock(MEDIA_NOW);
    const page = async (path: string): Promise<string> => {
      const response = await adminFetch(path);
      expect(response.status).toBe(200);
      return response.text();
    };
    emit("page-links", await page("/links"));
    emit("page-link", await page(`/links/${demoId}?period=30d`));
    emit("page-campaigns", await page("/campaigns?group=campaign&period=30d&key=spring-sale"));
    emit("page-settings", await page("/settings"));
    emit("ui.css", await (await adminFetch("/ui.css")).text());

    // ----- MCP transcript and the numbers the story refers to ---------------------------------------------------------
    const link = (mcpResponse as { result: { structuredContent: { link: Record<string, unknown> } } }).result
      .structuredContent.link;
    emit(
      "mcp",
      JSON.stringify({
        request: mcpRequest,
        response: mcpResponse,
        link,
        window: { start: WINDOW_START, days: WINDOW_DAYS, now: MEDIA_NOW },
      }),
    );
  });
});
