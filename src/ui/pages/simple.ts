/**
 * Minimal pages: the sign-in and forbidden screens Access users hit, the admin 404, and the
 * placeholder pages for the campaigns and settings sections (next unit).
 */

import { barePage, pageShell } from "../components";
import type { UiCtx } from "../context";
import { html } from "../render";
import type { Flash } from "../state";

export function renderSignInPage(ctx: Pick<UiCtx, "t" | "lang" | "nonce">): string {
  return barePage(ctx, ctx.t("signin_title"), ctx.t("signin_body"), ctx.t("signin_hint"));
}

export function renderForbiddenPage(ctx: Pick<UiCtx, "t" | "lang" | "nonce">): string {
  return barePage(ctx, ctx.t("forbidden_title"), ctx.t("forbidden_body"), ctx.t("forbidden_hint"));
}

export function renderNotFoundPage(ctx: UiCtx, flash: Flash | null): string {
  const content = html`<section class="panel"><h1>${ctx.t("not_found_title")}</h1><p>${ctx.t("not_found_body")}</p><a class="btn" href="/links">${ctx.t("not_found_back")}</a></section>`;
  return pageShell(ctx, { title: ctx.t("not_found_title"), current: "none", flash }, content);
}

export function renderErrorPage(ctx: Pick<UiCtx, "t" | "lang" | "nonce">): string {
  return barePage(ctx, ctx.t("error_title"), ctx.t("error_body"));
}

function placeholder(ctx: UiCtx, title: string, current: "campaigns" | "settings", flash: Flash | null): string {
  const content = html`<div class="row page-head"><h1>${title}</h1></div><section class="panel"><p class="muted">${ctx.t(
    current === "campaigns" ? "campaigns_body" : "settings_body",
  )}</p></section>`;
  return pageShell(ctx, { title, current, flash }, content);
}

export function renderCampaignsPage(ctx: UiCtx, flash: Flash | null): string {
  return placeholder(ctx, ctx.t("campaigns_title"), "campaigns", flash);
}

export function renderSettingsPage(ctx: UiCtx, flash: Flash | null): string {
  return placeholder(ctx, ctx.t("settings_title"), "settings", flash);
}
