/**
 * Fixture data for the README / landing-page media. Everything here is invented: example hosts, made-up
 * campaigns, and click curves from a seeded random generator, so every run produces the same numbers.
 */

/** The instant the media pretend to be taken at (noon UTC, the last day of the 30-day window). */
export const MEDIA_NOW = "2026-12-06T12:00:00.000Z";
/** First day of the 30-day window (day index 0). */
export const WINDOW_START = "2026-11-07";
export const WINDOW_DAYS = 30;

export interface LinkSeed {
  /** Stable key used by the series table and by the media scripts. */
  key: string;
  host: string;
  path: string;
  target_url: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  tags?: string[];
  /** Creation instant (the clock is set to it while the link is created). */
  created_at: string;
  /** Who created it. */
  by: "alice" | "ci";
  /** Bot share of the clicks. */
  bots: number;
}

export const LINKS: LinkSeed[] = [
  {
    key: "gift-card",
    host: "shop.example",
    path: "gift-card",
    target_url: "https://www.shop.example/gift-cards",
    tags: ["evergreen"],
    created_at: "2026-10-12T08:30:00.000Z",
    by: "alice",
    bots: 0.2,
  },
  {
    key: "launch-x",
    host: "example.com",
    path: "launch-week-x",
    target_url: "https://example.com/launch",
    utm_source: "x",
    utm_medium: "social",
    utm_campaign: "launch-week",
    utm_content: "launch-post",
    tags: ["launch-week", "x"],
    created_at: "2026-11-08T09:05:00.000Z",
    by: "alice",
    bots: 0.12,
  },
  {
    key: "launch-li",
    host: "example.com",
    path: "launch-week-li",
    target_url: "https://example.com/launch",
    utm_source: "linkedin",
    utm_medium: "social",
    utm_campaign: "launch-week",
    utm_content: "founder-story",
    tags: ["launch-week", "linkedin"],
    created_at: "2026-11-08T09:20:00.000Z",
    by: "alice",
    bots: 0.1,
  },
  {
    key: "launch-mail",
    host: "example.com",
    path: "launch-week-mail",
    target_url: "https://example.com/launch",
    utm_source: "newsletter",
    utm_medium: "email",
    utm_campaign: "launch-week",
    utm_content: "announcement",
    tags: ["launch-week", "newsletter"],
    created_at: "2026-11-08T09:40:00.000Z",
    by: "ci",
    bots: 0.18,
  },
  {
    key: "newsletter-03",
    host: "example.com",
    path: "newsletter-03",
    target_url: "https://example.com/blog/field-notes",
    utm_source: "newsletter",
    utm_medium: "email",
    utm_campaign: "newsletter-03",
    utm_content: "top-story",
    tags: ["newsletter"],
    created_at: "2026-11-17T07:00:00.000Z",
    by: "ci",
    bots: 0.22,
  },
  // The agent in the demo GIF creates this one through the MCP `create_link` tool (see render.media.ts), so its
  // fields live in DEMO_LINK and it is not listed here.
  {
    key: "spring-x",
    host: "example.com",
    path: "spring-sale-x",
    target_url: "https://example.com/spring-sale",
    utm_source: "x",
    utm_medium: "social",
    utm_campaign: "spring-sale",
    utm_content: "sale-thread",
    tags: ["spring-sale", "x"],
    created_at: "2026-11-20T09:30:00.000Z",
    by: "alice",
    bots: 0.13,
  },
  {
    key: "spring-linkedin",
    host: "example.com",
    path: "spring-sale-li",
    target_url: "https://example.com/spring-sale",
    utm_source: "linkedin",
    utm_medium: "social",
    utm_campaign: "spring-sale",
    utm_content: "behind-the-scenes",
    tags: ["spring-sale", "linkedin"],
    created_at: "2026-11-20T09:45:00.000Z",
    by: "alice",
    bots: 0.1,
  },
  {
    key: "spring-shop",
    host: "shop.example",
    path: "spring",
    target_url: "https://www.shop.example/collections/spring",
    utm_source: "newsletter",
    utm_medium: "email",
    utm_campaign: "spring-sale",
    utm_content: "hero-banner",
    tags: ["spring-sale", "newsletter"],
    created_at: "2026-11-24T07:30:00.000Z",
    by: "ci",
    bots: 0.21,
  },
];

/** The link the agent creates in scene 1 of the GIF: exactly the arguments the agent passes to `create_link`. */
export const DEMO_LINK = {
  created_at: "2026-11-20T09:12:00.000Z",
  /** The tool-call input. */
  input: {
    host: "example.com",
    path: "spring-sale-threads",
    target_url: "https://example.com/spring-sale",
    utm_source: "threads",
    utm_medium: "social",
    utm_campaign: "spring-sale",
    utm_content: "announce-post",
    tags: ["spring-sale", "threads"],
  },
  bots: 0.11,
} as const;

// ----- Click curves ---------------------------------------------------------------------------------------------

interface Burst {
  /** Day index (0 = WINDOW_START). */
  day: number;
  /** Clicks on that day, before noise. */
  amount: number;
  /** Decay time in days. */
  tau: number;
}

interface Curve {
  /** First day index with traffic. */
  start: number;
  /** Steady clicks per day once live. */
  base: number;
  bursts: Burst[];
  /** Weekend multiplier (people read newsletters and shop on weekends; work posts get fewer clicks). */
  weekend: number;
}

const CURVES: Record<string, Curve> = {
  "gift-card": { start: 0, base: 34, weekend: 1.25, bursts: [{ day: 20, amount: 110, tau: 1.6 }] },
  "launch-x": {
    start: 2,
    base: 9,
    weekend: 0.8,
    bursts: [
      { day: 2, amount: 240, tau: 2.2 },
      { day: 3, amount: 120, tau: 2.5 },
    ],
  },
  "launch-li": {
    start: 2,
    base: 8,
    weekend: 0.45,
    bursts: [
      { day: 2, amount: 110, tau: 3 },
      { day: 4, amount: 95, tau: 2.2 },
    ],
  },
  "launch-mail": { start: 2, base: 3, weekend: 1, bursts: [{ day: 2, amount: 360, tau: 1.2 }] },
  "newsletter-03": {
    start: 10,
    base: 5,
    weekend: 1.1,
    bursts: [
      { day: 10, amount: 410, tau: 1.4 },
      { day: 11, amount: 90, tau: 3 },
    ],
  },
  "spring-threads": {
    start: 13,
    base: 21,
    weekend: 1.15,
    bursts: [
      { day: 13, amount: 150, tau: 3 },
      { day: 20, amount: 230, tau: 2 },
      { day: 26, amount: 130, tau: 3 },
    ],
  },
  "spring-x": {
    start: 13,
    base: 12,
    weekend: 0.9,
    bursts: [
      { day: 13, amount: 85, tau: 2 },
      { day: 20, amount: 140, tau: 1.8 },
    ],
  },
  "spring-linkedin": {
    start: 13,
    base: 7,
    weekend: 0.4,
    bursts: [
      { day: 14, amount: 70, tau: 2.5 },
      { day: 21, amount: 40, tau: 2 },
    ],
  },
  "spring-shop": {
    start: 17,
    base: 16,
    weekend: 1.2,
    bursts: [
      { day: 17, amount: 300, tau: 1.8 },
      { day: 20, amount: 180, tau: 2 },
      { day: 26, amount: 260, tau: 2 },
    ],
  },
};

/** Deterministic pseudo-random numbers in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const seedOf = (key: string): number => [...key].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);

export interface DailySeed {
  day: string;
  clicks: number;
  bot_clicks: number;
}

/** Thirty days of clicks for one curve key (`DEMO_KEY` for the agent-created link). */
export function dailySeries(key: string, botShare: number): DailySeed[] {
  const curve = CURVES[key];
  if (!curve) throw new Error(`No click curve for ${key}`);
  const random = mulberry32(seedOf(key));
  const out: DailySeed[] = [];
  const first = Date.parse(`${WINDOW_START}T00:00:00.000Z`);
  for (let i = 0; i < WINDOW_DAYS; i++) {
    const date = new Date(first + i * 86_400_000);
    const day = date.toISOString().slice(0, 10);
    if (i < curve.start) continue;
    const weekday = date.getUTCDay();
    const weekend = weekday === 0 || weekday === 6 ? curve.weekend : 1;
    let value = curve.base;
    for (const burst of curve.bursts) {
      if (i >= burst.day) value += burst.amount * Math.exp(-(i - burst.day) / burst.tau);
    }
    const clicks = Math.max(1, Math.round(value * weekend * (0.88 + random() * 0.24)));
    out.push({ day, clicks, bot_clicks: Math.max(0, Math.round(clicks * botShare * (0.7 + random() * 0.6))) });
  }
  return out;
}

export const DEMO_KEY = "spring-threads";

// ----- Breakdown shares (Analytics Engine answers for the agent-created link) ---------------------------------------

/** Shares must sum to at most 1; the rest is reported as "other". */
export const BREAKDOWN_SHARES: Record<string, [key: string, share: number][]> = {
  country: [
    ["US", 0.41],
    ["GB", 0.13],
    ["CA", 0.08],
    ["DE", 0.07],
    ["AU", 0.05],
    ["FR", 0.04],
  ],
  referrer: [
    ["threads.net", 0.58],
    ["", 0.17],
    ["l.instagram.com", 0.11],
    ["t.co", 0.06],
  ],
  device: [
    ["mobile", 0.74],
    ["desktop", 0.22],
    ["tablet", 0.04],
  ],
  browser: [
    ["threads", 0.46],
    ["safari", 0.21],
    ["chrome", 0.17],
    ["instagram", 0.08],
    ["firefox", 0.03],
    ["edge", 0.02],
  ],
  os: [
    ["ios", 0.52],
    ["android", 0.22],
    ["macos", 0.12],
    ["windows", 0.1],
    ["linux", 0.02],
  ],
};

export const PRESETS = [
  { name: "threads", utm_source: "threads", utm_medium: "social" },
  { name: "x-post", utm_source: "x", utm_medium: "social" },
  { name: "linkedin-post", utm_source: "linkedin", utm_medium: "social" },
  { name: "newsletter", utm_source: "newsletter", utm_medium: "email" },
  { name: "qr-flyer", utm_source: "flyer", utm_medium: "qr", utm_campaign: "spring-sale" },
] as const;
