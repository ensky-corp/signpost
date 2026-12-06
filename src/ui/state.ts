/**
 * Request-side state for the UI: language and flash cookies, list filters, and HTML form values
 * (create, update, UTM edit). All raw form strings are kept as strings; turning them into API
 * inputs happens in `buildCreateInput` / `buildPatch`, which throw `SignpostError`s the app layer
 * renders back into the form.
 */
import {
  addDays,
  type Day,
  dayOf,
  type Identity,
  invalidInput,
  isRealDay,
  type Link,
  type LinkInput,
  type LinkPatch,
  startOfDay,
} from "../contract";
import { type Lang, langFromAcceptLanguage, normalizeLang } from "./i18n";

// ----- Cookies ------------------------------------------------------------------------------------------------------

export const LANG_COOKIE = "signpost_lang";
export const FLASH_COOKIE = "signpost_flash";

export interface Flash {
  kind: "ok" | "err";
  text: string;
}

export function setCookieHeader(name: string, value: string, maxAge?: number): string {
  const parts = [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", "Secure"];
  if (maxAge !== undefined) parts.push(`Max-Age=${maxAge}`);
  return parts.join("; ");
}

export function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (header === null) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

const encodeFlash = (flash: Flash): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(flash))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const decodeFlash = (value: string): Flash | null => {
  try {
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)),
    );
    const parsed = JSON.parse(json) as { kind?: unknown; text?: unknown };
    if ((parsed.kind === "ok" || parsed.kind === "err") && typeof parsed.text === "string") {
      return { kind: parsed.kind, text: parsed.text };
    }
    return null;
  } catch {
    return null;
  }
};

/** Reads and clears the flash cookie (the caller adds the delete header to the response). */
export function takeFlash(request: Request): Flash | null {
  const raw = readCookie(request, FLASH_COOKIE);
  return raw === null ? null : decodeFlash(raw);
}

export function makeFlash(kind: "ok" | "err", text: string): string {
  return setCookieHeader(FLASH_COOKIE, encodeFlash({ kind, text }), 60);
}

// ----- Language -----------------------------------------------------------------------------------------------------

/** The request's language: `?lang=` (with a redirect), else cookie, else `Accept-Language`, else en. */
export function resolveLang(request: Request): { lang: Lang; redirect: URL | null } {
  const url = new URL(request.url);
  const wanted = normalizeLang(url.searchParams.get("lang"));
  if (wanted) {
    const redirect = new URL(url);
    redirect.searchParams.delete("lang");
    return { lang: wanted, redirect };
  }
  const fromCookie = normalizeLang(readCookie(request, LANG_COOKIE));
  if (fromCookie) return { lang: fromCookie, redirect: null };
  return { lang: langFromAcceptLanguage(request.headers.get("Accept-Language")), redirect: null };
}

// ----- List filters -------------------------------------------------------------------------------------------------

export const STATUS_FILTERS = ["active", "disabled", "deleted", "all"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export const SORT_CHOICES = [
  "created_at:desc",
  "created_at:asc",
  "updated_at:desc",
  "path:asc",
  "clicks:desc",
] as const;
export type SortChoice = (typeof SORT_CHOICES)[number];
export const DEFAULT_SORT: SortChoice = "created_at:desc";
export const LIST_PAGE_SIZE = 50;

export interface FiltersState {
  q?: string;
  host?: string;
  campaign?: string;
  tag?: string;
  utm?: "none" | "any";
  status: StatusFilter;
  period?: "7d" | "30d" | "90d" | "all";
  sort: SortChoice;
  cursor?: string;
  limit?: number;
}

/** Reads filters from a UI URL; unknown or malformed values fall back to defaults. */
export function readFilters(url: URL): FiltersState {
  const params = url.searchParams;
  const str = (name: string, max: number) => {
    const value = params.get(name)?.trim();
    return value && value.length <= max ? value : undefined;
  };
  const status = STATUS_FILTERS.includes(params.get("status") as StatusFilter)
    ? (params.get("status") as StatusFilter)
    : "active";
  const sort = SORT_CHOICES.includes(params.get("sort") as SortChoice)
    ? (params.get("sort") as SortChoice)
    : DEFAULT_SORT;
  const utmRaw = params.get("utm");
  const periodRaw = params.get("period");
  const limitRaw = Number.parseInt(params.get("limit") ?? "", 10);
  return {
    q: str("q", 100),
    host: str("host", 253),
    campaign: str("utm_campaign", 100),
    tag: str("tag", 40),
    utm: utmRaw === "none" || utmRaw === "any" ? utmRaw : undefined,
    status,
    period:
      periodRaw === "7d" || periodRaw === "30d" || periodRaw === "90d" || periodRaw === "all" ? periodRaw : undefined,
    sort,
    cursor: str("cursor", 512),
    limit: Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 100 ? limitRaw : undefined,
  };
}

/** Query string for a link to the same list with (possibly changed) filters. */
export function filtersQuery(filters: FiltersState, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  const put = (key: string, value: string | undefined) => {
    if (value !== undefined && value !== "") params.set(key, value);
  };
  put("q", filters.q);
  put("host", filters.host);
  put("utm_campaign", filters.campaign);
  put("tag", filters.tag);
  put("utm", filters.utm);
  if (filters.status !== "active") put("status", filters.status);
  put("period", filters.period);
  if (filters.sort !== DEFAULT_SORT) put("sort", filters.sort);
  put("cursor", filters.cursor);
  if (filters.limit !== undefined) put("limit", String(filters.limit));
  for (const [key, value] of Object.entries(extra)) put(key, value);
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

// ----- Create form --------------------------------------------------------------------------------------------------

export interface CreateFormValues {
  host: string;
  path: string;
  target_url: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_term: string;
  utm_content: string;
  utm_preset: string;
  tags: string;
  expires_day: string;
  redirect_code: string;
}

export interface CreateFormState {
  values: CreateFormValues;
  error: string | null;
  issues: { path: string; message: string }[];
}

export const EMPTY_CREATE_FORM: CreateFormValues = {
  host: "",
  path: "",
  target_url: "",
  utm_source: "",
  utm_medium: "",
  utm_campaign: "",
  utm_term: "",
  utm_content: "",
  utm_preset: "",
  tags: "",
  expires_day: "",
  redirect_code: "",
};

export function readCreateForm(form: FormData, defaultHost: string): CreateFormValues {
  const str = (name: string) => (form.get(name) ?? "").toString().trim();
  return {
    host: str("host") || defaultHost,
    path: str("path"),
    target_url: str("target_url"),
    utm_source: str("utm_source"),
    utm_medium: str("utm_medium"),
    utm_campaign: str("utm_campaign"),
    utm_term: str("utm_term"),
    utm_content: str("utm_content"),
    utm_preset: str("utm_preset"),
    tags: str("tags"),
    expires_day: str("expires_day"),
    redirect_code: str("redirect_code"),
  };
}

const endOfDayIso = (instant: Day, tz: string): string =>
  new Date(startOfDay(addDays(instant, 1), tz).getTime() - 1).toISOString();

/** Turns form values into a `LinkInput`; a date-only expiry becomes the last instant of that REPORT_TZ day. */
export function buildCreateInput(values: CreateFormValues, tz: string): LinkInput {
  const utm = {
    ...(values.utm_source === "" ? null : { utm_source: values.utm_source }),
    ...(values.utm_medium === "" ? null : { utm_medium: values.utm_medium }),
    ...(values.utm_campaign === "" ? null : { utm_campaign: values.utm_campaign }),
    ...(values.utm_term === "" ? null : { utm_term: values.utm_term }),
    ...(values.utm_content === "" ? null : { utm_content: values.utm_content }),
  };
  const tags =
    values.tags === ""
      ? []
      : values.tags
          .split(",")
          .map((t) => t.trim())
          .filter((t) => t !== "");
  let expires_at: string | undefined;
  if (values.expires_day !== "") {
    if (!isRealDay(values.expires_day)) throw invalidInput("expires_at", "Not a real calendar day");
    expires_at = endOfDayIso(values.expires_day, tz);
  }
  const redirect_code = parseRedirectCode(values.redirect_code);
  return {
    host: values.host === "" ? undefined : values.host,
    path: values.path === "" ? undefined : values.path,
    target_url: values.target_url,
    ...utm,
    utm_preset: values.utm_preset === "" ? undefined : values.utm_preset,
    expires_at,
    redirect_code,
    tags: tags.length > 0 ? tags : undefined,
  };
}

/** Parses the form's redirect code; empty keeps the default, anything else must be a valid code. */
function parseRedirectCode(raw: string): 301 | 302 | 307 | 308 | undefined {
  if (raw === "") return undefined;
  const code = Number.parseInt(raw, 10);
  if (code === 301 || code === 302 || code === 307 || code === 308) return code;
  throw invalidInput("redirect_code", "Must be 301, 302, 307 or 308");
}

// ----- Update and UTM forms -----------------------------------------------------------------------------------------

export interface UtmFormValues {
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_term: string;
  utm_content: string;
  utm_preset: string;
}

export interface UpdateFormValues {
  version: string;
  target_url_present: boolean;
  target_url: string;
  tags_present: boolean;
  tags: string;
  expires_present: boolean;
  expires_day: string;
  clear_expires: boolean;
  redirect_present: boolean;
  redirect_code: string;
  utm: UtmFormValues;
  utm_present: boolean;
}

const readUtmForm = (form: FormData): UtmFormValues => {
  const str = (name: string) => (form.get(name) ?? "").toString().trim();
  return {
    utm_source: str("utm_source"),
    utm_medium: str("utm_medium"),
    utm_campaign: str("utm_campaign"),
    utm_term: str("utm_term"),
    utm_content: str("utm_content"),
    utm_preset: str("utm_preset"),
  };
};

/**
 * Reads an update form. Fields the form did not contain (a UTM-only form has no tags or expiry)
 * keep their current value on the link; UTM fields the form contained with an empty value clear it.
 */
export function readUpdateForm(form: FormData): UpdateFormValues {
  const str = (name: string) => (form.get(name) ?? "").toString().trim();
  const has = (name: string) => form.get(name) !== null;
  return {
    version: str("version"),
    target_url_present: has("target_url"),
    target_url: str("target_url"),
    tags_present: has("tags"),
    tags: str("tags"),
    expires_present: has("expires_day") || has("clear_expires"),
    expires_day: str("expires_day"),
    clear_expires: has("clear_expires"),
    redirect_present: has("redirect_code"),
    redirect_code: str("redirect_code"),
    utm: readUtmForm(form),
    utm_present: has("utm_present"),
  };
}

export function formFromLink(link: Link, tz: string): UpdateFormValues {
  return {
    version: String(link.version),
    target_url_present: true,
    target_url: link.target_url,
    tags_present: true,
    tags: link.tags.join(", "),
    expires_present: true,
    expires_day: link.expires_at === null ? "" : dayOf(new Date(link.expires_at), tz),
    clear_expires: false,
    redirect_present: true,
    redirect_code: String(link.redirect_code),
    utm: {
      utm_source: link.utm_source ?? "",
      utm_medium: link.utm_medium ?? "",
      utm_campaign: link.utm_campaign ?? "",
      utm_term: link.utm_term ?? "",
      utm_content: link.utm_content ?? "",
      utm_preset: "",
    },
    utm_present: false,
  };
}

/** `null` means "the field was in the form but empty", so the value clears; `undefined` keeps it. */
function utmField(value: string): string | null | undefined {
  return value === "" ? null : value;
}

/** Builds a `LinkPatch` from the edit form. Empty UTM fields clear; absent fields keep their value. */
export function buildPatch(values: UpdateFormValues, tz: string): { patch: LinkPatch; version: number } {
  const version = Number.parseInt(values.version, 10);
  if (!Number.isInteger(version) || version < 1) throw invalidInput("version", "The form is missing its version");
  const patch: LinkPatch = { version };
  if (values.target_url_present) patch.target_url = values.target_url;
  if (values.tags_present) {
    patch.tags =
      values.tags === ""
        ? []
        : values.tags
            .split(",")
            .map((t) => t.trim())
            .filter((t) => t !== "");
  }
  if (values.clear_expires || (values.expires_present && values.expires_day === "")) {
    patch.expires_at = null;
  } else if (values.expires_present) {
    if (!isRealDay(values.expires_day)) throw invalidInput("expires_at", "Not a real calendar day");
    patch.expires_at = endOfDayIso(values.expires_day, tz);
  }
  if (values.redirect_present) {
    patch.redirect_code = parseRedirectCode(values.redirect_code);
  }
  if (values.utm_present) {
    if (values.utm.utm_preset !== "") patch.utm_preset = values.utm.utm_preset;
    patch.utm_source = utmField(values.utm.utm_source);
    patch.utm_medium = utmField(values.utm.utm_medium);
    patch.utm_campaign = utmField(values.utm.utm_campaign);
    patch.utm_term = utmField(values.utm.utm_term);
    patch.utm_content = utmField(values.utm.utm_content);
  }
  return { patch, version };
}

/** The `UtmMovePreviewInput` for the preview button (same fields as the UTM edit form). */
export function buildUtmPreviewInput(linkId: number, values: UtmFormValues) {
  return {
    link_id: linkId,
    utm_source: utmField(values.utm_source),
    utm_medium: utmField(values.utm_medium),
    utm_campaign: utmField(values.utm_campaign),
    utm_term: utmField(values.utm_term),
    utm_content: utmField(values.utm_content),
    ...(values.utm_preset === "" ? {} : { utm_preset: values.utm_preset }),
  };
}

// ----- Identity display ---------------------------------------------------------------------------------------------

/** `user:alice@example.com` → `alice@example.com`, shortened for table cells. */
export function shortIdentity(stored: string, max = 24): string {
  const i = stored.indexOf(":");
  const bare = i > 0 ? stored.slice(i + 1) : stored;
  return bare.length > max ? `${bare.slice(0, max - 1)}…` : bare;
}

/** The identity for the header (`ensky@example.com`). */
export function identityLabel(identity: Identity): string {
  return identity.id;
}
