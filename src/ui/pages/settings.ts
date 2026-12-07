/**
 * The settings page: defaults, UTM presets (CRUD with in-page forms and delete confirmation),
 * UTM rules, mounts with traffic, API/MCP endpoints and identities, statistics with the last
 * rollup and a manual rollup form — matching the mockup (docs/signpost mock, settings.html).
 * Writes are same-origin form POSTs handled in app.ts (PRG with a flash; errors re-render).
 */

import type { Mount, SettingsOverview, UtmPreset } from "../../contract";
import { actionButton, errorBanner, pageShell } from "../components";
import type { UiCtx } from "../context";
import { fmtDateTime, fmtInt } from "../format";
import { html, raw } from "../render";
import {
  type DefaultsFormValues,
  type Flash,
  type PresetFormValues,
  shortIdentity,
  type UtmRulesFormValues,
} from "../state";

export interface PresetFormState {
  mode: "new" | "edit";
  values: PresetFormValues;
  error: string | null;
}

export interface SettingsPageData {
  overview: SettingsOverview;
  presets: readonly UtmPreset[];
  /** Open "new preset" / "edit preset" form, if the URL or a failed POST asked for it. */
  presetForm: PresetFormState | null;
  /** Open delete confirmation for a preset (id + name). */
  presetDelete: { id: number; name: string } | null;
  /** Error from a failed defaults / rules / rollup POST that re-rendered the page. */
  pageError: string | null;
  /** Values re-filled into the two forms after a failed POST (undefined: from the saved settings). */
  defaultsValues?: DefaultsFormValues;
  rulesValues?: UtmRulesFormValues;
  flash: Flash | null;
}

const option = (value: string, label: string, chosen: string) =>
  html`<option value="${value}"${value === chosen ? raw(" selected") : raw("")}>${label}</option>`;

const sectionHead = (id: string, title: string, source?: string) =>
  html`<div class="sech"><h2 id="${id}">${title}</h2>${
    source === undefined ? raw("") : html`<span class="src">${source}</span>`
  }</div>`;

// ----- Defaults -----------------------------------------------------------------------------------------------------

function defaultsSection(ctx: UiCtx, values: DefaultsFormValues): string {
  const mountOptions = [
    { value: "", label: ctx.t("set_defaults_none") },
    ...(ctx.mounts as readonly Mount[]).map((mount) => ({ value: mount.host, label: `${mount.host}${mount.prefix}` })),
  ];
  // A stored default host that is no longer a configured mount stays selectable and selected (with a note),
  // so re-saving the form does not silently reset it; saving it unchanged is rejected as invalid input.
  if (values.host !== "" && !mountOptions.some((o) => o.value === values.host)) {
    mountOptions.push({ value: values.host, label: `${values.host} ${ctx.t("set_defaults_host_not_mount")}` });
  }
  const codes = (["302", "301", "307", "308"] as const).map((code) => ({
    value: code,
    label: code === "307" || code === "308" ? code : ctx.t(`redirect_${code}` as "redirect_302"),
  }));
  return html`<section class="panel sec" aria-labelledby="set-defaults">
    ${sectionHead("set-defaults", ctx.t("set_defaults_h2"), ctx.t("set_stored_d1"))}
    <form class="form" method="post" action="/settings/defaults">
      <label for="sd-host">${ctx.t("create_mount")}
        <select id="sd-host" name="host">${mountOptions.map((o) => option(o.value, o.label, values.host))}</select></label>
      <label for="sd-len">${ctx.t("set_path_length")}
        <input id="sd-len" name="path_length" class="mono" type="number" min="4" max="16" value="${values.path_length}"></label>
      <label for="sd-code">${ctx.t("create_redirect")}
        <select id="sd-code" name="redirect_code">${codes.map((o) => option(o.value, o.label, values.redirect_code))}</select></label>
      <label class="check" for="sd-bots"><input id="sd-bots" type="checkbox" name="count_bots" value="1"${
        values.count_bots ? raw(" checked") : raw("")
      }> ${ctx.t("set_count_bots")}</label>
      <div class="actions"><button class="btn primary" type="submit">${ctx.t("edit_save")}</button></div>
    </form>
  </section>`;
}

// ----- UTM presets --------------------------------------------------------------------------------------------------

function presetFormSection(ctx: UiCtx, form: PresetFormState): string {
  const v = form.values;
  const field = (id: string, name: keyof PresetFormValues, label: string) =>
    html`<label for="${id}">${label}
      <input id="${id}" name="${name}" class="mono" value="${v[name] as string}" placeholder="${ctx.t("blank_ph")}"></label>`;
  return html`<form class="form" method="post" action="${
    form.mode === "new" ? "/settings/presets" : `/settings/presets/${v.id}/update`
  }" aria-label="${form.mode === "new" ? ctx.t("preset_new_h2") : ctx.t("preset_edit_h2")}">
    ${form.error === null ? raw("") : html`<div class="form-error">${errorBanner(ctx, form.error)}</div>`}
    <input type="hidden" name="id" value="${v.id ?? ""}">
    <label for="sp-name">${ctx.t("save_preset_name")}
      <input id="sp-name" name="name" value="${v.name}" maxlength="64" required></label>
    ${field("sp-src", "utm_source", "source")}
    ${field("sp-med", "utm_medium", "medium")}
    ${field("sp-cmp", "utm_campaign", "campaign")}
    ${field("sp-trm", "utm_term", "term")}
    ${field("sp-ctn", "utm_content", "content")}
    <div class="actions">
      <a class="btn" href="/settings">${ctx.t("edit_cancel")}</a>
      <button class="btn primary" type="submit">${ctx.t("edit_save")}</button>
    </div>
  </form>`;
}

function presetDeleteSection(ctx: UiCtx, presetDelete: NonNullable<SettingsPageData["presetDelete"]>): string {
  return html`<section class="panel confirm" role="alertdialog" aria-label="${ctx.t("preset_delete_h2")}">
    <h2>${ctx.t("preset_delete_h2")}</h2>
    <p><span class="mono">${presetDelete.name}</span> — ${ctx.t("preset_delete_body")}</p>
    <div class="actions">
      <a class="btn" href="/settings">${ctx.t("delete_cancel")}</a>
      <form method="post" action="/settings/presets/${presetDelete.id}/delete">
        <input type="hidden" name="confirm" value="1">
        <button class="btn danger" type="submit">${ctx.t("delete_confirm")}</button>
      </form>
    </div>
  </section>`;
}

function presetsSection(ctx: UiCtx, data: SettingsPageData): string {
  const cell = (value: string | null) =>
    value === null
      ? html`<td class="mono muted">${ctx.t("set_preset_none")}</td>`
      : html`<td class="mono">${value}</td>`;
  const rows = data.presets.map(
    (preset) => html`<tr>
      <td>${preset.name}</td>
      ${cell(preset.utm_source)}${cell(preset.utm_medium)}${cell(preset.utm_campaign)}${cell(preset.utm_content)}
      <td class="r"><a class="btn" href="/settings?preset=${preset.id}">${ctx.t("set_preset_edit")}</a></td>
    </tr>`,
  );
  return html`<section class="panel sec" aria-labelledby="set-presets">
    <div class="sech"><h2 id="set-presets">${ctx.t("set_presets_h2")}</h2><a class="btn primary" href="/settings?preset=new">${ctx.t("set_preset_add")}</a></div>
    <div class="scroll"><table>
      <thead><tr><th>${ctx.t("save_preset_name")}</th><th>source</th><th>medium</th><th>campaign</th><th>content</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    ${data.presetForm === null ? raw("") : presetFormSection(ctx, data.presetForm)}
    ${data.presetDelete === null ? raw("") : presetDeleteSection(ctx, data.presetDelete)}
  </section>`;
}

// ----- UTM rules ----------------------------------------------------------------------------------------------------

function rulesSection(ctx: UiCtx, values: UtmRulesFormValues): string {
  const requiredOptions = [
    { value: "source_medium_campaign", label: ctx.t("required_src_med_cmp") },
    { value: "source_medium", label: ctx.t("required_src_med") },
    { value: "none", label: ctx.t("required_none") },
  ];
  return html`<section class="panel sec" aria-labelledby="set-rules">
    ${sectionHead("set-rules", ctx.t("set_rules_h2"), ctx.t("set_rules_src"))}
    <form class="form" method="post" action="/settings/utm-rules">
      <label class="check" for="sr-lc"><input id="sr-lc" type="checkbox" name="lowercase" value="1"${
        values.lowercase ? raw(" checked") : raw("")
      }> ${ctx.t("set_lowercase")}</label>
      <label for="sr-chars">${ctx.t("set_allowed_chars")}
        <input id="sr-chars" name="allowed_chars" class="mono" value="${values.allowed_chars}"></label>
      <label for="sr-req">${ctx.t("set_required")}
        <select id="sr-req" name="required">${requiredOptions.map((o) => option(o.value, o.label, values.required))}</select></label>
      <div class="actions"><button class="btn primary" type="submit">${ctx.t("edit_save")}</button></div>
    </form>
  </section>`;
}

// ----- Mounts -------------------------------------------------------------------------------------------------------

function mountsSection(ctx: UiCtx, data: SettingsPageData): string {
  const rows = data.overview.mounts.map((mount) => {
    const traffic =
      mount.requests_7d === null
        ? html`<span class="muted">—</span>`
        : mount.requests_7d === 0
          ? html`<span class="dot warn"></span>${ctx.t("set_check_route", { n: 0 })}`
          : html`<span class="dot"></span>${fmtInt(mount.requests_7d, ctx.lang)}`;
    return html`<tr>
      <td class="mono">${mount.host}</td>
      <td class="mono">${mount.prefix}</td>
      <td class="mono muted">${mount.fallback}</td>
      <td class="r num">${fmtInt(mount.link_count, ctx.lang)}</td>
      <td class="r num">${traffic}</td>
    </tr>`;
  });
  return html`<section class="panel sec" aria-labelledby="set-mounts">
    ${sectionHead("set-mounts", ctx.t("set_mounts_h2"), ctx.t("set_mounts_src"))}
    <div class="scroll"><table>
      <thead><tr><th>${ctx.t("th_host")}</th><th>${ctx.t("th_prefix")}</th><th>${ctx.t("th_fallback")}</th>
      <th class="r">${ctx.t("cmp_links_count")}</th><th class="r">${ctx.t("th_requests_7d")}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </section>`;
}

// ----- API, MCP and identities --------------------------------------------------------------------------------------

function apiSection(ctx: UiCtx, data: SettingsPageData): string {
  const base = `https://${data.overview.admin_host}`;
  const mcpUrl = `${base}/mcp`;
  const claudeCommand = `claude mcp add --transport http signpost ${mcpUrl}`;
  const copy = actionButton(ctx, claudeCommand, ctx.t("link_copy"));
  const copyMcp = actionButton(ctx, mcpUrl, ctx.t("link_copy"));
  const identityRows = data.overview.identities.map((entry) => {
    const kind = entry.identity.slice(0, entry.identity.indexOf(":"));
    const badge =
      kind === "rpc"
        ? html` <span class="pill tag">${ctx.t("set_rpc_badge")}</span>`
        : kind === "service"
          ? html` <span class="pill tag">${ctx.t("set_service_badge")}</span>`
          : raw("");
    return html`<tr>
      <td class="mono">${shortIdentity(entry.identity)}${badge}</td>
      <td class="r num">${fmtInt(entry.links_created, ctx.lang)}</td>
      <td class="muted">${
        entry.last_update_at === null ? raw("—") : fmtDateTime(entry.last_update_at, ctx.tz, ctx.lang)
      }</td>
    </tr>`;
  });
  return html`<section class="panel sec" aria-labelledby="set-api">
    ${sectionHead("set-api", ctx.t("set_api_h2"), ctx.t("set_api_src"))}
    <dl class="kv">
      <dt>${ctx.t("set_rest")}</dt><dd class="mono">${base}/api/v1</dd><dd><a class="btn" href="${base}/api/v1/openapi.json">${ctx.t("set_openapi")}</a></dd>
      <dt>${ctx.t("set_mcp_row")}</dt><dd class="mono">${mcpUrl}</dd><dd>${copyMcp}</dd>
      <dt>${ctx.t("set_claude_row")}</dt><dd class="mono">${claudeCommand}</dd><dd>${copy}</dd>
      <dt>${ctx.t("set_token_row")}</dt><dd>${ctx.t("set_token_value")}</dd><dd><a class="btn" href="https://one.dash.cloudflare.com" rel="noopener">${ctx.t("set_manage")}</a></dd>
    </dl>
    <h2>${ctx.t("set_identities_h2")}</h2>
    <div class="scroll"><table>
      <thead><tr><th>${ctx.t("th_identity")}</th><th class="r">${ctx.t("th_links_created")}</th><th>${ctx.t("th_last_change")}</th></tr></thead>
      <tbody>${identityRows}</tbody>
    </table></div>
  </section>`;
}

// ----- Statistics ---------------------------------------------------------------------------------------------------

function statsSection(ctx: UiCtx, data: SettingsPageData): string {
  const { analytics, last_rollup: run } = data.overview;
  const aeStatus = html`<span class="${analytics.ok ? raw("oktext") : raw("errtext")}"><span class="dot${
    analytics.ok ? raw("") : raw(" warn")
  }"></span>${ctx.t(analytics.ok ? "set_ae_ok" : "set_ae_down")}</span>`;
  const rollupForm = html`<form class="rollupform" method="post" action="/settings/rollup">
    <input name="days" class="mono" type="number" min="1" max="90" value="2" aria-label="${ctx.t("set_rollup_days")}">
    <button class="btn" type="submit">${ctx.t("set_rollup_now")}</button>
  </form>`;
  const rollupLine =
    run === null
      ? html`<dd>${ctx.t("set_no_rollup")}</dd><dd>${rollupForm}</dd>`
      : html`<dd>${ctx.t("set_rollup_summary", {
          datetime: fmtDateTime(run.started_at, ctx.tz, ctx.lang),
          days: run.days,
          rows: fmtInt(run.rows_written, ctx.lang),
        })} <span class="pill ${
          run.status === "ok" ? raw("ok") : run.status === "running" ? raw("off") : raw("gone")
        }">${ctx.t(run.status === "ok" ? "rollup_ok" : run.status === "running" ? "rollup_running" : "rollup_error")}</span>${
          run.error === null ? raw("") : html`<div class="muted mono">${run.error}</div>`
        }</dd><dd>${rollupForm}</dd>`;
  const schema = data.overview.schema_version ?? ctx.t("set_unknown_schema");
  return html`<section class="panel sec" aria-labelledby="set-stats">
    ${sectionHead("set-stats", ctx.t("set_stats_h2"), ctx.t("set_stats_src"))}
    <dl class="kv">
      <dt>${ctx.t("set_ae_row")}</dt><dd>${aeStatus}</dd><dd></dd>
      <dt>${ctx.t("set_last_rollup")}</dt>${rollupLine}
      <dt>${ctx.t("set_tz_row")}</dt><dd class="mono">${data.overview.report_tz}</dd><dd class="src">wrangler.jsonc</dd>
      <dt>${ctx.t("set_retention_row")}</dt><dd>${ctx.t("set_retention_value")}</dd><dd></dd>
    </dl>
    <p class="muted mono schema">${ctx.t("set_schema_footer", { version: schema })}</p>
  </section>`;
}

// ----- Page ---------------------------------------------------------------------------------------------------------

export function renderSettingsPage(ctx: UiCtx, data: SettingsPageData): string {
  const { settings } = data.overview;
  const defaultsValues: DefaultsFormValues = data.defaultsValues ?? {
    host: settings.defaults.host ?? "",
    path_length: String(settings.defaults.path_length),
    redirect_code: String(settings.defaults.redirect_code),
    count_bots: settings.stats.count_bots,
  };
  const rulesValues: UtmRulesFormValues = data.rulesValues ?? {
    lowercase: settings.utm.lowercase,
    allowed_chars: settings.utm.allowed_chars.join(" "),
    required: settings.utm.required,
  };
  const content = html`${data.pageError === null ? raw("") : errorBanner(ctx, data.pageError)}
  <h1>${ctx.t("settings_title")}</h1>
  ${defaultsSection(ctx, defaultsValues)}
  ${presetsSection(ctx, data)}
  ${rulesSection(ctx, rulesValues)}
  ${mountsSection(ctx, data)}
  ${apiSection(ctx, data)}
  ${statsSection(ctx, data)}`;
  return pageShell(ctx, { title: ctx.t("settings_title"), current: "settings", flash: data.flash }, content);
}
