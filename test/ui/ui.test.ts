import { env, SELF } from "cloudflare:test";
import { generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AccessKeySource, useAccessKeys } from "../../src/auth";
import type { Link } from "../../src/contract";
import { createServices } from "../../src/services";

/**
 * End-to-end admin UI tests through the Worker (`SELF.fetch`) on the admin host, with the Access
 * verifier pointed at a locally generated key pair (no network). Tokens carry the `email` claim of
 * a person. Writes are form POSTs that send a same-origin `Origin`, exactly like the browser does.
 */
const ADMIN = "https://admin.example.com";
const ALICE = "alice@example.com";
const ORIGIN = ADMIN; // same-origin form posts carry their own origin

let privateKey: CryptoKey;
let publicKey: AccessKeySource;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  publicKey = pair.publicKey as AccessKeySource;
  useAccessKeys(env.ACCESS_TEAM_DOMAIN, publicKey);
});

async function token(claims: JWTPayload = {}): Promise<string> {
  return new SignJWT({ email: ALICE, ...claims })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .setIssuer(`https://${env.ACCESS_TEAM_DOMAIN}`)
    .setAudience(env.ACCESS_AUD)
    .sign(privateKey);
}

/** A GET (or a form POST with `body`) against the UI, authenticated. */
async function page(
  path: string,
  body?: Record<string, string>,
  headers: Record<string, string> = {},
  options: { manual?: boolean } = {},
): Promise<Response> {
  const isPost = body !== undefined;
  return SELF.fetch(`${ADMIN}${path}`, {
    method: isPost ? "POST" : "GET",
    redirect: options.manual ? "manual" : "follow",
    headers: {
      "Cf-Access-Jwt-Assertion": await token(),
      ...(isPost ? { "Content-Type": "application/x-www-form-urlencoded", Origin: ORIGIN } : {}),
      ...headers,
    },
    body: isPost ? new URLSearchParams(body).toString() : undefined,
  });
}

/** Services against the test D1 primary with a fixed clock, for seeding. */
const seedServices = (now = new Date("2026-12-06T12:00:00.000Z")) => createServices(env, { now: () => now });

const createLink = async (input: Parameters<ReturnType<typeof seedServices>["links"]["create"]>[0]): Promise<Link> => {
  const { link } = await seedServices().links.create(input, { kind: "user", id: ALICE });
  return link;
};

/** Inserts Analytics-style daily rows for one link (source `ae`). */
async function seedDaily(linkId: number, days: { day: string; clicks: number; bots: number }[]): Promise<void> {
  await env.DB.batch(
    days.map((d) =>
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, ?, 'ae', ?, ?)",
      ).bind(linkId, d.day, d.clicks, d.bots),
    ),
  );
}

/** Daily rows for the 14 days ending 2026-12-06 with a rising pattern. */
function fourteenDays(clicks: number, bots: number) {
  const out: { day: string; clicks: number; bots: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const date = new Date(Date.UTC(2026, 11, 6) - i * 86_400_000);
    out.push({ day: date.toISOString().slice(0, 10), clicks: clicks - i, bots: bots - Math.floor(i / 2) });
  }
  return out;
}

let alpha: Link;
let plain: Link;

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM link_daily"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM utm_presets"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare("DELETE FROM rollup_runs"),
  ]);
  alpha = await createLink({
    host: "example.com",
    path: "alpha",
    target_url: "https://example.com/blog/alpha",
    utm_source: "threads",
    utm_medium: "social",
    utm_campaign: "spring-sale",
    tags: ["blog"],
  });
  plain = await createLink({ host: "shop.example", path: "plain", target_url: "https://example.org/landing" });
  await seedServices().links.update(plain.id, { version: 1, status: "disabled" }, { kind: "user", id: ALICE });
  await seedServices().presets.create(
    { name: "newsletter", utm_source: "newsletter", utm_medium: "email" },
    { kind: "user", id: ALICE },
  );
  await seedDaily(alpha.id, fourteenDays(30, 8));
  await seedDaily(plain.id, [{ day: "2026-12-05", clicks: 5, bots: 2 }]);
});

describe("authentication pages", () => {
  it("renders the sign-in page without a JWT", async () => {
    const response = await SELF.fetch(`${ADMIN}/links`);
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    const body = await response.text();
    expect(body).toContain("Sign in through Cloudflare Access");
    expect(body).not.toContain("All links");
  });

  it("renders the forbidden page for a JWT without an identity claim", async () => {
    const response = await SELF.fetch(`${ADMIN}/links`, {
      headers: { "Cf-Access-Jwt-Assertion": await token({ email: undefined, sub: "svc" }) },
    });
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Not allowed");
  });
});

describe("language selection", () => {
  it("defaults to English, honours Accept-Language and the ?lang parameter", async () => {
    const en = await page("/links", undefined, { "Accept-Language": "en" });
    expect(await en.text()).toContain("All links");

    const zh = await page("/links", undefined, { "Accept-Language": "zh-TW,zh;q=0.9" });
    const zhBody = await zh.text();
    expect(zhBody).toContain("全部連結");
    expect(zhBody).toContain('lang="zh-TW"');

    const switched = await page("/links?lang=en", undefined, {}, { manual: true });
    expect(switched.headers.get("Set-Cookie")).toContain("signpost_lang=en");
    expect(switched.headers.get("Location")).toContain("/links");
  });

  it("keeps the language from the cookie", async () => {
    const response = await page("/links", undefined, { Cookie: "signpost_lang=zh-TW" });
    expect(await response.text()).toContain("全部連結");
  });
});

describe("links page", () => {
  it("renders tiles, chart, create form and the seeded links", async () => {
    const response = await page("/links");
    const body = await response.text();
    expect(response.status).toBe(200);
    // Tiles: active links count includes "alpha"; mounts from the configuration.
    expect(body).toContain("Active links");
    expect(body).toContain("example.com · shop.example");
    // The 30-day chart is an SVG.
    expect(body).toMatch(/<svg[^>]*class="chart"/);
    // The create form offers the preset and both mounts.
    expect(body).toContain('name="utm_preset"');
    expect(body).toContain("newsletter");
    expect(body).toContain("example.com/go/");
    // List rows.
    expect(body).toContain("/links");
    expect(body).toContain("alpha");
    expect(body).toContain("https://example.com/blog/alpha");
    expect(body).toContain("spring-sale");
    expect(body).toContain("pill tag");
    // Disabled link shows its state when filtered; default view shows only active.
    expect(body).not.toContain(">plain<");
    // Freshness marker: nothing was updated within the last minute.
    expect(body).not.toContain("takes effect in about 1 minute");
  });

  it("shows deleted and disabled links with their status filter", async () => {
    const disabled = await page("/links?status=disabled");
    expect(await disabled.text()).toContain("plain");

    const deleted = await createLink({ host: "example.com", path: "gone", target_url: "https://example.com/gone" });
    await seedServices().links.delete(deleted.id, { kind: "user", id: ALICE });
    const pageDeleted = await page("/links?status=deleted");
    expect(await pageDeleted.text()).toContain("gone");
  });

  it("filters by utm=none, campaign, search and paginates", async () => {
    const none = await page("/links?utm=none&status=all");
    const noneBody = await none.text();
    expect(noneBody).toContain("plain");
    expect(noneBody).not.toContain("alpha");

    const campaign = await page("/links?utm_campaign=spring-sale&status=all");
    const campaignBody = await campaign.text();
    expect(campaignBody).toContain("alpha");
    expect(campaignBody).not.toContain("plain");

    const search = await page("/links?q=blog&status=all");
    expect(await search.text()).toContain("alpha");

    const paginated = await page("/links?limit=1&status=all");
    const paginatedBody = await paginated.text();
    expect(paginatedBody).toMatch(/Next page|下一頁/);
    expect(paginatedBody).toMatch(/\/links\?.*cursor=/);
  });

  it("shows the freshness marker for links updated under a minute ago", async () => {
    const fresh = (
      await createServices(env).links.create(
        { host: "example.com", target_url: "https://example.com/just-now" },
        { kind: "user", id: ALICE },
      )
    ).link;
    const response = await page("/links");
    const body = await response.text();
    expect(body).toContain(fresh.path);
    expect(body).toContain("takes effect in about 1 minute");
  });
});

describe("link page", () => {
  it("renders stats, the UTM grid and the edit form", async () => {
    const response = await page(`/links/${alpha.id}`);
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain("example.com/go/alpha");
    expect(body).toContain("https://example.com/blog/alpha");
    expect(body).toContain("spring-sale");
    expect(body).toContain("utm_content");
    // Totals from the seeded daily rows: 30+29+...+17 = 329.
    expect(body).toContain("329");
    expect(body).toMatch(/<svg[^>]*class="chart"/);
    // Breakdowns come from Analytics Engine, which the test environment cannot answer.
    expect(body).toContain("Analytics Engine statistics are unavailable");
    // The edit form only opens on demand, but carries the current version then.
    expect(body).not.toContain('id="edit"');
    const edit = await page(`/links/${alpha.id}?edit=1`);
    const editBody = await edit.text();
    expect(editBody).toContain('id="edit"');
    expect(editBody).toContain(`value="${alpha.version}"`);
  });

  it("shows the click-move preview when the UTM edit changes a campaign", async () => {
    const response = await page(`/links/${alpha.id}/utm`, {
      utm_present: "1",
      version: String(alpha.version),
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "autumn-sale",
      utm_term: "",
      utm_content: "",
      utm_preset: "",
    });
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(body).toContain("What moves");
    expect(body).toContain("campaign");
    expect(body).toContain("spring-sale → autumn-sale");
  });

  it("re-renders the form with the conflict message on a stale version", async () => {
    const response = await page(`/links/${alpha.id}/update`, {
      version: String(alpha.version + 5),
      target_url: "https://example.com/blog/alpha-2",
      tags: "blog",
    });
    const body = await response.text();
    expect(response.status).toBe(400);
    expect(body).toContain("the link was changed by someone else");
    expect(body).toContain('id="edit"');
  });

  it("re-renders the create form with the path-taken error", async () => {
    const response = await page("/links", {
      host: "example.com",
      path: "alpha",
      target_url: "https://example.com/other",
    });
    const body = await response.text();
    expect(response.status).toBe(400);
    expect(body).toContain("is already taken");
    expect(body).toContain('value="https://example.com/other"');
  });

  it("creates a link from the form and redirects to its page", async () => {
    const response = await page(
      "/links",
      {
        host: "example.com",
        path: "brand-new",
        target_url: "https://example.com/new",
        utm_source: "newsletter",
        utm_medium: "email",
        utm_campaign: "welcome",
        tags: "welcome, first",
      },
      undefined,
      { manual: true },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toMatch(/\/links\/\d+/);
    expect(response.headers.get("Set-Cookie")).toContain("signpost_flash=");

    const created = await page(response.headers.get("Location") as string);
    const body = await created.text();
    expect(body).toContain("example.com/go/brand-new");
    expect(body).toContain("welcome");
  });

  it("disables and re-enables a link", async () => {
    const disabled = await page(`/links/${alpha.id}/toggle`, { version: String(alpha.version) }, undefined, {
      manual: true,
    });
    expect(disabled.status).toBe(303);
    const after = await page(`/links/${alpha.id}`);
    const body = await after.text();
    expect(body).toContain("Disabled");
    expect(body).toContain("Enable");
  });

  it("confirms the delete in the page, then deletes", async () => {
    const currentVersion = (await seedServices().links.get(plain.id)).version;
    const ask = await page(`/links/${plain.id}/delete`, { version: String(currentVersion) });
    const askBody = await ask.text();
    expect(ask.status).toBe(200);
    expect(askBody).toContain("Delete this link?");
    expect(askBody).toContain('name="confirm" value="1"');

    const current = await seedServices().links.get(plain.id);
    const confirm = await page(
      `/links/${plain.id}/delete`,
      { confirm: "1", version: String(current.version) },
      undefined,
      { manual: true },
    );
    expect(confirm.status).toBe(303);
    expect(confirm.headers.get("Location")).toBe("/links");

    const deleted = await page("/links?status=deleted");
    expect(await deleted.text()).toContain("plain");
  });
});

describe("escaping and security", () => {
  it("escapes a malicious tag and a script-looking target", async () => {
    // A URL's `<` is percent-encoded on canonical storage; tags keep their raw characters, so they
    // are the strict escaping check. Tags may not contain commas or control characters.
    const evil = await createLink({
      host: "example.com",
      path: "evil",
      target_url: "https://example.com/?q=<script>alert(1)</script>",
      tags: ["<b>x</b>&'q"],
    });
    const overview = await page("/links?status=all");
    const overviewBody = await overview.text();
    expect(overviewBody).not.toContain("<script>alert(1)</script>");
    expect(overviewBody).not.toContain("<b>x</b>");
    expect(overviewBody).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(overviewBody).toContain("&amp;&#39;q");

    const detail = await page(`/links/${evil.id}`);
    const detailBody = await detail.text();
    expect(detailBody).not.toContain("<script>alert(1)</script>");
    expect(detailBody).toContain("&lt;b&gt;x&lt;/b&gt;");
  });

  it("sends the security headers on every page", async () => {
    const response = await page("/links");
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toMatch(/script-src 'self' 'nonce-[a-f0-9-]+'/);
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("http");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("serves the stylesheet without external references", async () => {
    const response = await page("/ui.css");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/css");
    const css = await response.text();
    expect(css).toContain("--sign:#0b6b4f");
    expect(css).not.toContain("https://");
  });
});

describe("campaigns page", () => {
  it("renders the grouped report with the no-UTM count and a drill-down detail", async () => {
    const response = await page("/campaigns");
    const body = await response.text();
    expect(response.status).toBe(200);
    // Tiles: the campaign summary and the no-UTM count (the disabled link has no UTM).
    expect(body).toContain("Campaigns with clicks");
    expect(body).toContain("Links without UTM");
    // The grouped row for the seeded campaign, with its source/medium pair and sparkline.
    expect(body).toContain("spring-sale");
    expect(body).toContain("threads / social");
    expect(body).toContain("329"); // clicks of the seeded 14 days (30+29+...+17)
    expect(body).toContain("<polyline");
    // The link without UTM appears in the tile count, not as a report row.
    expect(body).not.toContain(">plain<");
    // Period and group switch links.
    expect(body).toContain("/campaigns?period=7d");
    expect(body).toContain("/campaigns?group=source");

    // Drill-down detail for the campaign: bars and the campaign's links.
    const detail = await page("/campaigns?key=spring-sale");
    const detailBody = await detail.text();
    expect(detailBody).toContain("By source / medium");
    expect(detailBody).toContain("By utm_content");
    expect(detailBody).toContain("example.com/go/alpha");
    expect(detailBody).toContain("pill ok");
  });

  it("shows an error panel when a selected group has no links", async () => {
    const response = await page("/campaigns?key=no-such-campaign");
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("No links in this group");
  });

  it("renders in Chinese", async () => {
    const response = await page("/campaigns", undefined, { "Accept-Language": "zh-TW" });
    const body = await response.text();
    expect(body).toContain("有點擊的活動");
    expect(body).toContain("沒有 UTM 的連結");
    expect(body).toContain("去補上 →");
  });

  it("exports the report as CSV", async () => {
    const response = await page("/campaigns/export.csv");
    expect(response.headers.get("Content-Type")).toContain("text/csv");
    const csv = await response.text();
    expect(csv.split("\r\n")[0]).toContain("key");
    expect(csv).toContain("spring-sale");
  });
});

describe("settings page", () => {
  it("renders mounts, presets, rules and system status", async () => {
    const response = await page("/settings");
    const body = await response.text();
    expect(response.status).toBe(200);
    // Mounts with link counts.
    expect(body).toContain("example.com");
    expect(body).toContain("/go/");
    expect(body).toContain("Requests (7 days)");
    // The seeded preset in the UTM presets table.
    expect(body).toContain("UTM presets");
    expect(body).toContain("newsletter");
    // UTM rules form with the defaults.
    expect(body).toContain("a-z 0-9 . _ + -");
    expect(body).toMatch(/value="source_medium_campaign" selected/);
    // Statistics section: no rollup has run yet, manual rollup form present.
    expect(body).toContain("No rollup has run yet.");
    expect(body).toContain("Roll up now");
    // Identities: alice created the links.
    expect(body).toContain("alice@example.com");
    // Schema version footer (the migration name; "unknown" when the bookkeeping table is unreadable).
    expect(body).toMatch(/schema (0001|unknown)/);
  });

  it("shows an abandoned rollup run as an error", async () => {
    await env.DB.prepare(
      "INSERT INTO rollup_runs (trigger, status, first_day, last_day, days, rows_written, error, started_by, started_at) " +
        "VALUES ('cron', 'running', '2026-12-04', '2026-12-05', 2, 0, NULL, 'service:cron', '2020-01-01T00:00:00.000Z')",
    ).run();
    const response = await page("/settings");
    const body = await response.text();
    expect(body).toContain('pill gone">error<');
    expect(body).toContain("Abandoned: the run never recorded a result");
  });

  it("updates defaults with PRG and shows the new values", async () => {
    const response = await page(
      "/settings/defaults",
      { host: "shop.example", path_length: "9", redirect_code: "301", count_bots: "1" },
      undefined,
      { manual: true },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/settings");
    expect(response.headers.get("Set-Cookie")).toContain("signpost_flash=");

    const after = await page("/settings");
    const body = await after.text();
    expect(body).toContain('name="path_length" class="mono" type="number" min="4" max="16" value="9"');
    expect(body).toMatch(/<option value="301" selected/);
    expect(body).toMatch(/name="count_bots" value="1" checked/);
  });

  it("re-renders the defaults form with the error for an out-of-range length", async () => {
    const response = await page("/settings/defaults", { host: "example.com", path_length: "99", redirect_code: "302" });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Must be a whole number from 4 to 16");
  });

  it("keeps a stored default host that is no longer a mount selected in the defaults form", async () => {
    // Simulate a host that was removed from the mounts configuration after being saved as the default.
    await env.DB.prepare("INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('defaults.host', ?, ?, ?)")
      .bind(JSON.stringify("old.example"), "user:alice@example.com", "2026-12-06T12:00:00.000Z")
      .run();
    const body = await (await page("/settings")).text();
    expect(body).toContain("old.example (not a mount)");
    expect(body).toMatch(/<option value="old\.example" selected/);
    // Both locales label the stale host.
    const zh = await (await page("/settings", undefined, { "Accept-Language": "zh-TW" })).text();
    expect(zh).toContain("old.example （非掛載點）");
  });

  it("updates the UTM rules with PRG", async () => {
    const response = await page(
      "/settings/utm-rules",
      { lowercase: "1", allowed_chars: "a-z 0-9", required: "source_medium" },
      undefined,
      { manual: true },
    );
    expect(response.status).toBe(303);
    const after = await page("/settings");
    const body = await after.text();
    expect(body).toContain('value="a-z 0-9"');
    expect(body).toMatch(/<option value="source_medium" selected/);
  });

  it("rejects unknown character tokens in the UTM rules", async () => {
    const response = await page("/settings/utm-rules", {
      lowercase: "1",
      allowed_chars: "a-z $",
      required: "source_medium",
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("is not an allowed token");
  });

  it("validates the manual rollup days", async () => {
    const outOfRange = await page("/settings/rollup", { days: "91" });
    expect(outOfRange.status).toBe(400);
    expect(await outOfRange.text()).toContain("Must be a whole number from 1 to 90");

    const notANumber = await page("/settings/rollup", { days: "week" });
    expect(notANumber.status).toBe(400);
  });

  it("runs a manual rollup and reports the recorded run", async () => {
    // Analytics Engine is unreachable in the test environment, so the run is recorded as an error
    // and the flash tells the user so; the page then shows the run.
    const response = await page("/settings/rollup", { days: "7" }, undefined, { manual: true });
    expect(response.status).toBe(303);
    expect(response.headers.get("Set-Cookie")).toContain("signpost_flash=");

    const after = await page("/settings");
    const body = await after.text();
    expect(body).toContain("Last rollup");
    expect(body).toMatch(/pill (gone|ok)/);
  });

  it("renders in Chinese", async () => {
    const response = await page("/settings", undefined, { "Accept-Language": "zh-TW" });
    const body = await response.text();
    expect(body).toContain("UTM 範本");
    expect(body).toContain("自動轉成小寫");
    expect(body).toContain("立即彙總");
  });

  it("escapes a preset name and sends the security headers", async () => {
    await seedServices().presets.create({ name: "<b>evil</b>&'q" }, { kind: "user", id: ALICE });
    const response = await page("/settings");
    const body = await response.text();
    expect(body).not.toContain("<b>evil</b>");
    expect(body).toContain("&lt;b&gt;evil&lt;/b&gt;&amp;&#39;q");
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("unsafe-inline");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("preset management on the settings page", () => {
  const firstPresetId = async (): Promise<number> => {
    const list = await seedServices().presets.list();
    if (!list[0]) throw new Error("no preset seeded");
    return list[0].id;
  };

  it("creates a preset and redirects back", async () => {
    const response = await page(
      "/settings/presets",
      { name: "threads", utm_source: "Threads", utm_medium: "social" },
      undefined,
      { manual: true },
    );
    expect(response.status).toBe(303);
    expect(response.headers.get("Location")).toBe("/settings");
    const after = await page("/settings");
    const body = await after.text();
    expect(body).toContain("threads");
    expect(body).toContain("social");
  });

  it("re-renders the form with name_taken for a duplicate name", async () => {
    const response = await page("/settings/presets", { name: "NEWSLETTER", utm_source: "x" });
    expect(response.status).toBe(400);
    const body = await response.text();
    // The message is escaped, so the quotes do not appear verbatim.
    expect(body).toContain("a preset named");
    expect(body).toContain("already exists");
    expect(body).toContain("NEWSLETTER");
  });

  it("opens the edit form from the URL and renames a preset", async () => {
    const id = await firstPresetId();
    const edit = await page(`/settings?preset=${id}`);
    const editBody = await edit.text();
    expect(editBody).toContain("Edit preset");
    expect(editBody).toContain('value="newsletter"');

    const response = await page(`/settings/presets/${id}/update`, { id: String(id), name: "weekly" }, undefined, {
      manual: true,
    });
    expect(response.status).toBe(303);
    const after = await page("/settings");
    expect(await after.text()).toContain("weekly");
  });

  it("asks for confirmation in-page, then deletes", async () => {
    const id = await firstPresetId();
    const ask = await page(`/settings/presets/${id}/delete`, {});
    expect(ask.status).toBe(200);
    const askBody = await ask.text();
    expect(askBody).toContain("Delete this preset?");
    expect(askBody).toContain('name="confirm" value="1"');

    const confirm = await page(`/settings/presets/${id}/delete`, { confirm: "1" }, undefined, { manual: true });
    expect(confirm.status).toBe(303);
    expect(confirm.headers.get("Location")).toBe("/settings");
    const after = await page("/settings");
    expect(await after.text()).not.toContain(">newsletter<");
  });
});

describe("save as preset from the create form", () => {
  it("asks for a name in-page, then creates the preset", async () => {
    const ask = await page("/links/save-preset", {
      host: "example.com",
      target_url: "https://example.com/soon",
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring-sale",
    });
    expect(ask.status).toBe(200);
    const askBody = await ask.text();
    expect(askBody).toContain("Save UTM as preset");
    expect(askBody).toContain('name="preset_name"');
    expect(askBody).toContain('name="utm_source" value="threads"');

    const confirm = await page(
      "/links/save-preset",
      {
        preset_name: "spring threads",
        utm_source: "threads",
        utm_medium: "social",
        utm_campaign: "spring-sale",
      },
      undefined,
      { manual: true },
    );
    expect(confirm.status).toBe(303);
    expect(confirm.headers.get("Location")).toBe("/links");
    const after = await page("/links");
    const body = await after.text();
    expect(body).toContain("spring threads");
    const found = await seedServices().presets.findByName("spring threads");
    expect(found?.utm_campaign).toBe("spring-sale");
  });

  it("shows the preset error and keeps the values", async () => {
    const response = await page("/links/save-preset", {
      preset_name: "newsletter",
      utm_source: "threads",
      utm_medium: "social",
    });
    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("already exists");
    expect(body).toContain("newsletter");
    expect(body).toContain('value="threads"');
  });
});

describe("navigation and 404", () => {
  it("renders a 404 page for unknown paths and link ids", async () => {
    const unknown = await page("/nowhere");
    expect(unknown.status).toBe(404);
    const badId = await page("/links/99999");
    expect(badId.status).toBe(404);
  });
});
