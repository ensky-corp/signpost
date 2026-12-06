import { z } from "@hono/zod-openapi";

/** Link ids are D1 INTEGER AUTOINCREMENT values. */
export const LinkIdSchema = z.coerce.number().int().positive().openapi({ example: 42 });
export type LinkId = number;

/**
 * Timestamps are ISO-8601 UTC strings with milliseconds and a `Z` suffix, everywhere: D1, REST, MCP, RPC.
 * Input may carry any offset; the service normalises with `normalizeTimestamp` before storing.
 */
export const TimestampSchema = z.string().openapi({ example: "2026-12-06T08:30:00.000Z" });
export type Timestamp = string;

export const TimestampInputSchema = z
  .string()
  .datetime({ offset: true })
  .openapi({ example: "2026-12-31T23:59:59+08:00", description: "ISO-8601 datetime; an offset is allowed." });

/** `YYYY-MM-DD` in REPORT_TZ. */
export const DaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((s) => isRealDay(s), "Not a real calendar day")
  .openapi({ example: "2026-12-06" });
export type Day = string;

export function isRealDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

/** Normalises an ISO-8601 datetime to `toISOString()` form so strings compare as times. */
export function normalizeTimestamp(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Invalid timestamp: ${value}`);
  return d.toISOString();
}

/** One page of a list. `next_cursor` is opaque; null means the last page. */
export interface Page<T> {
  items: T[];
  next_cursor: string | null;
}

export function pageSchema<T extends z.ZodType>(item: T, name?: string) {
  const schema = z.object({ items: z.array(item), next_cursor: z.string().nullable() });
  return name ? schema.openapi(name) : schema;
}

/** Who performed a write. Stored as `"<kind>:<id>"` in `created_by` / `updated_by`. */
export const IdentitySchema = z
  .object({
    kind: z.enum(["user", "service", "rpc"]),
    id: z
      .string()
      .min(1)
      .max(200)
      // No control characters.
      .refine((s) => ![...s].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127), "No control characters"),
  })
  .openapi("Identity");
export type Identity = z.infer<typeof IdentitySchema>;

/** `user:alice@example.com`, `service:abc123.access`, `rpc:social`. */
export function identityToString(identity: Identity): string {
  return `${identity.kind}:${identity.id}`;
}

export function parseIdentity(value: string): Identity | null {
  const i = value.indexOf(":");
  if (i < 1) return null;
  const parsed = IdentitySchema.safeParse({ kind: value.slice(0, i), id: value.slice(i + 1) });
  return parsed.success ? parsed.data : null;
}
