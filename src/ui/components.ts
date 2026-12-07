/**
 * Shared UI building blocks with hono/html. Every interpolation of data goes through the tagged
 * templates, which escape strings by default; only numbers and values this module itself built
 * (SVG markup from `svg.ts`, catalogue text) are composed in. No `raw()` around user data.
 */

import { type Link, type LinkListItem, linkState, type Mount } from "../contract";
import type { UiCtx } from "./context";
import { delta, fmtInt } from "./format";
import type { Lang } from "./i18n";
import { html, raw } from "./render";
import { type Flash, shortIdentity } from "./state";
import { trendSparkline } from "./svg";

// ----- Shell --------------------------------------------------------------------------------------------------------

const LOGO = `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><mask id="sp-logo-pole" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><rect width="64" height="64" fill="#fff"/><path d="M12 17H48L53 25L48 33H12Z" transform="rotate(-8 32 25)" fill="#000" stroke="#000" stroke-width="14" stroke-linejoin="round"/></mask><mask id="sp-logo-board" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64"><g transform="rotate(-8 32 25)"><path d="M12 17H48L53 25L48 33H12Z" fill="#fff" stroke="#fff" stroke-width="8" stroke-linejoin="round"/><circle cx="16.5" cy="25" r="2.1" fill="#000"/><circle cx="23" cy="25" r="2.1" fill="#000"/><path d="M29.5 25H42" stroke="#000" stroke-width="4.2" stroke-linecap="round"/></g></mask></defs><rect x="13.5" y="5" width="7" height="55" rx="3.5" fill="currentColor" opacity=".75" mask="url(#sp-logo-pole)"/><rect width="64" height="64" fill="currentColor" mask="url(#sp-logo-board)"/></svg>`;

const stylesheet = (version: string) => raw(`<link rel="stylesheet" href="/ui.css?v=${version}">`);

const navItem = (href: string, current: boolean, label: string) =>
  html`<a href="${href}"${current ? raw(' aria-current="page"') : raw("")}>${label}</a>`;

const langSwitch = (ctx: UiCtx) => {
  const build = (lang: Lang) => {
    const url = `${ctx.backPath}${ctx.backPath.includes("?") ? "&" : "?"}lang=${lang}`;
    return { lang, url };
  };
  const links: Lang[] = ["en", "zh-TW"];
  return html`<span class="lang">${links.map((lang) => {
    const { url } = build(lang);
    const label = lang === "en" ? "English" : "中文（台灣）";
    return lang === ctx.lang
      ? html`<span aria-current="true">${label}</span>`
      : html`<a href="${url}" hreflang="${lang}">${label}</a>`;
  })}</span>`;
};

/**
 * The page shell: top bar, navigation, flash message, content and the one inline script (copied
 * short URL button plus the create form's live preview). The script only touches the DOM; it
 * never interpolates server data, so a single static script per page suffices.
 */
export function pageShell(
  ctx: UiCtx,
  options: { title: string; current: "links" | "campaigns" | "settings" | "none"; flash: Flash | null },
  content: string,
): string {
  const who = html`<div class="who">${langSwitch(ctx)}<span>${ctx.identity.id} · ${ctx.t("access_chip")}</span></div>`;
  return html`<!doctype html>
<html lang="${ctx.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${options.title} · Signpost</title>
${stylesheet("6b1")}
</head>
<body>
<header class="top"><div class="in">
  <div class="brand">${raw(LOGO)} ${ctx.t("brand")}</div>
  <nav class="nav">${navItem("/links", options.current === "links", ctx.t("nav_links"))}${navItem(
    "/campaigns",
    options.current === "campaigns",
    ctx.t("nav_campaigns"),
  )}${navItem("/settings", options.current === "settings", ctx.t("nav_settings"))}</nav>
  ${who}
</div></header>
<main>${options.flash === null ? raw("") : html`<div class="flash ${options.flash.kind}">${options.flash.text}</div>`}${content}</main>
<script nonce="${ctx.nonce}">${raw(CLIENT_SCRIPT)}</script>
</body>
</html>`;
}

/** Minimal page without the admin chrome (sign-in, forbidden, bare errors). */
export function barePage(ctx: Pick<UiCtx, "t" | "lang" | "nonce">, title: string, body: string, hint?: string): string {
  return html`<!doctype html>
<html lang="${ctx.lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Signpost</title>
${stylesheet("6b1")}
</head>
<body><div class="bare"><div class="panel"><h1>${title}</h1><p>${body}</p>${
    hint ? html`<p class="muted">${hint}</p>` : raw("")
  }</div></div></body>
</html>`;
}

/**
 * The inline client script. It reads the copy button's `data-copy` attribute and the create
 * form's current input values, and writes results with `textContent` only — no user-controlled
 * value is ever turned into markup.
 */
const CLIENT_SCRIPT = `
(function(){
"use strict";
function $(id){return document.getElementById(id)}
document.addEventListener("click",function(e){
  var b=e.target&&e.target.closest?e.target.closest("[data-copy]"):null;if(!b)return;
  var label=b.textContent;
  navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function(){
    b.textContent=b.getAttribute("data-copied")||"Copied!";
    setTimeout(function(){b.textContent=label;},1500);
  },function(){});
});
function utmPairs(target,fields){
  var url;try{url=new URL(target)}catch(e){return null}
  var names=["utm_source","utm_medium","utm_campaign","utm_term","utm_content"];
  var kept=[];
  url.search.slice(1).split("&").forEach(function(part){
    if(part==="")return;
    var name=part.split("=",1)[0];
    try{name=decodeURIComponent(name.replace(/\\+/g," "))}catch(e){}
    if(names.indexOf(name)<0)kept.push(part);
  });
  fields.forEach(function(f){var v=f[1];if(v)kept.push(f[0]+"="+encodeURIComponent(v))});
  url.search=kept.length>0?"?"+kept.join("&"):"";
  return url.href;
}
function preview(){
  var mount=$("f-mount"),path=$("f-path"),target=$("f-target");
  var shortEl=$("preview-short"),finalEl=$("preview-final");
  if(!shortEl||!finalEl||!mount)return;
  var shortUrl=mount.value+(path&&path.value?path.value:"\\u2026");
  shortEl.textContent=shortUrl;
  if(!target||!target.value){finalEl.textContent="";return}
  var fields=[["utm_source",$("f-us")],["utm_medium",$("f-um")],["utm_campaign",$("f-uc")],["utm_term",$("f-ut")],["utm_content",$("f-ux")]]
    .map(function(f){return [f[0],f[1]?f[1].value:""]}).filter(function(f){return f[1]!==""});
  var final=utmPairs(target.value,fields);
  finalEl.textContent=final===null?"":"\\u2192 "+final;
}
["input","change"].forEach(function(evt){
  document.addEventListener(evt,function(e){
    var t=e.target;
    if(t&&t.id&&["f-mount","f-path","f-target","f-us","f-um","f-uc","f-ut","f-ux"].indexOf(t.id)>=0)preview();
  });
});
preview();
})();
`;

// ----- Small building blocks ----------------------------------------------------------------------------------------

export const errorBanner = (ctx: UiCtx, message: string | null): string =>
  message === null ? "" : html`<div class="errbox" role="alert"><b>${ctx.t("error_label")}</b> ${message}</div>`;

export const statusPill = (ctx: UiCtx, link: Pick<Link, "status" | "deleted_at">): string => {
  const state = linkState(link);
  const label =
    state === "active"
      ? ctx.t("status_active")
      : state === "disabled"
        ? ctx.t("status_disabled")
        : ctx.t("status_deleted");
  const cls = state === "active" ? "ok" : state === "disabled" ? "off" : "gone";
  return html`<span class="pill ${cls}">${label}</span>`;
};

export const tagPills = (tags: readonly string[]): string =>
  tags.length === 0
    ? html`<span class="muted">—</span>`
    : html`${tags.map((tag) => html`<span class="pill tag">${tag}</span>`)}`;

export const freshMarker = (ctx: UiCtx, updatedAt: string): string => {
  const age = ctx.now.getTime() - Date.parse(updatedAt);
  return Number.isFinite(age) && age >= 0 && age <= 60_000
    ? html`<span class="marker">${ctx.t("marker_fresh")}</span>`
    : raw("");
};

export const tile = (label: string, value: string, sub?: string, subClass?: string): string =>
  html`<div class="tile"><span>${label}</span><b>${value}</b>${
    sub === undefined ? raw("") : html`<span${subClass ? raw(` class="${subClass}"`) : raw("")}>${sub}</span>`
  }</div>`;

export const tileClicks = (ctx: UiCtx, label: string, current: number, previous: number): string => {
  const d = delta(current, previous);
  const sub =
    d.pct === null
      ? ctx.t("tile_clicks_flat", { prev: fmtInt(previous, ctx.lang) })
      : ctx.t("tile_clicks_delta", {
          arrow: d.arrow === "up" ? "▲" : d.arrow === "down" ? "▼" : "–",
          pct: Math.abs(d.pct),
          prev: fmtInt(previous, ctx.lang),
        });
  return html`<div class="tile"><span>${label}</span><b>${fmtInt(current, ctx.lang)}</b><span class="num ${d.arrow}">${sub}</span></div>`;
};

// ----- Link list pieces ---------------------------------------------------------------------------------------------

/** The short URL of a link, or the host with "/" when the mount was removed from configuration. */
export function shortUrlLabel(link: Pick<Link, "host" | "path">, mounts: readonly Mount[]): string {
  const mount = mounts.find((m) => m.host === link.host);
  return `${link.host}${mount ? mount.prefix : "/"}${link.path}`;
}

export function linkRow(ctx: UiCtx, item: LinkListItem, mounts: readonly Mount[]): string {
  const link = item;
  const campaign = link.utm_campaign;
  const pair = link.utm_source || link.utm_medium ? `${link.utm_source ?? "—"} / ${link.utm_medium ?? "—"}` : null;
  return html`<tr>
  <td class="mono"><a class="lk" href="/links/${link.id}">${shortUrlLabel(link, mounts)}</a>${freshMarker(ctx, link.updated_at)}</td>
  <td class="mono muted trunc">${link.target_url}</td>
  <td>${campaign === null ? html`<span class="muted">—</span>` : html`<div class="camp"><a class="lk mono" href="/campaigns">${campaign}</a>${pair === null ? raw("") : html`<small>${pair}</small>`}</div>`}</td>
  <td>${tagPills(link.tags)}</td>
  <td class="r num">${fmtInt(item.stats.clicks, ctx.lang)}</td>
  <td>${raw(trendSparkline(item.stats.trend))}</td>
  <td>${statusPill(ctx, link)}</td>
  <td class="mono muted">${shortIdentity(link.created_by)}</td>
</tr>`;
}

export const actionButton = (ctx: UiCtx, copy: string, label: string, classes = "btn"): string =>
  html`<button type="button" class="${classes}" data-copy="${copy}" data-copied="${ctx.t("link_copied")}">${label}</button>`;
