/**
 * The campaigns page: summary tiles, the report table grouped by the links' current UTM values and
 * the drill-down detail for one group (source/medium bars, utm_content bars, the group's links) —
 * matching the mockup (docs/signpost mock, campaigns.html).
 */

import { type CampaignDetail, type CampaignReport, dayOf, type Period } from "../../contract";
import { errorBanner, pageShell, statusPill } from "../components";
import type { UiCtx } from "../context";
import { fmtInt, fmtMonthDay, fmtPct } from "../format";
import { html, raw } from "../render";
import { type CampaignsState, campaignsQuery, type Flash } from "../state";
import { breakdownBar, trendSparkline } from "../svg";

export interface CampaignsPageData {
  report: CampaignReport;
  detail: CampaignDetail | null;
  detailError: string | null;
  state: CampaignsState;
  flash: Flash | null;
}

const PERIODS: readonly Period[] = ["7d", "30d", "90d", "all"];
const periodLabel = (t: UiCtx["t"], period: Period) =>
  t(period === "7d" ? "period_7d" : period === "30d" ? "period_30d" : period === "90d" ? "period_90d" : "period_all");

const dimensionLabel = (t: UiCtx["t"], group: CampaignsState["group"]) =>
  t(group === "campaign" ? "dimension_campaign" : group === "source" ? "dimension_source" : "dimension_medium");

/** Segmented control rendered as links (same style as the link page's period switch). */
function seg(links: readonly { label: string; href: string; current: boolean; aria: string }[]): string {
  return html`<div class="seg" role="group" aria-label="${links[0]?.aria ?? ""}">${links.map(
    (link) => html`<a href="${link.href}"${link.current ? raw(' aria-current="true"') : raw("")}>${link.label}</a>`,
  )}</div>`;
}

function headSection(ctx: UiCtx, state: CampaignsState): string {
  const groupSeg = seg(
    (["campaign", "source", "medium"] as const).map((group) => ({
      label: dimensionLabel(ctx.t, group),
      href: `/campaigns${campaignsQuery({ group, period: state.period, key: null })}`,
      current: group === state.group,
      aria: ctx.t("cmp_group_aria"),
    })),
  );
  const periodSeg = seg(
    PERIODS.map((period) => ({
      label: periodLabel(ctx.t, period),
      href: `/campaigns${campaignsQuery({ group: state.group, period, key: null })}`,
      current: period === state.period,
      aria: ctx.t("filter_period_aria"),
    })),
  );
  const csvHref = `/campaigns/export.csv${campaignsQuery(state)}`;
  return html`<div class="row page-head">
    <h1>${ctx.t("campaigns_title")}</h1>
    <div class="row">${groupSeg}${periodSeg}<a class="btn" href="${csvHref}">${ctx.t("export_csv")}</a></div>
  </div>`;
}

function summaryTiles(ctx: UiCtx, report: CampaignReport, state: CampaignsState): string {
  const { summary } = report;
  const share = fmtPct(summary.grouped_clicks, summary.total_clicks);
  return html`<section class="tiles" aria-label="${ctx.t("campaigns_title")}">
    <div class="tile"><span>${ctx.t("cmp_tile_groups")}</span><b>${fmtInt(summary.groups_with_clicks, ctx.lang)}</b><span>${periodLabel(ctx.t, state.period)}</span></div>
    <div class="tile"><span>${ctx.t("cmp_tile_clicks")}</span><b>${fmtInt(summary.grouped_clicks, ctx.lang)}</b><span>${ctx.t("cmp_tile_clicks_sub", { pct: share })}</span></div>
    <div class="tile"><span>${ctx.t("cmp_tile_no_utm")}</span><b>${fmtInt(summary.links_without_utm, ctx.lang)}</b><span><a class="lk" href="/links?utm=none&status=all">${ctx.t("cmp_fix_utm")}</a></span></div>
  </section>`;
}

/** The label for a group's last click day: "today" / "yesterday" / `12/6`; null when the group never had a click. */
function lastClickLabel(ctx: UiCtx, day: string | null): string | null {
  if (day === null) return null;
  const today = dayOf(ctx.now, ctx.tz);
  const yesterday = dayOf(new Date(ctx.now.getTime() - 86_400_000), ctx.tz);
  return day === today ? ctx.t("cmp_today") : day === yesterday ? ctx.t("cmp_yesterday") : fmtMonthDay(day, ctx.lang);
}

function pairLabel(pair: { source: string | null; medium: string | null }): string {
  return `${pair.source ?? "—"} / ${pair.medium ?? "—"}`;
}

/** The detail table shows the short URL without the scheme, like the links list does. */
function shortLabel(shortUrl: string): string {
  return shortUrl.replace(/^https:\/\//, "");
}

function reportTable(ctx: UiCtx, data: CampaignsPageData): string {
  const { report, state } = data;
  const head = html`<thead><tr>
    <th>${dimensionLabel(ctx.t, state.group)}</th>
    <th>${ctx.t("th_source_medium")}</th>
    <th class="r">${ctx.t("cmp_links_count")}</th>
    <th class="r">${ctx.t("th_clicks")}</th>
    <th>${ctx.t("th_trend")}</th>
    <th>${ctx.t("cmp_last_click")}</th>
  </tr></thead>`;
  if (report.rows.length === 0) {
    return html`<section class="panel">
      <div class="scroll"><table>${head}</table></div>
      <p class="note">${ctx.t("cmp_empty")}</p>
    </section>`;
  }
  const rows = report.rows.map((row) => {
    const key = row.key ?? ctx.t("cmp_group_none");
    const href = `/campaigns${campaignsQuery({ ...state, key: row.key ?? "" })}`;
    const lastClick = lastClickLabel(ctx, row.last_click_day);
    // The mockup highlights the row whose group the drill-down below shows.
    const selected = state.key !== null && row.key === state.key ? raw(' class="sel"') : raw("");
    return html`<tr${selected}>
      <td class="mono"><a class="lk" href="${href}">${key}</a></td>
      <td class="mono muted">${
        row.pairs.length === 0 ? html`<span class="muted">—</span>` : row.pairs.map(pairLabel).join(" · ")
      }</td>
      <td class="r num">${fmtInt(row.link_count, ctx.lang)}</td>
      <td class="r num">${fmtInt(row.clicks, ctx.lang)}</td>
      <td>${raw(trendSparkline(row.trend))}</td>
      <td class="muted">${lastClick === null ? html`<span class="muted">—</span>` : lastClick}</td>
    </tr>`;
  });
  return html`<section class="panel">
    <div class="scroll"><table>${head}<tbody>${rows}</tbody></table></div>
  </section>`;
}

/** One bar row: label, stretched SVG bar (no inline style, so the CSP holds) and the count. */
function bar(ctx: UiCtx, label: string, count: number, top: number): string {
  return html`<div class="bar"><span class="mono">${label}</span><span class="t">${raw(
    breakdownBar(count, top),
  )}</span><span class="v num">${fmtInt(count, ctx.lang)}</span></div>`;
}

function detailSection(ctx: UiCtx, detail: CampaignDetail): string {
  const heading = detail.key ?? ctx.t("cmp_group_none");
  const since =
    detail.first_created_at === null
      ? raw("")
      : html`<span class="muted">${ctx.t("cmp_detail_from", {
          links: fmtInt(detail.link_count, ctx.lang),
          day: fmtMonthDay(dayOf(new Date(detail.first_created_at), ctx.tz), ctx.lang),
        })}</span>`;
  const topSourceMedium = detail.by_source_medium[0]?.clicks ?? 0;
  const sourceMediumBars = detail.by_source_medium.map((entry) =>
    bar(ctx, `${entry.source ?? "—"} / ${entry.medium ?? "—"}`, entry.clicks, topSourceMedium),
  );
  const shownContent = detail.by_content.slice(0, 4);
  const restContent = detail.by_content.slice(4);
  const topContent = shownContent[0]?.clicks ?? 0;
  const contentBars = shownContent.map((entry) =>
    bar(ctx, entry.content ?? ctx.t("cmp_group_none"), entry.clicks, topContent),
  );
  if (restContent.length > 0) {
    contentBars.push(
      bar(
        ctx,
        ctx.t("cmp_content_other", { count: restContent.length }),
        restContent.reduce((n, entry) => n + entry.clicks, 0),
        topContent,
      ),
    );
  }
  const linkRows = detail.links.map((link) => {
    const pill = statusPill(ctx, {
      status: link.status,
      deleted_at: link.deleted ? "1970-01-01T00:00:00.000Z" : null,
    });
    return html`<tr>
      <td class="mono"><a class="lk" href="/links/${link.id}">${shortLabel(link.short_url)}</a></td>
      <td class="mono muted">${link.utm_content ?? "—"}</td>
      <td class="r num">${fmtInt(link.clicks, ctx.lang)}</td>
      <td>${pill}</td>
    </tr>`;
  });
  return html`<div class="row page-head detail-head"><h2 class="mono">${heading}</h2>${since}</div>
  <div class="split">
    <section class="panel">
      <h2>${ctx.t("cmp_by_source_medium")}</h2>
      <div class="bars">${
        sourceMediumBars.length === 0 ? html`<p class="note">${ctx.t("cmp_empty")}</p>` : sourceMediumBars
      }</div>
      <h2 class="content-head">${ctx.t("cmp_by_content")}</h2>
      <div class="bars">${
        contentBars.length === 0 ? html`<p class="note">${ctx.t("cmp_empty")}</p>` : contentBars
      }</div>
    </section>
    <section class="panel">
      <div class="scroll"><table class="small">
        <thead><tr><th>${ctx.t("th_short")}</th><th>${ctx.t("th_utm_content")}</th><th class="r">${ctx.t("th_clicks")}</th><th>${ctx.t("th_status")}</th></tr></thead>
        <tbody>${linkRows}</tbody>
      </table></div>
    </section>
  </div>`;
}

/** Page for one campaigns view; `detail === null` with `detailError === null` means no drill-down selected. */
export function renderCampaignsPage(ctx: UiCtx, data: CampaignsPageData): string {
  const content = html`${headSection(ctx, data.state)}
  ${summaryTiles(ctx, data.report, data.state)}
  ${reportTable(ctx, data)}
  ${
    data.detailError === null
      ? data.detail === null
        ? raw("")
        : detailSection(ctx, data.detail)
      : html`<section class="panel">${errorBanner(ctx, data.detailError)}</section>`
  }`;
  return pageShell(ctx, { title: ctx.t("campaigns_title"), current: "campaigns", flash: data.flash }, content);
}
