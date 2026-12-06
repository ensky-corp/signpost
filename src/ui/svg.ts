/**
 * Server-rendered SVG charts, following the design mockups. All output is built from numbers and
 * fixed markup (no user data), so it is safe to interpolate as escaped HTML.
 */
import type { DailyPoint } from "../contract";
import { fmtInt, fmtMonthDay } from "./format";
import type { Lang, Translate } from "./i18n";
import { html } from "./render";

/** Smallest nice ceiling (steps of 1/2/2.5/5 × 10^k) at or above `value`; 0 stays 0. */
function niceCeil(value: number): number {
  if (value <= 0) return 0;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * power >= value) return step * power;
  }
  return 10 * power;
}

/** 14-day trend sparkline for table rows (80×24). */
export function trendSparkline(points: readonly number[]): string {
  const width = 80;
  const height = 24;
  const max = Math.max(...points, 1);
  const coords = points.map((value, i) => `${(i * width) / (points.length - 1)},${22 - (value / max) * 20}`).join(" ");
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true"><polyline points="${coords}" fill="none" stroke="var(--sign)" stroke-width="1.6"/></svg>`;
}

const CHART_W = 1060;
const CHART_H = 180;
const CHART_LEFT = 40;
const CHART_BOTTOM = 24;
const CHART_TOP = 8;

/**
 * Stacked bar chart of daily clicks (people) and crawler hits, in the mockup's style:
 * 4 gridlines with nice round values, day labels every 5th day (and on the last day).
 */
export function dailyChart(points: readonly DailyPoint[], lang: Lang, chartAria: string): string {
  const n = points.length;
  const bw = (CHART_W - CHART_LEFT - 8) / Math.max(n, 1);
  const peak = Math.max(...points.map((p) => p.clicks + p.bot_clicks), 0);
  // An empty range shows a flat baseline and day labels only.
  const empty = peak === 0;
  // Three divisions, so each gridline step is a nice value: peak 270 → step 100, top line 300.
  const step = niceCeil(peak / 3) || 1;
  const gridMax = step * 3 || 1;
  const plot = (value: number) => CHART_H - CHART_BOTTOM - (value / gridMax) * (CHART_H - CHART_BOTTOM - CHART_TOP);

  let out = "";
  if (empty) {
    const y = CHART_H - CHART_BOTTOM;
    out += `<line x1="${CHART_LEFT}" x2="${CHART_W - 8}" y1="${y}" y2="${y}" stroke="var(--line)"/>`;
  } else {
    for (let v = 0; v <= gridMax; v += step) {
      const y = plot(v);
      out += `<line x1="${CHART_LEFT}" x2="${CHART_W - 8}" y1="${y}" y2="${y}" stroke="var(--line)"/>`;
      out += `<text x="${CHART_LEFT - 6}" y="${y + 4}" text-anchor="end">${fmtInt(v, lang)}</text>`;
    }
  }
  points.forEach((point, i) => {
    const total = point.clicks + point.bot_clicks;
    if (total > 0) {
      const x = CHART_LEFT + i * bw + 2;
      const w = Math.max(bw - 4, 1);
      const hh = (point.clicks / gridMax) * (CHART_H - CHART_BOTTOM - CHART_TOP);
      const hb = (point.bot_clicks / gridMax) * (CHART_H - CHART_BOTTOM - CHART_TOP);
      const y0 = CHART_H - CHART_BOTTOM;
      out += `<rect x="${x}" y="${y0 - hh}" width="${w}" height="${hh}" fill="var(--sign)" rx="1"/>`;
      out += `<rect x="${x}" y="${y0 - hh - hb}" width="${w}" height="${hb}" fill="var(--bot)" rx="1"/>`;
    }
    if (i % 5 === 0 || i === n - 1) {
      const x = CHART_LEFT + i * bw + bw / 2;
      out += `<text x="${x}" y="${CHART_H - 6}" text-anchor="middle">${fmtMonthDay(point.day, lang)}</text>`;
    }
  });
  return `<svg viewBox="0 0 ${CHART_W} ${CHART_H}" role="img" aria-label="${chartAria}" class="chart"><title>${chartAria}</title>${out}</svg>`;
}

/**
 * One breakdown row's bar: a stretched SVG (no inline style attribute, so the strict CSP holds).
 * Width is relative to the top item's count, guarded against zero.
 */
export function breakdownBar(count: number, top: number): string {
  const width = top > 0 ? (count / top) * 100 : 0;
  return `<svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect x="0" y="0" width="${width}" height="8"/></svg>`;
}

/** The legend markup shared by both pages (fixed markup + catalogue text, so it is trusted). */
export function chartLegend(t: Translate): string {
  return html`<div class="legend"><span><i class="sw-human"></i>${t("legend_clicks")}</span><span><i class="sw-bot"></i>${t("legend_bots")}</span></div>`;
}
