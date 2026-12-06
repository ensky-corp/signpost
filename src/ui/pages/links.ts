/**
 * The links overview page: 7-day tiles, 30-day chart, the create form and the filtered list —
 * matching the mockup (docs/signpost mock, links.html) in layout, components and copy.
 */

import {
  buildFinalUrl,
  type LinkFacets,
  type LinkListItem,
  type Mount,
  type Overview,
  type Page,
  pickUtm,
  type UtmPreset,
} from "../../contract";
import { errorBanner, linkRow, pageShell, tile, tileClicks } from "../components";
import type { UiCtx } from "../context";
import { fmtInt } from "../format";
import { html, raw } from "../render";
import { type CreateFormState, type FiltersState, type Flash, filtersQuery, type SavePresetState } from "../state";
import { chartLegend, dailyChart } from "../svg";

export interface LinksPageData {
  overview: Overview;
  list: Page<LinkListItem>;
  facets: LinkFacets;
  presets: UtmPreset[];
  filters: FiltersState;
  create: CreateFormState;
  /** Open "save as preset" panel from the create form, if the flow asked for it. */
  savePreset: SavePresetState | null;
  flash: Flash | null;
}

/** `<option value=... selected>`; `raw` marks the trusted attribute fragment. */
const option = (value: string, label: string, chosen: string) =>
  html`<option value="${value}"${value === chosen ? raw(" selected") : raw("")}>${label}</option>`;

const issueMark = (message: string | undefined) =>
  message === undefined ? raw("") : html`<span class="marker">${message}</span>`;

// ----- Create form --------------------------------------------------------------------------------------------------

const datalist = (id: string, values: readonly string[]) =>
  values.length === 0
    ? raw("")
    : html`<datalist id="${id}">${values.map((value) => html`<option value="${value}">`)}</datalist>`;

function createForm(ctx: UiCtx, presets: readonly UtmPreset[], facets: LinkFacets, form: CreateFormState): string {
  const { values, error, issues } = form;
  const issueFor = (field: string) => issues.find((issue) => issue.path === field)?.message;
  const defaultMount =
    ctx.mounts.find((m) => m.host === values.host) ??
    (ctx.settings.defaults.host !== null ? ctx.mounts.find((m) => m.host === ctx.settings.defaults.host) : undefined) ??
    ctx.mounts[0];
  const chosenMount = defaultMount === undefined ? "" : `${defaultMount.host}${defaultMount.prefix}`;
  const utm = pickUtm({
    utm_source: values.utm_source || null,
    utm_medium: values.utm_medium || null,
    utm_campaign: values.utm_campaign || null,
    utm_term: values.utm_term || null,
    utm_content: values.utm_content || null,
  });
  let preview: string;
  if (values.target_url === "") {
    preview = html`<span class="note">${ctx.t("create_final_none")}</span>`;
  } else {
    try {
      const finalUrl = buildFinalUrl(values.target_url, utm);
      const mark = finalUrl.indexOf("?");
      preview =
        mark === -1
          ? html`<span class="final">→ ${finalUrl}</span>`
          : html`<span class="final">→ ${finalUrl.slice(0, mark)}<mark>${finalUrl.slice(mark + 1)}</mark></span>`;
    } catch {
      preview = html`<span class="final">→ ${values.target_url}</span>`;
    }
  }
  const shortPreview = chosenMount === "" ? "—" : `${chosenMount}${values.path === "" ? "…" : values.path}`;
  const mountOptions = (ctx.mounts as readonly Mount[]).map((m) => ({
    value: `${m.host}${m.prefix}`,
    label: `${m.host}${m.prefix}`,
  }));
  return html`<section class="panel" id="create" aria-labelledby="new">
    ${error === null ? raw("") : errorBanner(ctx, error)}
    <div class="row page-head"><h2 id="new">${ctx.t("create_h2")}</h2></div>
    <form class="create" method="post" action="/links">
      <label for="f-mount">${ctx.t("create_mount")}${issueMark(issueFor("host"))}
        <select id="f-mount" name="host">${mountOptions.map((o) => option(o.value, o.label, chosenMount))}</select></label>
      <label for="f-path">${ctx.t("create_path")}${issueMark(issueFor("path"))}
        <input id="f-path" name="path" class="mono" value="${values.path}" placeholder="${ctx.t("create_path_ph")}"></label>
      <label for="f-target">${ctx.t("create_target")}${issueMark(issueFor("target_url"))}
        <input id="f-target" name="target_url" class="mono" value="${values.target_url}" placeholder="https://"></label>
      <fieldset class="utm"><legend>${ctx.t("create_utm_legend")}</legend>
        <div class="preset"><label for="f-preset">${ctx.t("create_preset")}
          <select id="f-preset" name="utm_preset">
            <option value="">${ctx.t("create_preset_none")}</option>
            ${presets.map((preset) => option(preset.name, preset.name, values.utm_preset))}
          </select></label><button class="btn" type="submit" formaction="/links/save-preset">${ctx.t("save_preset_btn")}</button></div>
        <label for="f-us">source${issueMark(issueFor("utm_source"))}
          <input id="f-us" name="utm_source" class="mono" value="${values.utm_source}" list="dl-src"></label>
        <label for="f-um">medium${issueMark(issueFor("utm_medium"))}
          <input id="f-um" name="utm_medium" class="mono" value="${values.utm_medium}" list="dl-med"></label>
        <label for="f-uc">campaign${issueMark(issueFor("utm_campaign"))}
          <input id="f-uc" name="utm_campaign" class="mono" value="${values.utm_campaign}" list="dl-cmp"></label>
        <label for="f-ut">term<input id="f-ut" name="utm_term" class="mono" value="${values.utm_term}" placeholder="${ctx.t("blank_ph")}"></label>
        <label for="f-ux">content<input id="f-ux" name="utm_content" class="mono" value="${values.utm_content}" placeholder="${ctx.t("blank_ph")}"></label>
        ${datalist("dl-src", facets.sources)}
        ${datalist("dl-med", facets.mediums)}
        ${datalist("dl-cmp", facets.campaigns)}
      </fieldset>
      <div class="opts">
        <label for="f-tags">${ctx.t("create_tags")}${issueMark(issueFor("tags"))}
          <input id="f-tags" name="tags" value="${values.tags}" placeholder="${ctx.t("create_tags_ph")}"></label>
        <label for="f-expires">${ctx.t("create_expires")}${issueMark(issueFor("expires_at"))}
          <input id="f-expires" name="expires_day" type="date" value="${values.expires_day}"></label>
        <label for="f-code">${ctx.t("create_redirect")}
          <select id="f-code" name="redirect_code">
            <option value="302">${ctx.t("redirect_302")}</option>
            <option value="301">${ctx.t("redirect_301")}</option>
            <option value="307">307</option>
            <option value="308">308</option>
          </select></label>
      </div>
      <div class="result">
        <div><span class="mono" id="preview-short">${shortPreview}</span>${preview}</div>
        <button class="btn primary" type="submit">${ctx.t("create_submit")}</button>
      </div>
    </form>
  </section>`;
}

// ----- Filters and list ---------------------------------------------------------------------------------------------

function selectField(
  id: string,
  name: string,
  aria: string,
  options: readonly { value: string; label: string }[],
  current: string,
  allLabel?: string,
): string {
  return html`<select id="${id}" name="${name}" aria-label="${aria}">
    ${allLabel === undefined ? raw("") : html`<option value="">${allLabel}</option>`}
    ${options.map((o) => option(o.value, o.label, current))}
  </select>`;
}

function filtersForm(ctx: UiCtx, filters: FiltersState, facets: LinkFacets): string {
  const { t } = ctx;
  const statuses = [
    { value: "active", label: t("status_active") },
    { value: "disabled", label: t("status_disabled") },
    { value: "deleted", label: t("status_deleted") },
    { value: "all", label: t("status_all") },
  ];
  const periods = (["7d", "30d", "90d", "all"] as const).map((period) => ({
    value: period,
    label: t(
      period === "7d" ? "period_7d" : period === "30d" ? "period_30d" : period === "90d" ? "period_90d" : "period_all",
    ),
  }));
  const sorts = [
    { value: "created_at:desc", label: t("sort_created_desc") },
    { value: "created_at:asc", label: t("sort_created_asc") },
    { value: "updated_at:desc", label: t("sort_updated_desc") },
    { value: "path:asc", label: t("sort_path_asc") },
    { value: "clicks:desc", label: t("sort_clicks_desc") },
  ];
  const utmOptions = [
    { value: "any", label: t("utm_any") },
    { value: "none", label: t("utm_none") },
  ];
  return html`<form method="get" action="/links" class="filters">
    <input id="f-q" name="q" placeholder="${t("filter_search_ph")}" aria-label="${t("filter_search_aria")}" value="${filters.q ?? ""}">
    ${selectField(
      "f-fm",
      "host",
      t("filter_mount_aria"),
      (ctx.mounts as readonly Mount[]).map((m) => ({ value: m.host, label: `${m.host}${m.prefix}` })),
      filters.host ?? "",
      t("filter_mount_all"),
    )}
    ${selectField(
      "f-fc",
      "utm_campaign",
      t("filter_campaign_aria"),
      facets.campaigns.map((c) => ({ value: c, label: c })),
      filters.campaign ?? "",
      t("filter_campaign_all"),
    )}
    ${selectField(
      "f-ft",
      "tag",
      t("filter_tag_aria"),
      facets.tags.map((tag) => ({ value: tag, label: tag })),
      filters.tag ?? "",
      t("filter_tag_all"),
    )}
    ${selectField("f-fs", "status", t("filter_status_aria"), statuses, filters.status)}
    ${selectField("f-frm", "period", t("filter_period_aria"), periods, filters.period ?? "7d")}
    ${selectField("f-fu", "utm", t("filter_utm_aria"), utmOptions, filters.utm ?? "", t("utm_all"))}
    ${selectField("f-fsort", "sort", t("filter_sort_aria"), sorts, filters.sort)}
    <button class="btn" type="submit">${t("filter_apply")}</button>
  </form>`;
}

function linksSection(ctx: UiCtx, list: Page<LinkListItem>, filters: FiltersState, facets: LinkFacets): string {
  const { t } = ctx;
  if (list.items.length === 0) {
    return html`<section class="panel" aria-labelledby="list">
      <h2 id="list">${t("list_h2")}</h2>
      <div>${filtersForm(ctx, filters, facets)}</div>
      <p class="note">${t("list_empty")}</p>
    </section>`;
  }
  const head = html`<thead><tr>
    <th>${t("th_short")}</th><th>${t("th_target")}</th><th>${t("th_campaign")}</th><th>${t("th_tags")}</th>
    <th class="r">${t("th_clicks")}</th><th>${t("th_trend")}</th><th>${t("th_status")}</th><th>${t("th_creator")}</th>
  </tr></thead>`;
  const rows = list.items.map((item) => linkRow(ctx, item, ctx.mounts as readonly Mount[]));
  const next =
    list.next_cursor === null
      ? raw("")
      : html`<div class="pagenav"><a class="lk" href="/links${filtersQuery(filters, { cursor: list.next_cursor })}">${t("next_page")} →</a></div>`;
  return html`<section class="panel" aria-labelledby="list">
    <div class="list-head"><h2 id="list">${t("list_h2")}</h2>${filtersForm(ctx, filters, facets)}</div>
    <div class="scroll"><table>${head}<tbody>${rows}</tbody></table></div>
    <div class="list-foot">${next}</div>
  </section>`;
}

// ----- Save as preset -----------------------------------------------------------------------------------------------

/** The in-page naming panel shown when the create form's "Save as preset" button is used without a name. */
function savePresetPanel(ctx: UiCtx, state: SavePresetState): string {
  const v = state.values;
  const hidden = (name: keyof Omit<SavePresetState["values"], "name">) =>
    html`<input type="hidden" name="${name}" value="${v[name]}">`;
  return html`<section class="panel" id="save-preset" aria-labelledby="save-preset-h">
    ${state.error === null ? raw("") : errorBanner(ctx, state.error)}
    <h2 id="save-preset-h">${ctx.t("save_preset_h2")}</h2>
    <p class="note">${ctx.t("save_preset_body")}</p>
    <form class="form" method="post" action="/links/save-preset">
      ${hidden("utm_source")}${hidden("utm_medium")}${hidden("utm_campaign")}${hidden("utm_term")}${hidden("utm_content")}
      <label for="f-sp-name">${ctx.t("save_preset_name")}
        <input id="f-sp-name" name="preset_name" value="${v.name}" maxlength="64" required></label>
      <div class="actions">
        <a class="btn" href="/links">${ctx.t("edit_cancel")}</a>
        <button class="btn primary" type="submit">${ctx.t("edit_save")}</button>
      </div>
    </form>
  </section>`;
}

// ----- Page ---------------------------------------------------------------------------------------------------------

export function renderLinksPage(ctx: UiCtx, data: LinksPageData): string {
  const { t, lang } = ctx;
  const { overview } = data;
  const headline = (p: { clicks: number; bot_clicks: number }) =>
    p.clicks + (ctx.settings.stats.count_bots ? p.bot_clicks : 0);
  const mountHosts = (ctx.mounts as readonly Mount[]).map((m) => m.host).join(" · ");
  const csvHref = `/links/export.csv${filtersQuery({ ...data.filters, cursor: undefined })}`;
  const content = html`
  <div class="row page-head">
    <h1>${t("links_h1")}</h1>
    <div class="row"><a class="btn" href="${csvHref}">${t("export_csv")}</a><a class="btn primary" href="#create">${t("new_link")}</a></div>
  </div>
  <section class="tiles" aria-label="${t("tile_clicks_7d")}">
    ${tileClicks(ctx, t("tile_clicks_7d"), headline(overview.last_7d), headline(overview.previous_7d))}
    ${tile(
      t("tile_bots"),
      fmtInt(overview.last_7d.bot_clicks, lang),
      ctx.settings.stats.count_bots ? t("tile_bots_included") : t("tile_bots_sub"),
    )}
    ${tile(
      t("tile_links"),
      fmtInt(overview.link_counts.active, lang),
      t("tile_links_sub", {
        disabled: fmtInt(overview.link_counts.disabled, lang),
        deleted: fmtInt(overview.link_counts.deleted, lang),
      }),
    )}
    ${tile(t("tile_mounts"), fmtInt(overview.mount_count, lang), mountHosts)}
  </section>
  <section class="panel">
    <div class="row page-head chart-head"><h2>${t("chart_title")}</h2>${chartLegend(ctx.t)}</div>
    <div class="scroll">${raw(dailyChart(overview.daily, lang, t("chart_aria")))}</div>
  </section>
  ${createForm(ctx, data.presets, data.facets, data.create)}
  ${data.savePreset === null ? raw("") : savePresetPanel(ctx, data.savePreset)}
  ${linksSection(ctx, data.list, data.filters, data.facets)}`;
  return pageShell(ctx, { title: t("links_h1"), current: "links", flash: data.flash }, content);
}
