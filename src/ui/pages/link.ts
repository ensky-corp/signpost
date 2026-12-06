/**
 * The single-link page: stats, time series, breakdowns with percentages, the edit form with
 * optimistic `version`, the UTM edit with the click-move preview, disable/enable and the delete
 * confirmation — matching the mockup (docs/signpost mock, link.html).
 */

import {
  type Breakdown,
  diffDays,
  isExpired,
  type Link,
  type Mount,
  type Period,
  type Timeseries,
  type UtmMovePreview,
  type UtmPreset,
} from "../../contract";
import { actionButton, errorBanner, freshMarker, pageShell, shortUrlLabel, statusPill, tagPills } from "../components";
import type { UiCtx } from "../context";
import { fmtBrowser, fmtCountry, fmtDay, fmtDevice, fmtInt, fmtOs, fmtPct } from "../format";
import { html, raw } from "../render";
import { type Flash, formFromLink, type UpdateFormValues, type UtmFormValues } from "../state";
import { breakdownBar, chartLegend, dailyChart } from "../svg";

export type BreakdownDimension = "country" | "referrer" | "device" | "browser" | "os";

export interface LinkPageData {
  link: Link;
  period: Period;
  series: Timeseries;
  breakdowns: Partial<Record<BreakdownDimension, Breakdown>>;
  breakdownFailures: readonly BreakdownDimension[];
  presets: readonly UtmPreset[];
  editOpen: boolean;
  utmOpen: boolean;
  utmValues: UtmFormValues;
  utmPreview: UtmMovePreview | null;
  utmPreviewError: string | null;
  updateError: string | null;
  formValues: UpdateFormValues | null;
  deleteConfirm: boolean;
  flash: Flash | null;
}

const option = (value: string, label: string, chosen: string) =>
  html`<option value="${value}"${value === chosen ? raw(" selected") : raw("")}>${label}</option>`;

const PERIODS: readonly Period[] = ["7d", "30d", "90d", "all"];
const periodLabel = (t: UiCtx["t"], period: Period) =>
  t(period === "7d" ? "period_7d" : period === "30d" ? "period_30d" : period === "90d" ? "period_90d" : "period_all");

// ----- Head, actions, edit and delete -------------------------------------------------------------------------------

function headSection(ctx: UiCtx, data: LinkPageData): string {
  const { link } = data;
  const shortUrl = shortUrlLabel(link, ctx.mounts as readonly Mount[]);
  const toggleForm = html`<form method="post" action="/links/${link.id}/toggle">
    <input type="hidden" name="version" value="${link.version}">
    <button class="btn" type="submit">${link.status === "active" ? ctx.t("link_disable") : ctx.t("link_enable")}</button>
  </form>`;
  const deleteForm = html`<form method="post" action="/links/${link.id}/delete">
    <input type="hidden" name="version" value="${link.version}">
    <button class="btn danger" type="submit">${ctx.t("link_delete")}</button>
  </form>`;
  return html`<div class="crumb"><a href="/links">${ctx.t("nav_links")}</a> / ${shortUrl}</div>
  <div class="head">
    <div>
      <div class="row"><span class="short">${shortUrl}</span>${statusPill(ctx, link)}${freshMarker(ctx, link.updated_at)}</div>
      <div class="target">→ ${link.target_url}</div>
    </div>
    <div class="row">
      ${actionButton(ctx, shortUrl, ctx.t("link_copy"))}
      <a class="btn" href="/links/${link.id}?period=${data.period}&edit=1">${ctx.t("link_edit")}</a>
      ${toggleForm}${deleteForm}
    </div>
  </div>`;
}

function deleteConfirmSection(ctx: UiCtx, data: LinkPageData): string {
  const { link } = data;
  return html`<section class="panel confirm" role="alertdialog" aria-label="${ctx.t("delete_h2")}">
    <h2>${ctx.t("delete_h2")}</h2>
    <p>${ctx.t("delete_body")}</p>
    <div class="actions">
      <a class="btn" href="/links/${link.id}?period=${data.period}">${ctx.t("delete_cancel")}</a>
      <form method="post" action="/links/${link.id}/delete">
        <input type="hidden" name="confirm" value="1">
        <input type="hidden" name="version" value="${link.version}">
        <button class="btn danger" type="submit">${ctx.t("delete_confirm")}</button>
      </form>
    </div>
  </section>`;
}

function editSection(ctx: UiCtx, data: LinkPageData, values: UpdateFormValues): string {
  const { link } = data;
  return html`<section class="panel" id="edit" aria-labelledby="edit-h">
    ${data.updateError === null ? raw("") : errorBanner(ctx, data.updateError)}
    <h2 id="edit-h">${ctx.t("edit_h2")}</h2>
    <form class="editform" method="post" action="/links/${link.id}/update">
      <input type="hidden" name="version" value="${values.version}">
      <label for="e-target">${ctx.t("edit_target")}
        <input id="e-target" name="target_url" class="mono" value="${values.target_url}"></label>
      <label for="e-tags">${ctx.t("edit_tags")}
        <input id="e-tags" name="tags" value="${values.tags}"></label>
      <label for="e-expires">${ctx.t("edit_expires")}
        <input id="e-expires" name="expires_day" type="date" value="${values.expires_day}"></label>
      <label class="wide"><input type="checkbox" name="clear_expires" value="1" ${values.clear_expires ? raw("checked") : raw("")}> ${ctx.t("edit_clear_expires")}</label>
      <label for="e-code">${ctx.t("meta_redirect")}
        <select id="e-code" name="redirect_code">${(["301", "302", "307", "308"] as const).map((code) =>
          option(
            code,
            code === "307" || code === "308" ? code : ctx.t(`redirect_${code}` as "redirect_302"),
            values.redirect_code,
          ),
        )}</select></label>
      <div class="actions">
        <a class="btn" href="/links/${link.id}?period=${data.period}">${ctx.t("edit_cancel")}</a>
        <button class="btn primary" type="submit">${ctx.t("edit_save")}</button>
      </div>
    </form>
  </section>`;
}

// ----- Meta and UTM -------------------------------------------------------------------------------------------------

function metaSection(ctx: UiCtx, data: LinkPageData): string {
  const { link } = data;
  const expired = isExpired(link, ctx.now.toISOString());
  const expiry =
    link.expires_at === null
      ? html`<dd>${ctx.t("meta_no_expiry")}</dd>`
      : html`<dd class="mono">${fmtDay(link.expires_at, ctx.tz)}${expired ? html` <span class="pill gone">${ctx.t("meta_expired")}</span>` : raw("")}</dd>`;
  const version = ctx.t("meta_version", { version: link.version });
  const redirectLabel = (code: 301 | 302 | 307 | 308) =>
    ctx.t(
      code === 301 ? "redirect_301" : code === 302 ? "redirect_302" : code === 307 ? "redirect_307" : "redirect_308",
    );
  return html`<section class="panel">
    <dl class="meta">
      <div><dt>${ctx.t("meta_tags")}</dt><dd>${tagPills(link.tags)}</dd></div>
      <div><dt>${ctx.t("meta_redirect")}</dt><dd>${redirectLabel(link.redirect_code)}</dd></div>
      <div><dt>${ctx.t("meta_expires")}</dt>${expiry}</div>
      <div><dt>${ctx.t("meta_created")}</dt><dd class="mono">${shortWho(link.created_by)} · ${fmtDay(link.created_at, ctx.tz)}</dd></div>
      <div><dt>${ctx.t("meta_updated")}</dt><dd class="mono">${shortWho(link.updated_by)} · ${fmtDay(link.updated_at, ctx.tz)} · ${version}</dd></div>
      ${
        link.external_ref === null
          ? raw("")
          : html`<div><dt>${ctx.t("meta_external_ref")}</dt><dd class="mono">${link.external_ref}</dd></div>`
      }
    </dl>
  </section>`;
}

/** `user:alice@example.com` → `alice@example.com` (shortened) for the meta panel. */
function shortWho(stored: string, max = 24): string {
  const i = stored.indexOf(":");
  const bare = i > 0 ? stored.slice(i + 1) : stored;
  return bare.length > max ? `${bare.slice(0, max - 1)}…` : bare;
}

function utmPanel(ctx: UiCtx, data: LinkPageData): string {
  const { link } = data;
  const field = (name: string, value: string | null, linked = false) =>
    html`<div><dt>${name}</dt><dd>${
      value === null
        ? html`<span class="muted">—</span>`
        : linked
          ? html`<a class="lk" href="/campaigns">${value}</a>`
          : value
    }</dd></div>`;
  const finalUrl = html`<div class="target">${ctx.t("utm_final", { url: link.final_url })}</div>`;
  return html`<section class="panel">
    <div class="row page-head"><h2>UTM</h2><a class="btn" href="/links/${link.id}?period=${data.period}&utm=1">${ctx.t("link_edit_utm")}</a></div>
    <dl class="utmgrid">
      ${field("utm_source", link.utm_source)}
      ${field("utm_medium", link.utm_medium)}
      ${field("utm_campaign", link.utm_campaign, true)}
      ${field("utm_term", link.utm_term)}
      ${field("utm_content", link.utm_content)}
    </dl>
    ${finalUrl}
  </section>`;
}

function utmEditSection(ctx: UiCtx, data: LinkPageData): string {
  const { link } = data;
  const values = data.utmValues;
  const preview = (() => {
    if (data.utmPreviewError !== null) {
      return html`<div class="errbox" role="alert">${ctx.t("utm_preview_error", { message: data.utmPreviewError })}</div>`;
    }
    if (data.utmPreview === null) return raw("");
    const moves = data.utmPreview.moves.map((move) => {
      const dimension = ctx.t(
        move.dimension === "campaign"
          ? "dimension_campaign"
          : move.dimension === "source"
            ? "dimension_source"
            : "dimension_medium",
      );
      const show = (value: string | null) => (value === null ? ctx.t("utm_preview_unnamed") : value);
      return html`<li><b>${dimension}</b>: ${show(move.from)} → ${show(move.to)}</li>`;
    });
    return html`<div class="panel utm-preview" role="status">
      <h3>${ctx.t("utm_preview_title")}</h3>
      <p class="note">${ctx.t("utm_preview_clicks", { clicks: fmtInt(data.utmPreview.clicks, ctx.lang) })}</p>
      ${moves.length === 0 ? html`<p>${ctx.t("utm_preview_none")}</p>` : html`<ul class="moves">${moves}</ul>`}
    </div>`;
  })();
  return html`<section class="panel" id="utm-edit" aria-labelledby="utm-edit-h">
    <h2 id="utm-edit-h">${ctx.t("utm_edit_h2")}</h2>
    ${preview}
    <form class="utm-edit" method="post" action="/links/${link.id}/update">
      <input type="hidden" name="utm_present" value="1">
      <input type="hidden" name="version" value="${link.version}">
      <div class="fields">
        <label for="u-preset">${ctx.t("utm_preset_label")}
          <select id="u-preset" name="utm_preset">
            <option value="">${ctx.t("create_preset_none")}</option>
            ${data.presets.map((preset) => option(preset.name, preset.name, values.utm_preset))}
          </select></label>
        <label for="u-us">source<input id="u-us" name="utm_source" class="mono" value="${values.utm_source}"></label>
        <label for="u-um">medium<input id="u-um" name="utm_medium" class="mono" value="${values.utm_medium}"></label>
        <label for="u-uc">campaign<input id="u-uc" name="utm_campaign" class="mono" value="${values.utm_campaign}"></label>
        <label for="u-ut">term<input id="u-ut" name="utm_term" class="mono" value="${values.utm_term}"></label>
        <label for="u-ux">content<input id="u-ux" name="utm_content" class="mono" value="${values.utm_content}"></label>
      </div>
      <div class="actions">
        <button class="btn" type="submit" formaction="/links/${link.id}/utm">${ctx.t("utm_preview_btn")}</button>
        <a class="btn" href="/links/${link.id}?period=${data.period}">${ctx.t("edit_cancel")}</a>
        <button class="btn primary" type="submit">${ctx.t("edit_save")}</button>
      </div>
    </form>
  </section>`;
}

// ----- Stats --------------------------------------------------------------------------------------------------------

function periodSwitch(ctx: UiCtx, data: LinkPageData): string {
  return html`<div class="row page-head">
    <h2>${ctx.t("stats_h2")}</h2>
    <div class="seg" role="group" aria-label="${ctx.t("stats_period_aria")}">${PERIODS.map((period) =>
      period === data.period
        ? html`<a href="/links/${data.link.id}?period=${period}" aria-current="true">${periodLabel(ctx.t, period)}</a>`
        : html`<a href="/links/${data.link.id}?period=${period}">${periodLabel(ctx.t, period)}</a>`,
    )}</div>
  </div>`;
}

function statTiles(ctx: UiCtx, data: LinkPageData): string {
  const { lang } = ctx;
  const points = data.series.points;
  const clicks = points.reduce((n, p) => n + p.clicks, 0);
  const bots = points.reduce((n, p) => n + p.bot_clicks, 0);
  const days = Math.max(diffDays(data.series.range.from, data.series.range.to) + 1, 1);
  const avg = clicks / days;
  const share = fmtPct(bots, clicks + bots);
  const tileOf = (
    label: string,
    breakdown: Breakdown | undefined,
    labelOf: (key: string) => string,
    smallValue = false,
  ) => {
    const top = breakdown?.items[0];
    return html`<div class="tile"><span>${label}</span><b${smallValue ? raw(' class="ref"') : raw("")}>${top === undefined ? "—" : labelOf(top.key)}</b><span>${
      breakdown === undefined || top === undefined
        ? ctx.t("bd_unavailable")
        : `${fmtPct(top.count, breakdown.total)} · ${fmtInt(top.count, lang)}`
    }</span></div>`;
  };
  const countryTile = tileOf(ctx.t("tile_top_country"), data.breakdowns.country, (key) =>
    key === "XX" ? ctx.t("country_unknown") : fmtCountry(key, lang),
  );
  const referrerTile = tileOf(
    ctx.t("tile_top_referrer"),
    data.breakdowns.referrer,
    (key) => (key === "" ? ctx.t("tile_direct") : key),
    true,
  );
  return html`<section class="tiles">
    ${html`<div class="tile"><span>${ctx.t("tile_clicks")}</span><b>${fmtInt(clicks, lang)}</b><span>${ctx.t("tile_daily_avg", { avg: fmtInt(Math.round(avg), lang) })}</span></div>`}
    ${html`<div class="tile"><span>${ctx.t("tile_bots")}</span><b>${fmtInt(bots, lang)}</b><span>${ctx.t("tile_bot_share", { pct: share })}</span></div>`}
    ${countryTile}${referrerTile}
  </section>`;
}

/** One breakdown panel: bars with widths relative to the top item, percentages of the panel's own total. */
function breakdownPanel(ctx: UiCtx, title: string, breakdown: Breakdown | undefined): string {
  const { lang } = ctx;
  if (breakdown === undefined) {
    return html`<div class="panel"><h2>${title}</h2><p class="note">${ctx.t("bd_unavailable")}</p></div>`;
  }
  const top = breakdown.items[0]?.count ?? 0;
  const rows = breakdown.items.map((item) => {
    const label =
      breakdown.dimension === "country"
        ? item.key === "XX"
          ? ctx.t("country_unknown")
          : fmtCountry(item.key, lang)
        : breakdown.dimension === "referrer"
          ? item.key === ""
            ? ctx.t("referrer_direct")
            : item.key
          : breakdown.dimension === "device"
            ? fmtDevice(item.key, lang)
            : breakdown.dimension === "browser"
              ? fmtBrowser(item.key, lang)
              : fmtOs(item.key, lang);
    return html`<div class="bar"><span>${label}</span><span class="t">${raw(breakdownBar(item.count, top))}</span><span class="v">${fmtPct(item.count, breakdown.total)}</span></div>`;
  });
  if (breakdown.other > 0) {
    rows.push(
      html`<div class="bar"><span>${ctx.t("bd_other")}</span><span class="t">${raw(breakdownBar(breakdown.other, top))}</span><span class="v">${fmtPct(breakdown.other, breakdown.total)}</span></div>`,
    );
  }
  return html`<div class="panel"><h2>${title}</h2>${
    breakdown.clamped ? html`<p class="note">${ctx.t("bd_clamped")}</p>` : raw("")
  }<div class="bars">${rows}</div></div>`;
}

function breakdownsSection(ctx: UiCtx, data: LinkPageData): string {
  return html`<section class="bd">
    ${breakdownPanel(ctx, ctx.t("bd_country"), data.breakdowns.country)}
    ${breakdownPanel(ctx, ctx.t("bd_referrer"), data.breakdowns.referrer)}
    ${breakdownPanel(ctx, ctx.t("bd_device"), data.breakdowns.device)}
    ${breakdownPanel(ctx, ctx.t("bd_browser"), data.breakdowns.browser)}
    ${breakdownPanel(ctx, ctx.t("bd_os"), data.breakdowns.os)}
  </section>`;
}

function chartPanel(ctx: UiCtx, data: LinkPageData): string {
  return html`<section class="panel">
    <div class="row page-head chart-head"><h2>${ctx.t("link_chart_title")}</h2>${chartLegend(ctx.t)}</div>
    <div class="scroll">${raw(dailyChart(data.series.points, ctx.lang, ctx.t("link_chart_aria")))}</div>
  </section>`;
}

// ----- Page ---------------------------------------------------------------------------------------------------------

export function renderLinkPage(ctx: UiCtx, data: LinkPageData): string {
  const values = data.formValues ?? formValuesOf(ctx, data);
  const content = html`
  ${headSection(ctx, data)}
  ${data.deleteConfirm ? deleteConfirmSection(ctx, data) : raw("")}
  ${data.editOpen ? editSection(ctx, data, values) : raw("")}
  ${metaSection(ctx, data)}
  ${utmPanel(ctx, data)}
  ${data.utmOpen ? utmEditSection(ctx, data) : raw("")}
  ${periodSwitch(ctx, data)}
  ${statTiles(ctx, data)}
  ${chartPanel(ctx, data)}
  ${breakdownsSection(ctx, data)}`;
  return pageShell(ctx, { title: shortUrlLabel(data.link, ctx.mounts), current: "links", flash: data.flash }, content);
}

/** Edit form values when no form was submitted: from the link itself. */
function formValuesOf(ctx: UiCtx, data: LinkPageData): UpdateFormValues {
  const fromLink = formFromLink(data.link, ctx.tz);
  return data.editOpen ? fromLink : { ...fromLink, utm: data.utmValues };
}
