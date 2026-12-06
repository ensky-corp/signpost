import { z } from "@hono/zod-openapi";
import { DEFAULT_UTM_RULES, UtmRulesSchema } from "./utm";

/** Random path length limits (settings page: 4-16, default 7). */
export const PATH_LENGTH_MIN = 4;
export const PATH_LENGTH_MAX = 16;

export const REDIRECT_CODES = [301, 302, 307, 308] as const;
export const RedirectCodeSchema = z
  .union([z.literal(301), z.literal(302), z.literal(307), z.literal(308)])
  .openapi({ example: 302, description: "302 (default) counts every visit; 301 and 308 may be cached by browsers." });
export type RedirectCode = (typeof REDIRECT_CODES)[number];

/**
 * Settings: shared by everyone, stored in D1 `settings` as one row per flattened key (`defaults.host`,
 * `utm.lowercase`, ...) holding JSON. A missing row means the default. Environment-level configuration
 * (mounts, time zone) is not a setting.
 */
export const SettingsSchema = z
  .object({
    defaults: z.object({
      host: z
        .string()
        .nullable()
        .openapi({ description: "Mount host preselected for new links. Null: the only mount, or none." }),
      path_length: z
        .number()
        .int()
        .min(PATH_LENGTH_MIN)
        .max(PATH_LENGTH_MAX)
        .openapi({ description: "Length of generated paths." }),
      redirect_code: RedirectCodeSchema,
    }),
    stats: z.object({
      count_bots: z.boolean().openapi({
        description:
          "Admin UI headline click numbers include crawlers and previews. Stats results always carry both numbers.",
      }),
    }),
    utm: UtmRulesSchema,
  })
  .openapi("Settings");
export type Settings = z.infer<typeof SettingsSchema>;

/** Partial update: any subset of the leaf values. */
export const SettingsPatchSchema = z
  .object({
    defaults: SettingsSchema.shape.defaults.partial(),
    stats: SettingsSchema.shape.stats.partial(),
    utm: UtmRulesSchema.partial(),
  })
  .partial()
  .openapi("SettingsPatch");
export type SettingsPatch = z.input<typeof SettingsPatchSchema>;

export const DEFAULT_SETTINGS: Settings = {
  defaults: { host: null, path_length: 7, redirect_code: 302 },
  stats: { count_bots: false },
  utm: DEFAULT_UTM_RULES,
};

/** Flattened keys, in the order they are stored. */
export const SETTING_KEYS = [
  "defaults.host",
  "defaults.path_length",
  "defaults.redirect_code",
  "stats.count_bots",
  "utm.lowercase",
  "utm.allowed_chars",
  "utm.required",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];

/** Builds `Settings` from stored rows (`value` is JSON text). Unknown keys and unparseable values fall back to defaults. */
export function settingsFromRows(rows: readonly { key: string; value: string }[]): Settings {
  const flat: Record<string, unknown> = {};
  for (const row of rows) {
    try {
      flat[row.key] = JSON.parse(row.value);
    } catch {
      // Ignore: the default applies.
    }
  }
  const candidate = {
    defaults: {
      host: flat["defaults.host"] ?? DEFAULT_SETTINGS.defaults.host,
      path_length: flat["defaults.path_length"] ?? DEFAULT_SETTINGS.defaults.path_length,
      redirect_code: flat["defaults.redirect_code"] ?? DEFAULT_SETTINGS.defaults.redirect_code,
    },
    stats: { count_bots: flat["stats.count_bots"] ?? DEFAULT_SETTINGS.stats.count_bots },
    utm: {
      lowercase: flat["utm.lowercase"] ?? DEFAULT_SETTINGS.utm.lowercase,
      allowed_chars: flat["utm.allowed_chars"] ?? DEFAULT_SETTINGS.utm.allowed_chars,
      required: flat["utm.required"] ?? DEFAULT_SETTINGS.utm.required,
    },
  };
  const parsed = SettingsSchema.safeParse(candidate);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

/** Flattens a patch into `[key, jsonText]` pairs to upsert. Only keys present in the patch are returned. */
export function settingsPatchToRows(patch: SettingsPatch): { key: SettingKey; value: string }[] {
  const rows: { key: SettingKey; value: string }[] = [];
  const add = (key: SettingKey, value: unknown) => {
    if (value !== undefined) rows.push({ key, value: JSON.stringify(value) });
  };
  add("defaults.host", patch.defaults?.host);
  add("defaults.path_length", patch.defaults?.path_length);
  add("defaults.redirect_code", patch.defaults?.redirect_code);
  add("stats.count_bots", patch.stats?.count_bots);
  add("utm.lowercase", patch.utm?.lowercase);
  add("utm.allowed_chars", patch.utm?.allowed_chars);
  add("utm.required", patch.utm?.required);
  return rows;
}
