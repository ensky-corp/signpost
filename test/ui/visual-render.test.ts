import { env, SELF } from "cloudflare:test";
import { generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { type AccessKeySource, useAccessKeys } from "../../src/auth";
import { type Breakdown, getMounts, type Identity, type UtmMovePreview } from "../../src/contract";
import { createServices } from "../../src/services";
import { translator } from "../../src/ui/i18n";
import { type LinkPageData, renderLinkPage } from "../../src/ui/pages/link";

/**
 * Visual-check helper, NOT part of the normal suite: run with
 * `VISUAL=1 pnpm exec vitest run test/ui/visual-render.test.ts > render.log`
 * and a Node script splits the `===SHOT:<name>===` blocks into HTML files for screenshots.
 * Guarded by VISUAL so `pnpm test` skips it (it only prints; one assertion keeps vitest happy).
 */
const run = (env as unknown as { VISUAL?: string }).VISUAL === "1";

const ADMIN = "https://admin.example.com";

describe.skipIf(!run)("visual render", () => {
  it("renders the two pages in both languages for screenshots", async () => {
    const pair = await generateKeyPair("RS256", { extractable: true });
    const privateKey = pair.privateKey as CryptoKey;
    const publicKey = pair.publicKey as AccessKeySource;
    useAccessKeys(env.ACCESS_TEAM_DOMAIN, publicKey);

    const token = async (claims: JWTPayload = {}): Promise<string> =>
      new SignJWT({ email: "alice@example.com", ...claims })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuedAt()
        .setExpirationTime("10m")
        .setIssuer(`https://${env.ACCESS_TEAM_DOMAIN}`)
        .setAudience(env.ACCESS_AUD)
        .sign(privateKey);

    const page = async (path: string, lang: string): Promise<string> => {
      const response = await SELF.fetch(`${ADMIN}${path}`, {
        headers: { "Cf-Access-Jwt-Assertion": await token(), "Accept-Language": lang },
      });
      return response.text();
    };

    const emit = (name: string, html: string): void => {
      console.log(`===SHOT:${name}===`);
      console.log(`${html}`);
      console.log("===END===");
    };

    const insertDaily = (linkId: number, day: string, clicks: number, bots: number): Promise<unknown> =>
      env.DB.batch([
        env.DB.prepare(
          "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, ?, 'ae', ?, ?)",
        ).bind(linkId, day, clicks, bots),
      ]);

    // ----- Seed data shaped like the mockup's, on example hosts ------------------------------------
    const services = createServices(env, { now: () => new Date("2026-12-06T12:00:00.000Z") });
    const actor: Identity = { kind: "user", id: "alice@example.com" };
    const alpha = (
      await services.links.create(
        {
          host: "example.com",
          path: "alpha",
          target_url: "https://example.com/blog/alpha",
          utm_source: "threads",
          utm_medium: "social",
          utm_campaign: "spring-sale",
          utm_content: "spring-sale-01",
          tags: ["spring-sale", "threads"],
        },
        actor,
      )
    ).link;
    const march = (
      await services.links.create(
        {
          host: "example.com",
          path: "march",
          target_url: "https://example.com/blog/march",
          utm_source: "newsletter",
          utm_medium: "email",
          utm_campaign: "march-roundup",
          tags: ["newsletter"],
        },
        actor,
      )
    ).link;
    const github = (
      await services.links.create(
        { host: "example.com", path: "github", target_url: "https://example.org/signpost" },
        actor,
      )
    ).link;
    const quiet = (
      await services.links.create(
        { host: "example.com", path: "quiet", target_url: "https://example.org/quiet", status: "disabled" },
        actor,
      )
    ).link;
    await services.presets.create({ name: "newsletter", utm_source: "newsletter", utm_medium: "email" }, actor);

    for (let i = 0; i < 30; i++) {
      const date = new Date(Date.UTC(2026, 10, 7) + i * 86_400_000);
      const day = date.toISOString().slice(0, 10);
      // "march" has a full 30 days of traffic (the overview chart); "alpha" went live five days
      // ago (its own page shows a short series, like the mockup).
      const marchClicks = Math.round(120 + 70 * Math.sin(i / 3.5) + (i % 7 === 5 ? 60 : 0) + i * 2);
      await insertDaily(march.id, day, marchClicks, Math.round(marchClicks * 0.22));
      await insertDaily(github.id, day, 5 + (i % 4), 1 + (i % 3));
      const tail = [118, 96, 71, 58, 69];
      const tailBots = [31, 22, 17, 12, 14];
      if (i >= 25) {
        await insertDaily(alpha.id, day, tail[i - 25], tailBots[i - 25]);
      }
    }

    // ----- Real pages through the Worker ------------------------------------------------------------
    emit("links-en", await page("/links", "en"));
    emit("links-zh", await page("/links", "zh-TW"));
    emit("link-en", await page(`/links/${alpha.id}`, "en"));
    emit("link-zh", await page(`/links/${alpha.id}`, "zh-TW"));
    emit("campaigns-en", await page("/campaigns", "en"));
    emit("campaigns-zh", await page("/campaigns", "zh-TW"));
    emit("campaign-detail-en", await page("/campaigns?key=spring-sale", "en"));
    emit("settings-en", await page("/settings?preset=new", "en"));
    emit("settings-zh", await page("/settings", "zh-TW"));

    // ----- Sample breakdowns (Analytics Engine has no answer in the test environment) --------------
    const breakdown = (dimension: Breakdown["dimension"], items: [string, number][], total: number): Breakdown => ({
      range: { from: "2026-11-07", to: "2026-12-06" },
      clamped: false,
      dimension,
      link_id: alpha.id,
      total,
      items: items.map(([key, count]) => ({ key, count })),
      other: total - items.reduce((n, [, count]) => n + count, 0),
    });
    const sampleBreakdowns: LinkPageData["breakdowns"] = {
      country: breakdown(
        "country",
        [
          ["TW", 293],
          ["HK", 41],
          ["JP", 27],
          ["US", 22],
        ],
        412,
      ),
      referrer: breakdown(
        "referrer",
        [
          ["threads.net", 239],
          ["l.instagram.com", 61],
          ["", 58],
          ["line.me", 37],
        ],
        412,
      ),
      device: breakdown(
        "device",
        [
          ["mobile", 331],
          ["desktop", 68],
          ["tablet", 13],
        ],
        412,
      ),
      browser: breakdown(
        "browser",
        [
          ["instagram", 204],
          ["safari", 97],
          ["chrome", 88],
        ],
        412,
      ),
      os: breakdown(
        "os",
        [
          ["ios", 241],
          ["android", 90],
          ["macos", 44],
          ["windows", 31],
        ],
        412,
      ),
    };
    for (const lang of ["en", "zh-TW"] as const) {
      const ctx = {
        env,
        identity: actor,
        services,
        lang,
        t: translator(lang),
        now: new Date("2026-12-06T12:00:00.000Z"),
        tz: env.REPORT_TZ,
        nonce: "visual",
        mounts: getMounts(env),
        settings: await services.settings.get(),
        backPath: `/links/${alpha.id}`,
      };
      const preview: UtmMovePreview = {
        link_id: alpha.id,
        clicks: 412,
        bot_clicks: 96,
        moves: [{ dimension: "campaign", from: "spring-sale", to: "autumn-sale" }],
      };
      const data: LinkPageData = {
        link: alpha,
        period: "30d",
        series: await services.stats.timeseries({ link_id: alpha.id, period: "30d" }),
        breakdowns: sampleBreakdowns,
        breakdownFailures: [],
        presets: await services.presets.list(),
        editOpen: false,
        utmOpen: true,
        utmValues: {
          utm_source: "threads",
          utm_medium: "social",
          utm_campaign: "autumn-sale",
          utm_term: "",
          utm_content: "",
          utm_preset: "",
        },
        utmPreview: preview,
        utmPreviewError: null,
        updateError: null,
        formValues: null,
        deleteConfirm: false,
        flash: null,
      };
      emit(`link-sample-${lang === "en" ? "en" : "zh"}`, renderLinkPage(ctx, data));
    }
    emit("github-link", await page(`/links/${github.id}`, "en"));
    emit("quiet-link", await page(`/links/${quiet.id}`, "en"));

    expect(true).toBe(true);
  });
});
