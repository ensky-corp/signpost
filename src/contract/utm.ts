import { z } from "@hono/zod-openapi";
import { type Issue, invalidInputIssues } from "./errors";

export const UTM_FIELDS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;
export type UtmField = (typeof UTM_FIELDS)[number];

export const UTM_MAX_LENGTH = 100;

/** The five UTM values of a link or preset. `null` means not set. */
export type UtmFields = Record<UtmField, string | null>;
export const EMPTY_UTM: Readonly<UtmFields> = Object.freeze({
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  utm_term: null,
  utm_content: null,
});

/** UTM fields as they arrive from a caller: omitted keeps/does nothing, `null` clears, a string sets. */
const utmValue = z
  .string()
  .max(UTM_MAX_LENGTH * 2)
  .nullable()
  .optional();
export const UtmInputShape = {
  utm_source: utmValue.openapi({ example: "threads" }),
  utm_medium: utmValue.openapi({ example: "social" }),
  utm_campaign: utmValue.openapi({ example: "spring-sale" }),
  utm_term: utmValue,
  utm_content: utmValue,
};
export const UtmInputSchema = z.object(UtmInputShape);
export type UtmInput = z.infer<typeof UtmInputSchema>;

/** Name of a preset to copy values from. Resolved by the service; see `mergeUtm`. */
export const UtmPresetRefSchema = z.string().min(1).max(64).optional().openapi({
  example: "blog-threads",
  description: "Name of a UTM preset. Its non-empty values are copied, then explicit fields override.",
});

// ----- Rules (stored in settings) --------------------------------------------------------------------------------

/**
 * Allowed characters are a set of fixed tokens, never a user-supplied pattern. Ranges are whole classes;
 * the rest are single punctuation characters.
 */
export const UTM_CHAR_TOKENS = ["a-z", "A-Z", "0-9", ".", "_", "+", "-", "~"] as const;
export type UtmCharToken = (typeof UTM_CHAR_TOKENS)[number];

export const UTM_REQUIRED_OPTIONS = ["source_medium_campaign", "source_medium", "none"] as const;
export type UtmRequired = (typeof UTM_REQUIRED_OPTIONS)[number];

export const UtmRulesSchema = z
  .object({
    lowercase: z.boolean().openapi({ description: "Lower-case values before checking them." }),
    allowed_chars: z
      .array(z.enum(UTM_CHAR_TOKENS))
      .min(1)
      .openapi({ example: ["a-z", "0-9", ".", "_", "+", "-"] }),
    required: z
      .enum(UTM_REQUIRED_OPTIONS)
      .openapi({ description: "Fields that must be set once any UTM field is set." }),
  })
  .openapi("UtmRules");
export type UtmRules = z.infer<typeof UtmRulesSchema>;

export const DEFAULT_UTM_RULES: UtmRules = {
  lowercase: true,
  allowed_chars: ["a-z", "0-9", ".", "_", "+", "-"],
  required: "source_medium_campaign",
};

export function requiredFields(required: UtmRequired): UtmField[] {
  if (required === "none") return [];
  return required === "source_medium" ? ["utm_source", "utm_medium"] : ["utm_source", "utm_medium", "utm_campaign"];
}

/** True if `ch` (one UTF-16 code unit) is in the allowed set. */
function allowedChar(ch: string, tokens: readonly UtmCharToken[]): boolean {
  const c = ch.charCodeAt(0);
  return tokens.some((token) => {
    switch (token) {
      case "a-z":
        return c >= 97 && c <= 122;
      case "A-Z":
        return c >= 65 && c <= 90;
      case "0-9":
        return c >= 48 && c <= 57;
      default:
        return ch === token;
    }
  });
}

// ----- Merge and validate ----------------------------------------------------------------------------------------

export function pickUtm(source: Partial<Record<UtmField, string | null | undefined>>): UtmFields {
  return {
    utm_source: source.utm_source ?? null,
    utm_medium: source.utm_medium ?? null,
    utm_campaign: source.utm_campaign ?? null,
    utm_term: source.utm_term ?? null,
    utm_content: source.utm_content ?? null,
  };
}

/**
 * `utm_preset` semantics for create and update, in one function.
 *
 * For each field, in order:
 *   1. the caller gave it explicitly (a string sets it, `null` clears it)  -> that value;
 *   2. a preset is applied and the preset has a value for it                -> the preset's value;
 *   3. otherwise                                                            -> `current` (all `null` on create).
 *
 * A preset's `null` fields are "not specified": they never clear a current value. To clear, pass `null` explicitly.
 */
export function mergeUtm(current: UtmFields, preset: UtmFields | null, explicit: UtmInput): UtmFields {
  const out = { ...current };
  for (const field of UTM_FIELDS) {
    const given = explicit[field];
    if (given !== undefined) out[field] = given;
    else if (preset && preset[field] !== null) out[field] = preset[field];
  }
  return out;
}

/**
 * Trims, treats empty strings as unset, lower-cases when the rules say so, then validates. Pure.
 * Validation only applies when any field is set: with all five unset the result is all `null` and always valid.
 * With `partial: true` (presets) the `required` rule is skipped; length and characters still apply.
 * Throws `invalid_input` listing every problem.
 */
export function normalizeUtm(
  fields: Partial<UtmFields>,
  rules: UtmRules,
  options: { partial?: boolean } = {},
): UtmFields {
  const out = {} as UtmFields;
  const issues: Issue[] = [];
  for (const field of UTM_FIELDS) {
    let value = fields[field] ?? null;
    if (value !== null) {
      value = value.trim();
      if (value === "") value = null;
      else if (rules.lowercase) value = value.toLowerCase();
    }
    out[field] = value;
    if (value === null) continue;
    if (value.length > UTM_MAX_LENGTH) {
      issues.push({ path: field, message: `${field} must be at most ${UTM_MAX_LENGTH} characters` });
      continue;
    }
    const bad = [...value].find((ch) => ch.length !== 1 || !allowedChar(ch, rules.allowed_chars));
    if (bad !== undefined) {
      issues.push({
        path: field,
        message: `${field} contains a character that is not allowed (allowed: ${rules.allowed_chars.join(" ")})`,
      });
    }
  }
  const anySet = UTM_FIELDS.some((f) => out[f] !== null);
  if (anySet && !options.partial) {
    for (const field of requiredFields(rules.required)) {
      if (out[field] === null) issues.push({ path: field, message: `${field} is required when any UTM field is set` });
    }
  }
  if (issues.length > 0) throw invalidInputIssues(issues);
  return out;
}

export function hasAnyUtm(fields: UtmFields): boolean {
  return UTM_FIELDS.some((f) => fields[f] !== null);
}

export function sameUtm(a: UtmFields, b: UtmFields): boolean {
  return UTM_FIELDS.every((f) => a[f] === b[f]);
}

/**
 * Target plus UTM, as the redirect sends it. Existing parameters with the same name as a set UTM field are
 * removed; the UTM parameters are appended in field order. Other parameters and the fragment are left as they were.
 */
export function buildFinalUrl(target: string, utm: UtmFields): string {
  if (!hasAnyUtm(utm)) return target;
  const url = new URL(target);
  const names = new Set<string>(UTM_FIELDS.filter((f) => utm[f] !== null));
  const kept = url.search
    .slice(1)
    .split("&")
    .filter((part) => {
      if (part === "") return false;
      const name = part.split("=", 1)[0] ?? "";
      let decoded = name;
      try {
        decoded = decodeURIComponent(name.replace(/\+/g, " "));
      } catch {
        // Keep undecodable names as they are.
      }
      return !names.has(decoded);
    });
  for (const field of UTM_FIELDS) {
    const value = utm[field];
    if (value !== null) kept.push(`${field}=${encodeURIComponent(value)}`);
  }
  url.search = kept.length > 0 ? `?${kept.join("&")}` : "";
  return url.href;
}
