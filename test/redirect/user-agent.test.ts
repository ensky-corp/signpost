import { describe, expect, it } from "vitest";
import { parseUserAgent } from "../../src/redirect/user-agent";

describe("parseUserAgent", () => {
  it("classifies an empty user agent as unknown and not a bot", () => {
    expect(parseUserAgent("")).toEqual({ device: "other", browser: "other", os: "other", bot: false });
  });

  it("flags crawlers and link-preview fetchers as bots", () => {
    for (const ua of [
      "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
      "Mozilla/5.0 (compatible; Twitterbot/1.0)",
      "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
      "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
      "TelegramBot (like TwitterBot)",
      "WhatsApp/2.23.20.0",
      "Mozilla/5.0 (compatible; LinkedInBot/1.0)",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
      "curl/8.5.0",
      "Wget/1.21.2",
      "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0.0.0",
      "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html) Chrome/120.0.0.0 Safari/537.36",
    ]) {
      expect(parseUserAgent(ua).bot, ua).toBe(true);
    }
  });

  it("does not flag ordinary browsers as bots", () => {
    for (const ua of [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1",
    ]) {
      expect(parseUserAgent(ua).bot, ua).toBe(false);
    }
  });

  it("matches tokens case-insensitively", () => {
    expect(parseUserAgent("CURL/8.5.0").bot).toBe(true);
    expect(parseUserAgent("Mozilla/5.0 (compatible; GOOGLEBOT/2.1)").bot).toBe(true);
  });

  const table: Array<[name: string, ua: string, device: string, browser: string, os: string]> = [
    // Desktop browsers.
    [
      "desktop Chrome on Windows",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "desktop",
      "chrome",
      "windows",
    ],
    [
      "Safari on macOS",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15",
      "desktop",
      "safari",
      "macos",
    ],
    [
      "Firefox on Linux",
      "Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0",
      "desktop",
      "firefox",
      "linux",
    ],
    [
      "Edge on Windows",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.2210.91",
      "desktop",
      "edge",
      "windows",
    ],
    [
      "Opera on Windows",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36 OPR/105.0.0.0",
      "desktop",
      "opera",
      "windows",
    ],
    [
      "Chrome on ChromeOS",
      "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "desktop",
      "chrome",
      "chromeos",
    ],
    // Phones and tablets.
    [
      "Safari on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1",
      "mobile",
      "safari",
      "ios",
    ],
    [
      "Chrome on iPhone (CriOS)",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/119.0.0.0 Mobile/15E148 Safari/604.1",
      "mobile",
      "chrome",
      "ios",
    ],
    [
      "Firefox on iPhone (FxiOS)",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/119.0 Mobile/15E148 Safari/605.1.15",
      "mobile",
      "firefox",
      "ios",
    ],
    [
      "Safari on iPad",
      "Mozilla/5.0 (iPad; CPU OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1",
      "tablet",
      "safari",
      "ios",
    ],
    [
      "Chrome on an Android phone",
      "Mozilla/5.0 (Linux; Android 14; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      "mobile",
      "chrome",
      "android",
    ],
    [
      "Chrome on an Android tablet (no Mobile token)",
      "Mozilla/5.0 (Linux; Android 13; SM-T500) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "tablet",
      "chrome",
      "android",
    ],
    [
      "Samsung Internet on an Android phone",
      "Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/22.0 Chrome/111.0.0.0 Mobile Safari/537.36",
      "mobile",
      "samsung",
      "android",
    ],
    // In-app browsers are reported as the app, not the engine.
    [
      "Instagram on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0.0.20.109",
      "mobile",
      "instagram",
      "ios",
    ],
    [
      "Threads on Android",
      "Mozilla/5.0 (Linux; Android 14; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Threads/310.0.0.25.90 Chrome/119.0.0.0 Mobile Safari/537.36",
      "mobile",
      "threads",
      "android",
    ],
    [
      "LINE on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari/604.1 Line/13.19.1",
      "mobile",
      "line",
      "ios",
    ],
    [
      "Facebook in-app on Android",
      "Mozilla/5.0 (Linux; Android 14; SM-G991B) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/450.0.0.38.90;]",
      "mobile",
      "facebook",
      "android",
    ],
    [
      "TikTok on iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1 TikTok 33.2.0",
      "mobile",
      "tiktok",
      "ios",
    ],
    [
      "Twitter (X) for iPhone",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1 Twitter for iPhone/9.34",
      "mobile",
      "x",
      "ios",
    ],
    // Unknown and degenerate UAs.
    ["unrecognised client", "SomeWidget/1.2", "other", "other", "other"],
    ["bare token", "okhttp/4.10.0", "other", "other", "other"],
  ];

  it("classifies devices, browsers and OSes table-driven", () => {
    for (const [name, ua, device, browser, os] of table) {
      const parsed = parseUserAgent(ua);
      expect(parsed.device, name).toBe(device);
      expect(parsed.browser, name).toBe(browser);
      expect(parsed.os, name).toBe(os);
    }
  });

  it("catches unlisted crawlers with the generic bot token", () => {
    expect(parseUserAgent("Mozilla/5.0 (compatible; SomeRobot/1.2)").bot).toBe(true);
  });
});
