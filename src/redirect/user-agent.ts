import type { Browser, Device, Os } from "../contract";

/** Substring table: first matching token wins. */
type TokenTable<T extends string> = ReadonlyArray<readonly [token: string, value: T]>;

/**
 * Small, pure User-Agent classifier for the redirect path. One pass over the lower-cased header, table-driven
 * substring matching only: no regexes on the hot path, no external data.
 *
 * The result feeds the Analytics Engine layout (src/contract/analytics.ts): device, browser (in-app browsers are
 * reported as the app), OS and a bot flag. The full UA is never stored; only this classification is.
 *
 * Classification is best-effort: an unrecognised UA is device/browser/OS "other" and not a bot.
 */

export interface ParsedUserAgent {
  device: Device;
  browser: Browser;
  os: Os;
  bot: boolean;
}

/**
 * Crawlers and link-preview fetchers, matched anywhere in the lower-cased UA. The last entry is a generic
 * catch-all for the long tail of crawlers ("applebot", "duckduckbot", "yandexbot", ...). In-app browsers of
 * messaging apps also appear here on purpose: their link previews fetch the same URL (for example WhatsApp).
 */
const BOT_TOKENS = [
  "facebookexternalhit",
  "twitterbot",
  "slackbot",
  "discordbot",
  "telegrambot",
  "whatsapp",
  "linkedinbot",
  "googlebot",
  "bingbot",
  "curl/",
  "wget",
  "headlesschrome",
  "headless",
  "phantomjs",
  "puppeteer",
  "playwright",
  "python-requests",
  "python-urllib",
  "go-http-client",
  "java/",
  "okhttp",
  "axios/",
  "node-fetch",
  "scrapy",
  "bot",
] as const;

/** In-app browsers: the app's own web view. Checked before engines, because they pretend to be Safari/Chrome. */
const APP_BROWSER_TOKENS: TokenTable<Exclude<Browser, "other">> = [
  ["instagram", "instagram"],
  ["threads", "threads"],
  ["line/", "line"],
  ["tiktok", "tiktok"],
  ["twitter", "x"],
  ["fbav", "facebook"],
  ["fb_iab", "facebook"],
  ["fbios", "facebook"],
  ["fb4a", "facebook"],
  ["fban", "facebook"],
  ["facebook", "facebook"],
];

/** Engines in precedence order; a UA can name several ("Edg/" inside a Chrome UA). */
const ENGINE_TOKENS: TokenTable<Exclude<Browser, "other">> = [
  ["edgios/", "edge"],
  ["edga/", "edge"],
  ["edg/", "edge"],
  ["opr/", "opera"],
  ["opera", "opera"],
  ["samsungbrowser", "samsung"],
  ["fxios", "firefox"],
  ["firefox", "firefox"],
  ["crios", "chrome"],
  ["chromium", "chrome"],
  ["chrome", "chrome"],
  ["safari", "safari"],
];

const OS_TOKENS: TokenTable<Exclude<Os, "other">> = [
  ["iphone", "ios"],
  ["ipad", "ios"],
  ["ipod", "ios"],
  ["android", "android"],
  ["cros", "chromeos"],
  ["windows", "windows"],
  ["mac os x", "macos"],
  ["macintosh", "macos"],
  ["linux", "linux"],
];

/** An empty UA (or one without any known token) is an unknown client, not a bot. */
export function parseUserAgent(raw: string): ParsedUserAgent {
  const ua = raw.toLowerCase();
  if (ua === "") return { device: "other", browser: "other", os: "other", bot: false };
  return {
    device: detectDevice(ua),
    browser: detectBrowser(ua),
    os: detectOs(ua),
    bot: detectBot(ua),
  };
}

function includesAny<T extends Exclude<Browser | Device | Os, "other">>(
  ua: string,
  tokens: TokenTable<T>,
): T | "other" {
  for (const [token, value] of tokens) {
    if (ua.includes(token)) return value;
  }
  return "other";
}

function detectDevice(ua: string): Device {
  if (ua.includes("ipad") || ua.includes("tablet")) return "tablet";
  if (ua.includes("iphone") || ua.includes("ipod")) return "mobile";
  // Android phones carry "Mobile"; Android tablets do not.
  if (ua.includes("android")) return ua.includes("mobile") ? "mobile" : "tablet";
  if (ua.includes("windows phone") || ua.includes("mobile")) return "mobile";
  if (ua.includes("macintosh") || ua.includes("windows") || ua.includes("cros") || ua.includes("x11")) {
    return "desktop";
  }
  return "other";
}

function detectBrowser(ua: string): Browser {
  const app = includesAny(ua, APP_BROWSER_TOKENS);
  if (app !== "other") return app;
  return includesAny(ua, ENGINE_TOKENS);
}

function detectOs(ua: string): Os {
  return includesAny(ua, OS_TOKENS);
}

function detectBot(ua: string): boolean {
  for (const token of BOT_TOKENS) {
    if (ua.includes(token)) return true;
  }
  return false;
}
