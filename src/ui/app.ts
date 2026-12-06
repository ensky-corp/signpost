/**
 * The admin UI application: Hono routes on the admin host outside `/api/v1` and `/mcp`.
 *
 * Every request first verifies the Access JWT (`authenticate`, which also enforces browser-write
 * CSRF). UI writes are same-origin HTML form POSTs followed by a redirect (PRG) with a flash
 * cookie; contract errors re-render the form with the message. All responses carry
 * `Cache-Control: no-store`, a strict Content-Security-Policy (no external origins, inline script
 * by nonce only), `X-Frame-Options: DENY` and `Referrer-Policy: same-origin`.
 */
import { type Context, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { authenticate } from "../auth";
import {
  getMounts,
  type Identity,
  invalidInput,
  type Link,
  type ListLinksQuery,
  type Period,
  type Settings,
  SignpostError,
  toSignpostError,
} from "../contract";
import type { Env } from "../env";
import { createServices } from "../services";
import type { UiCtx } from "./context";
import { type Lang, translator } from "./i18n";
import { type CampaignsPageData, renderCampaignsPage } from "./pages/campaigns";
import { type LinkPageData, renderLinkPage } from "./pages/link";
import { type LinksPageData, renderLinksPage } from "./pages/links";
import { renderSettingsPage, type SettingsPageData } from "./pages/settings";
import { renderErrorPage, renderForbiddenPage, renderNotFoundPage, renderSignInPage } from "./pages/simple";
import {
  buildCreateInput,
  buildDefaultsPatch,
  buildPatch,
  buildPresetInput,
  buildSavePresetInput,
  buildUtmPreviewInput,
  buildUtmRulesPatch,
  type CreateFormState,
  campaignsQuery,
  EMPTY_CREATE_FORM,
  EMPTY_PRESET_FORM,
  type FiltersState,
  FLASH_COOKIE,
  type Flash,
  filtersQuery,
  formFromLink,
  LANG_COOKIE,
  LIST_PAGE_SIZE,
  makeFlash,
  presetFormValues,
  readCampaignsState,
  readCreateForm,
  readDefaultsForm,
  readFilters,
  readPresetForm,
  readRollupDays,
  readSavePresetForm,
  readUpdateForm,
  readUtmRulesForm,
  resolveLang,
  type SavePresetState,
  setCookieHeader,
  takeFlash,
} from "./state";
import { UI_CSS } from "./style";

type UiEnv = { Bindings: Env; Variables: { ui: UiCtx } };

const PERIODS: readonly Period[] = ["7d", "30d", "90d", "all"];
const BREAKDOWN_DIMENSIONS = ["country", "referrer", "device", "browser", "os"] as const;
type BdDim = (typeof BREAKDOWN_DIMENSIONS)[number];

/** Security headers every UI response carries. */
function securityHeaders(c: { header(name: string, value: string): void }, nonce: string): void {
  c.header(
    "Content-Security-Policy",
    `default-src 'none'; style-src 'self'; script-src 'self' 'nonce-${nonce}'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  );
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "same-origin");
  c.header("Cache-Control", "no-store");
}

/** The language for a bare (pre-auth) page. */
function bareLang(request: Request): { lang: Lang; t: ReturnType<typeof translator>; nonce: string } {
  const { lang } = resolveLang(request);
  return { lang, t: translator(lang), nonce: crypto.randomUUID() };
}

/** Maps the UI's filter state to the service layer's list query. */
function listQuery(filters: FiltersState): ListLinksQuery {
  const [sort, order] = filters.sort.split(":");
  return {
    q: filters.q,
    host: filters.host,
    tag: filters.tag,
    utm: filters.utm,
    utm_campaign: filters.campaign,
    status: filters.status,
    period: filters.period ?? "7d",
    sort: sort as ListLinksQuery["sort"],
    order: order as ListLinksQuery["order"],
    limit: filters.limit ?? LIST_PAGE_SIZE,
    cursor: filters.cursor,
  };
}

/** The mount host a new link gets when the user does not pick one. */
function defaultHost(settings: Settings, env: Env): string {
  const mounts = getMounts(env);
  return settings.defaults.host ?? (mounts.length === 1 ? (mounts[0]?.host ?? "") : "");
}

/** Gathers everything the links overview page shows. */
async function gatherLinksPage(
  ctx: UiCtx,
  filters: FiltersState,
  create: CreateFormState,
  flash: Flash | null,
  savePreset: SavePresetState | null = null,
): Promise<LinksPageData> {
  const [overview, list, facets, presets] = await Promise.all([
    ctx.services.stats.overview(),
    ctx.services.links.list(listQuery(filters)),
    ctx.services.links.facets(),
    ctx.services.presets.list(),
  ]);
  return { overview, list, facets, presets, filters, create, savePreset, flash };
}

/** Gathers everything the link page shows, plus optional renderer overrides (form errors, preview). */
async function gatherLinkPage(
  ctx: UiCtx,
  id: number,
  patch: Partial<LinkPageData>,
  flash: Flash | null,
): Promise<LinkPageData | null> {
  let link: Link;
  try {
    link = await ctx.services.links.get(id);
  } catch {
    return null;
  }
  const [series, ...breakdownResults] = await Promise.all([
    ctx.services.stats.timeseries({ link_id: id, period: "30d" }),
    ...BREAKDOWN_DIMENSIONS.map((dimension) =>
      ctx.services.stats.breakdown({ dimension, link_id: id, period: "30d" }).then(
        (breakdown) => ({ dimension, breakdown }) as const,
        (error: unknown) => ({ dimension, error }) as const,
      ),
    ),
  ]);
  const breakdowns: LinkPageData["breakdowns"] = {};
  const breakdownFailures: BdDim[] = [];
  for (const result of breakdownResults) {
    if ("breakdown" in result) breakdowns[result.dimension] = result.breakdown;
    else breakdownFailures.push(result.dimension);
  }
  const base: LinkPageData = {
    link,
    period: "30d",
    series,
    breakdowns,
    breakdownFailures,
    presets: await ctx.services.presets.list(),
    editOpen: false,
    utmOpen: false,
    utmValues: formFromLink(link, ctx.tz).utm,
    utmPreview: null,
    utmPreviewError: null,
    updateError: null,
    formValues: null,
    deleteConfirm: false,
    flash,
  };
  return { ...base, ...patch };
}

export function createUiApp() {
  const app = new Hono<UiEnv>();

  // Per-request middleware: Access authentication, language selection, context, security headers.
  app.use("*", async (c, next) => {
    const nonce = crypto.randomUUID();
    let identity: Identity;
    try {
      identity = await authenticate(c.req.raw, c.env);
    } catch (error) {
      const e = toSignpostError(error);
      const bare = bareLang(c.req.raw);
      securityHeaders(c, bare.nonce);
      const body =
        e.code === "forbidden"
          ? renderForbiddenPage(bare)
          : e.code === "unauthenticated"
            ? renderSignInPage(bare)
            : renderErrorPage(bare);
      return c.html(body, e.status as ContentfulStatusCode);
    }

    const { lang, redirect } = resolveLang(c.req.raw);
    if (redirect !== null) {
      // Language switch: set the cookie and reload the page without the `lang` parameter.
      securityHeaders(c, nonce);
      c.header("Set-Cookie", setCookieHeader(LANG_COOKIE, lang, 365 * 86_400));
      return c.redirect(redirect.toString(), 303);
    }

    const services = createServices(c.env);
    const settings = await services.settings.get();
    const url = new URL(c.req.raw.url);
    const ctx: UiCtx = {
      env: c.env,
      identity,
      services,
      lang,
      t: translator(lang),
      now: new Date(),
      tz: c.env.REPORT_TZ,
      nonce,
      mounts: getMounts(c.env),
      settings,
      backPath: `${url.pathname}${url.search}`,
    };
    c.set("ui", ctx);
    await next();
    securityHeaders(c, nonce);
  });

  app.get("/", (c) => c.redirect("/links", 303));

  app.get("/ui.css", (c) => c.body(UI_CSS, 200, { "Content-Type": "text/css; charset=utf-8" }));

  /** Reads and clears the flash cookie. */
  const flashOf = (c: { req: { raw: Request }; header(name: string, value: string): void }): Flash | null => {
    const flash = takeFlash(c.req.raw);
    if (flash !== null) c.header("Set-Cookie", setCookieHeader(FLASH_COOKIE, "", 0));
    return flash;
  };

  const notFoundPage = (c: Context<UiEnv>, error?: unknown): Response => {
    if (error !== undefined) {
      const e = toSignpostError(error);
      if (e.code !== "not_found") throw e;
    }
    return c.html(renderNotFoundPage(c.get("ui"), flashOf(c)), 404 as ContentfulStatusCode);
  };

  // ----- Links overview ---------------------------------------------------------------------------------------------

  app.get("/links", async (c) => {
    const ctx = c.get("ui");
    const filters = readFilters(new URL(c.req.raw.url));
    const create: CreateFormState = {
      values: { ...EMPTY_CREATE_FORM, host: defaultHost(ctx.settings, ctx.env) },
      error: null,
      issues: [],
    };
    const data = await gatherLinksPage(ctx, filters, create, flashOf(c));
    return c.html(renderLinksPage(ctx, data));
  });

  app.post("/links", async (c) => {
    const ctx = c.get("ui");
    const form = await c.req.raw.formData();
    const values = readCreateForm(form, defaultHost(ctx.settings, ctx.env));
    try {
      const input = buildCreateInput(values, ctx.tz);
      const { link } = await ctx.services.links.create(input, ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_created")));
      return c.redirect(`/links/${link.id}`, 303);
    } catch (error) {
      const e = toSignpostError(error);
      if (!(e instanceof SignpostError)) throw e;
      const filters = readFilters(new URL(c.req.raw.url));
      const create: CreateFormState = { values, error: e.message, issues: e.issues ?? [] };
      const data = await gatherLinksPage(ctx, filters, create, flashOf(c));
      return c.html(renderLinksPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  app.get("/links/export.csv", async (c) => {
    const ctx = c.get("ui");
    const filters = readFilters(new URL(c.req.raw.url));
    try {
      const csv = await ctx.services.stats.exportLinksCsv(listQuery(filters));
      return c.body(csv, 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="links.csv"',
      });
    } catch (error) {
      const e = toSignpostError(error);
      c.header("Set-Cookie", makeFlash("err", e.message));
      return c.redirect(`/links${filtersQuery(filters)}`, 303);
    }
  });

  // ----- Single link ------------------------------------------------------------------------------------------------

  app.get("/links/:id", async (c) => {
    const ctx = c.get("ui");
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isInteger(id) || id < 1) return notFoundPage(c);
    const url = new URL(c.req.raw.url);
    const periodRaw = url.searchParams.get("period");
    const period: Period = PERIODS.includes(periodRaw as Period) ? (periodRaw as Period) : "30d";
    const data = await gatherLinkPage(
      ctx,
      id,
      { period, editOpen: url.searchParams.has("edit"), utmOpen: url.searchParams.has("utm") },
      flashOf(c),
    );
    if (data === null) return notFoundPage(c, new SignpostError("not_found", "No link with that id"));
    return c.html(renderLinkPage(ctx, data));
  });

  app.post("/links/:id/update", async (c) => {
    const ctx = c.get("ui");
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isInteger(id) || id < 1) return notFoundPage(c);
    const form = await c.req.raw.formData();
    const values = readUpdateForm(form);
    try {
      const { patch } = buildPatch(values, ctx.tz);
      const link = await ctx.services.links.update(id, patch, ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_saved")));
      return c.redirect(`/links/${link.id}`, 303);
    } catch (error) {
      const e = toSignpostError(error);
      const data = await gatherLinkPage(
        ctx,
        id,
        { updateError: e.message, editOpen: !values.utm_present, utmOpen: values.utm_present, formValues: values },
        flashOf(c),
      );
      if (data === null) return notFoundPage(c, error);
      return c.html(renderLinkPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  app.post("/links/:id/utm", async (c) => {
    const ctx = c.get("ui");
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isInteger(id) || id < 1) return notFoundPage(c);
    const form = await c.req.raw.formData();
    const values = readUpdateForm(form);
    let utmPreview: LinkPageData["utmPreview"] = null;
    let utmPreviewError: string | null = null;
    try {
      utmPreview = await ctx.services.stats.utmMovePreview(buildUtmPreviewInput(id, values.utm));
    } catch (error) {
      utmPreviewError = toSignpostError(error).message;
    }
    const data = await gatherLinkPage(
      ctx,
      id,
      { utmOpen: true, utmValues: values.utm, utmPreview, utmPreviewError, editOpen: false },
      flashOf(c),
    );
    if (data === null) return notFoundPage(c);
    return c.html(renderLinkPage(ctx, data), utmPreviewError === null ? 200 : 400);
  });

  app.post("/links/:id/toggle", async (c) => {
    const ctx = c.get("ui");
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isInteger(id) || id < 1) return notFoundPage(c);
    const form = await c.req.raw.formData();
    const values = readUpdateForm(form);
    try {
      const link = await ctx.services.links.get(id);
      const { patch } = buildPatch(values, ctx.tz);
      const status = link.status === "active" ? ("disabled" as const) : ("active" as const);
      await ctx.services.links.update(id, { ...patch, status }, ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t(status === "disabled" ? "flash_disabled" : "flash_enabled")));
      return c.redirect(`/links/${id}`, 303);
    } catch (error) {
      const e = toSignpostError(error);
      const data = await gatherLinkPage(ctx, id, { updateError: e.message }, flashOf(c));
      if (data === null) return notFoundPage(c, error);
      return c.html(renderLinkPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  app.post("/links/:id/delete", async (c) => {
    const ctx = c.get("ui");
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isInteger(id) || id < 1) return notFoundPage(c);
    const form = await c.req.raw.formData();
    if (form.get("confirm") !== "1") {
      // Stage 1: re-render the page with the in-page confirmation (no window.confirm()).
      const data = await gatherLinkPage(ctx, id, { deleteConfirm: true }, flashOf(c));
      if (data === null) return notFoundPage(c);
      return c.html(renderLinkPage(ctx, data));
    }
    const values = readUpdateForm(form);
    try {
      const { version } = buildPatch(values, ctx.tz);
      await ctx.services.links.delete(id, ctx.identity, { version });
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_deleted")));
      return c.redirect("/links", 303);
    } catch (error) {
      const e = toSignpostError(error);
      const data = await gatherLinkPage(ctx, id, { updateError: e.message }, flashOf(c));
      if (data === null) return notFoundPage(c, error);
      return c.html(renderLinkPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  // ----- Campaigns ----------------------------------------------------------------------------------------------------

  app.get("/campaigns", async (c) => {
    const ctx = c.get("ui");
    const state = readCampaignsState(new URL(c.req.raw.url));
    const report = await ctx.services.stats.campaigns({ group_by: state.group, period: state.period });
    let detail: CampaignsPageData["detail"] = null;
    let detailError: string | null = null;
    if (state.key !== null) {
      try {
        detail = await ctx.services.stats.campaignDetail({
          group_by: state.group,
          ...(state.key === "" ? {} : { key: state.key }),
          period: state.period,
        });
      } catch (error) {
        detailError = toSignpostError(error).message;
      }
    }
    return c.html(renderCampaignsPage(ctx, { report, detail, detailError, state, flash: flashOf(c) }));
  });

  app.get("/campaigns/export.csv", async (c) => {
    const ctx = c.get("ui");
    const state = readCampaignsState(new URL(c.req.raw.url));
    try {
      const csv = await ctx.services.stats.exportCampaignsCsv({ group_by: state.group, period: state.period });
      return c.body(csv, 200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="campaigns.csv"',
      });
    } catch (error) {
      c.header("Set-Cookie", makeFlash("err", toSignpostError(error).message));
      return c.redirect(`/campaigns${campaignsQuery(state)}`, 303);
    }
  });

  // ----- Save as preset (from the create form) ------------------------------------------------------------------------

  app.post("/links/save-preset", async (c) => {
    const ctx = c.get("ui");
    const form = await c.req.raw.formData();
    const createValues = readCreateForm(form, defaultHost(ctx.settings, ctx.env));
    const values = readSavePresetForm(form);
    const filters = readFilters(new URL(c.req.raw.url));
    if (values.name === "") {
      // Stage 1: ask for a name in-page; the UTM fields ride along as hidden inputs.
      const create: CreateFormState = { values: createValues, error: null, issues: [] };
      const data = await gatherLinksPage(ctx, filters, create, flashOf(c), { values, error: null });
      return c.html(renderLinksPage(ctx, data));
    }
    try {
      await ctx.services.presets.create(buildSavePresetInput(values), ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_preset_saved")));
      return c.redirect("/links", 303);
    } catch (error) {
      const e = toSignpostError(error);
      if (!(e instanceof SignpostError)) throw e;
      const create: CreateFormState = { values: createValues, error: null, issues: [] };
      const data = await gatherLinksPage(ctx, filters, create, flashOf(c), { values, error: e.message });
      return c.html(renderLinksPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  // ----- Settings -----------------------------------------------------------------------------------------------------

  /** Gathers everything the settings page shows. */
  const gatherSettings = async (ctx: UiCtx, patch: Partial<SettingsPageData>): Promise<SettingsPageData> => {
    const [overview, presets] = await Promise.all([ctx.services.settings.overview(), ctx.services.presets.list()]);
    return { overview, presets, presetForm: null, presetDelete: null, pageError: null, flash: null, ...patch };
  };

  app.get("/settings", async (c) => {
    const ctx = c.get("ui");
    const url = new URL(c.req.raw.url);
    const data = await gatherSettings(ctx, { flash: flashOf(c) });
    const presetParam = url.searchParams.get("preset");
    if (presetParam === "new") {
      data.presetForm = { mode: "new", values: EMPTY_PRESET_FORM, error: null };
    } else if (presetParam !== null) {
      const id = Number.parseInt(presetParam, 10);
      if (Number.isInteger(id) && id > 0) {
        try {
          const preset = await ctx.services.presets.get(id);
          data.presetForm = { mode: "edit", values: presetFormValues(preset), error: null };
        } catch (error) {
          return notFoundPage(c, error);
        }
      }
    }
    const deleteParam = url.searchParams.get("preset_delete");
    if (deleteParam !== null) {
      const id = Number.parseInt(deleteParam, 10);
      if (Number.isInteger(id) && id > 0) {
        try {
          const preset = await ctx.services.presets.get(id);
          data.presetDelete = { id, name: preset.name };
        } catch (error) {
          return notFoundPage(c, error);
        }
      }
    }
    return c.html(renderSettingsPage(ctx, data));
  });

  app.post("/settings/defaults", async (c) => {
    const ctx = c.get("ui");
    const values = readDefaultsForm(await c.req.raw.formData());
    try {
      await ctx.services.settings.update(buildDefaultsPatch(values, ctx.mounts), ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_saved")));
      return c.redirect("/settings", 303);
    } catch (error) {
      const e = toSignpostError(error);
      if (!(e instanceof SignpostError)) throw e;
      const data = await gatherSettings(ctx, { pageError: e.message, defaultsValues: values, flash: flashOf(c) });
      return c.html(renderSettingsPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  app.post("/settings/utm-rules", async (c) => {
    const ctx = c.get("ui");
    const values = readUtmRulesForm(await c.req.raw.formData());
    try {
      await ctx.services.settings.update(buildUtmRulesPatch(values), ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_saved")));
      return c.redirect("/settings", 303);
    } catch (error) {
      const e = toSignpostError(error);
      if (!(e instanceof SignpostError)) throw e;
      const data = await gatherSettings(ctx, { pageError: e.message, rulesValues: values, flash: flashOf(c) });
      return c.html(renderSettingsPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  app.post("/settings/rollup", async (c) => {
    const ctx = c.get("ui");
    const { days } = readRollupDays(await c.req.raw.formData());
    if (days === null) {
      const e = invalidInput("days", "Must be a whole number from 1 to 90");
      const data = await gatherSettings(ctx, { pageError: e.message, flash: flashOf(c) });
      return c.html(renderSettingsPage(ctx, data), 400 as ContentfulStatusCode);
    }
    try {
      const run = await ctx.services.rollup.run({ days, trigger: "manual" }, ctx.identity);
      c.header(
        "Set-Cookie",
        makeFlash(
          run.status === "error" ? "err" : "ok",
          run.status === "error"
            ? (run.error ?? ctx.t("error_body"))
            : ctx.t("flash_rollup_done", { rows: run.rows_written }),
        ),
      );
      return c.redirect("/settings", 303);
    } catch (error) {
      const e = toSignpostError(error);
      if (!(e instanceof SignpostError)) throw e;
      const data = await gatherSettings(ctx, { pageError: e.message, flash: flashOf(c) });
      return c.html(renderSettingsPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  app.post("/settings/presets", async (c) => {
    const ctx = c.get("ui");
    const values = readPresetForm(await c.req.raw.formData());
    try {
      await ctx.services.presets.create(buildPresetInput(values), ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_preset_saved")));
      return c.redirect("/settings", 303);
    } catch (error) {
      const e = toSignpostError(error);
      if (!(e instanceof SignpostError)) throw e;
      const data = await gatherSettings(ctx, {
        presetForm: { mode: "new", values, error: e.message },
        flash: flashOf(c),
      });
      return c.html(renderSettingsPage(ctx, data), 400 as ContentfulStatusCode);
    }
  });

  app.post("/settings/presets/:id/update", async (c) => {
    const ctx = c.get("ui");
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isInteger(id) || id < 1) return notFoundPage(c);
    const values = readPresetForm(await c.req.raw.formData());
    try {
      await ctx.services.presets.update(id, buildPresetInput(values), ctx.identity);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_preset_saved")));
      return c.redirect("/settings", 303);
    } catch (error) {
      const e = toSignpostError(error);
      const data = await gatherSettings(ctx, {
        presetForm: { mode: "edit", values: { ...values, id }, error: e.message },
        flash: flashOf(c),
      });
      return c.html(renderSettingsPage(ctx, data), e.status as ContentfulStatusCode);
    }
  });

  app.post("/settings/presets/:id/delete", async (c) => {
    const ctx = c.get("ui");
    const id = Number.parseInt(c.req.param("id"), 10);
    if (!Number.isInteger(id) || id < 1) return notFoundPage(c);
    const form = await c.req.raw.formData();
    if (form.get("confirm") !== "1") {
      // Stage 1: re-render the page with the in-page confirmation (no window.confirm()).
      try {
        const preset = await ctx.services.presets.get(id);
        const data = await gatherSettings(ctx, { presetDelete: { id, name: preset.name }, flash: flashOf(c) });
        return c.html(renderSettingsPage(ctx, data));
      } catch (error) {
        return notFoundPage(c, error);
      }
    }
    try {
      await ctx.services.presets.delete(id);
      c.header("Set-Cookie", makeFlash("ok", ctx.t("flash_preset_deleted")));
      return c.redirect("/settings", 303);
    } catch (error) {
      const e = toSignpostError(error);
      const data = await gatherSettings(ctx, { pageError: e.message, flash: flashOf(c) });
      return c.html(renderSettingsPage(ctx, data), e.status as ContentfulStatusCode);
    }
  });

  app.notFound((c) => notFoundPage(c));

  app.onError((_error, c) => {
    const bare = bareLang(c.req.raw);
    securityHeaders(c, bare.nonce);
    return c.html(renderErrorPage(bare), 500 as ContentfulStatusCode);
  });

  return app;
}
