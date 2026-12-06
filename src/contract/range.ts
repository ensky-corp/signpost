import { z } from "@hono/zod-openapi";
import { DaySchema } from "./common";
import { PERIODS } from "./time";

/**
 * Range fields shared by every report query. Give `period` (last N days ending today in REPORT_TZ) or
 * `from` / `to` (inclusive days), not both. See `resolveRange` for the exact rules.
 */
export const RangeQueryShape = {
  period: z.enum(PERIODS).optional().openapi({ example: "30d" }),
  from: DaySchema.optional(),
  to: DaySchema.optional(),
};
export const RangeQuerySchema = z.object(RangeQueryShape);
export type RangeQuery = z.input<typeof RangeQuerySchema>;

/** Rejects `period` together with `from` / `to`, and `from` after `to`. Use as `.superRefine(rangeRefinement)`. */
export function rangeRefinement(
  value: { period?: unknown; from?: string | undefined; to?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (value.period !== undefined && (value.from !== undefined || value.to !== undefined)) {
    ctx.addIssue({ code: "custom", message: "Give period or from/to, not both", path: ["period"] });
  }
  if (value.from !== undefined && value.to !== undefined && value.from > value.to) {
    ctx.addIssue({ code: "custom", message: "from must not be after to", path: ["from"] });
  }
}

/** The range a result was computed for. Echoed in every report result. */
export const ResolvedRangeSchema = z
  .object({ from: DaySchema, to: DaySchema })
  .openapi("Range", { description: "Inclusive days in REPORT_TZ." });
