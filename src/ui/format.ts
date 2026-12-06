/**
 * Locale-aware formatting for the admin UI. Numbers and dates follow the interface language;
 * calendar days are cut in REPORT_TZ by the caller (day strings from the service layer are already
 * REPORT_TZ days, so they are rendered as UTC instants at noon to keep the calendar date stable).
 */
import { dayOf } from "../contract";
import type { Lang } from "./i18n";

const LOCALE: Record<Lang, string> = { en: "en-US", "zh-TW": "zh-TW" };

const numberFormat = new Map<string, Intl.NumberFormat>();
function intFormatter(lang: Lang): Intl.NumberFormat {
  let fmt = numberFormat.get(lang);
  if (!fmt) {
    fmt = new Intl.NumberFormat(LOCALE[lang]);
    numberFormat.set(lang, fmt);
  }
  return fmt;
}

/** `1284` → `1,284` / `1,284`. */
export function fmtInt(value: number, lang: Lang): string {
  return intFormatter(lang).format(value);
}

/** A percent share, rounded; 0 total gives 0 (never NaN). */
export function fmtPct(part: number, total: number): string {
  return `${total > 0 ? Math.round((part / total) * 100) : 0}%`;
}

/** Month/day label for chart axes: `11/30`. Day strings are REPORT_TZ days. */
export function fmtMonthDay(day: string, lang: Lang): string {
  const formatter = new Intl.DateTimeFormat(LOCALE[lang], { timeZone: "UTC", month: "numeric", day: "numeric" });
  return formatter.format(new Date(`${day}T12:00:00.000Z`));
}

/** The REPORT_TZ calendar day of an ISO timestamp (`2026-11-30`). */
export function fmtDay(timestamp: string, tz: string): string {
  return dayOf(new Date(timestamp), tz);
}

/** Short date and time in REPORT_TZ for the settings tables: `11/28, 14:12` / `11/28 14:12`. */
export function fmtDateTime(timestamp: string, tz: string, lang: Lang): string {
  return new Intl.DateTimeFormat(LOCALE[lang], {
    timeZone: tz,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(timestamp));
}

export interface Delta {
  arrow: "up" | "down" | "flat";
  pct: number | null;
}

/** Percent change from `previous` to `current`; null when the previous period had no clicks. */
export function delta(current: number, previous: number): Delta {
  if (previous <= 0) return { arrow: current > 0 ? "up" : "flat", pct: null };
  const pct = Math.round(((current - previous) / previous) * 100);
  return { arrow: pct > 0 ? "up" : pct < 0 ? "down" : "flat", pct };
}

/**
 * Country label from an ISO 3166-1 alpha-2 code. A short list of the codes short links see in
 * practice; anything else falls back to the raw code. `XX` is Cloudflare's "unknown".
 */
const COUNTRY_NAMES: Record<Lang, Record<string, string>> = {
  en: {
    TW: "Taiwan",
    HK: "Hong Kong",
    JP: "Japan",
    US: "United States",
    CN: "China",
    KR: "South Korea",
    SG: "Singapore",
    MY: "Malaysia",
    TH: "Thailand",
    VN: "Vietnam",
    PH: "Philippines",
    ID: "Indonesia",
    IN: "India",
    AU: "Australia",
    NZ: "New Zealand",
    GB: "United Kingdom",
    CA: "Canada",
    DE: "Germany",
    FR: "France",
    IT: "Italy",
    ES: "Spain",
    NL: "Netherlands",
    SE: "Sweden",
    NO: "Norway",
    DK: "Denmark",
    FI: "Finland",
    PL: "Poland",
    PT: "Portugal",
    AT: "Austria",
    CH: "Switzerland",
    BR: "Brazil",
    MX: "Mexico",
    AR: "Argentina",
    RU: "Russia",
    UA: "Ukraine",
    TR: "Türkiye",
    AE: "United Arab Emirates",
    SA: "Saudi Arabia",
    IL: "Israel",
    ZA: "South Africa",
    NG: "Nigeria",
    KE: "Kenya",
    EG: "Egypt",
  },
  "zh-TW": {
    TW: "台灣",
    HK: "香港",
    JP: "日本",
    US: "美國",
    CN: "中國",
    KR: "韓國",
    SG: "新加坡",
    MY: "馬來西亞",
    TH: "泰國",
    VN: "越南",
    PH: "菲律賓",
    ID: "印尼",
    IN: "印度",
    AU: "澳洲",
    NZ: "紐西蘭",
    GB: "英國",
    CA: "加拿大",
    DE: "德國",
    FR: "法國",
    IT: "義大利",
    ES: "西班牙",
    NL: "荷蘭",
    SE: "瑞典",
    NO: "挪威",
    DK: "丹麥",
    FI: "芬蘭",
    PL: "波蘭",
    PT: "葡萄牙",
    AT: "奧地利",
    CH: "瑞士",
    BR: "巴西",
    MX: "墨西哥",
    AR: "阿根廷",
    RU: "俄羅斯",
    UA: "烏克蘭",
    TR: "土耳其",
    AE: "阿聯",
    SA: "沙烏地阿拉伯",
    IL: "以色列",
    ZA: "南非",
    NG: "奈及利亞",
    KE: "肯亞",
    EG: "埃及",
  },
};

/** `TW` → `台灣 TW`; codes outside the map (including `XX`) show the raw code. */
export function fmtCountry(code: string, lang: Lang): string {
  const name = COUNTRY_NAMES[lang][code];
  return name ? `${name} ${code}` : code;
}

/** Device/browser/OS vocabulary from Analytics Engine, in interface language. */
export function fmtDevice(value: string, lang: Lang): string {
  switch (value) {
    case "mobile":
      return lang === "zh-TW" ? "手機" : "Mobile";
    case "desktop":
      return lang === "zh-TW" ? "桌機" : "Desktop";
    case "tablet":
      return lang === "zh-TW" ? "平板" : "Tablet";
    default:
      return lang === "zh-TW" ? "其他" : "Other";
  }
}

export function fmtOs(value: string, lang: Lang): string {
  switch (value) {
    case "ios":
      return "iOS";
    case "android":
      return "Android";
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "linux":
      return "Linux";
    case "chromeos":
      return "ChromeOS";
    default:
      return lang === "zh-TW" ? "其他" : "Other";
  }
}

export function fmtBrowser(value: string, lang: Lang): string {
  switch (value) {
    case "chrome":
      return "Chrome";
    case "safari":
      return "Safari";
    case "firefox":
      return "Firefox";
    case "edge":
      return "Edge";
    case "samsung":
      return "Samsung Internet";
    case "opera":
      return "Opera";
    case "instagram":
      return lang === "zh-TW" ? "Instagram 內建" : "Instagram in-app";
    case "threads":
      return lang === "zh-TW" ? "Threads 內建" : "Threads in-app";
    case "line":
      return lang === "zh-TW" ? "LINE 內建" : "LINE in-app";
    case "facebook":
      return lang === "zh-TW" ? "Facebook 內建" : "Facebook in-app";
    case "tiktok":
      return lang === "zh-TW" ? "TikTok 內建" : "TikTok in-app";
    case "x":
      return "X";
    default:
      return lang === "zh-TW" ? "其他" : "Other";
  }
}
