import { z } from "@hono/zod-openapi";
import { TimestampSchema } from "./common";
import { UtmInputShape } from "./utm";

export const PRESET_NAME_MAX_LENGTH = 64;

export const PresetIdSchema = z.coerce.number().int().positive().openapi({ example: 3 });

/** Preset names are free text (1-64 characters, no control characters), unique ignoring ASCII case. */
export const PresetNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(PRESET_NAME_MAX_LENGTH)
  .openapi({ example: "blog-threads" });

/**
 * A reusable set of UTM values. Applying one copies its non-empty values into a link; later edits to the
 * preset never change existing links. Fields may be left empty (typically campaign and content).
 */
export const UtmPresetSchema = z
  .object({
    id: PresetIdSchema,
    name: z.string(),
    utm_source: z.string().nullable(),
    utm_medium: z.string().nullable(),
    utm_campaign: z.string().nullable(),
    utm_term: z.string().nullable(),
    utm_content: z.string().nullable(),
    created_by: z.string(),
    updated_by: z.string(),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
  })
  .openapi("UtmPreset");
export type UtmPreset = z.infer<typeof UtmPresetSchema>;

/** Create. UTM values follow the settings' lower-casing and character rules; "required" is not enforced (presets are partial). */
export const UtmPresetInputSchema = z
  .object({ name: PresetNameSchema, ...UtmInputShape })
  .strict()
  .openapi("UtmPresetInput");
export type UtmPresetInput = z.input<typeof UtmPresetInputSchema>;

/** Update: any subset. `null` clears a field. No version: presets are small and last write wins. */
export const UtmPresetPatchSchema = z
  .object({ name: PresetNameSchema.optional(), ...UtmInputShape })
  .strict()
  .openapi("UtmPresetPatch");
export type UtmPresetPatch = z.input<typeof UtmPresetPatchSchema>;
