import { type Day, isRealDay } from "./common";

/**
 * Day arithmetic in REPORT_TZ. Days are `YYYY-MM-DD` strings; instants are `Date`s.
 * Pure functions on top of `Intl`, so they behave the same in workerd and Node.
 */

/** Throws if `tz` is not an IANA time zone name the runtime knows. */
export function assertTimeZone(tz: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    throw new RangeError(`Unknown time zone: ${tz}`);
  }
}

function zonedParts(date: Date, tz: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), mi: get("minute"), s: get("second") };
}

/** The calendar day an instant falls on in `tz`. */
export function dayOf(date: Date, tz: string): Day {
  const { y, m, d } = zonedParts(date, tz);
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** `addDays("2026-12-31", 1) === "2027-01-01"`. Negative `n` goes back. */
export function addDays(day: Day, n: number): Day {
  if (!isRealDay(day)) throw new RangeError(`Invalid day: ${day}`);
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whole days from `a` to `b` (`b - a`). */
export function diffDays(a: Day, b: Day): number {
  return Math.round((Date.parse(`${b}T00:00:00.000Z`) - Date.parse(`${a}T00:00:00.000Z`)) / 86_400_000);
}

/** Inclusive list of days from `from` to `to`. Empty if `to < from`. */
export function daysBetween(from: Day, to: Day): Day[] {
  const out: Day[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** The instant at which `day` starts in `tz` (local midnight; the first valid instant if midnight does not exist). */
export function startOfDay(day: Day, tz: string): Date {
  if (!isRealDay(day)) throw new RangeError(`Invalid day: ${day}`);
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const wall = Date.UTC(y, m - 1, d);
  // Offset of tz at an instant = (wall clock read as UTC) - instant.
  const offsetAt = (instant: number) => {
    const p = zonedParts(new Date(instant), tz);
    return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(instant / 1000) * 1000;
  };
  let guess = wall - offsetAt(wall);
  // The offset at the guess can differ across a DST change; correct once.
  const corrected = wall - offsetAt(guess);
  if (corrected !== guess) guess = corrected;
  return new Date(guess);
}

/** The earlier of two days (string comparison is calendar order for `YYYY-MM-DD`). */
function minDay(a: Day, b: Day): Day {
  if (a <= b) return a;
  return b;
}

/** The period names accepted by every report query. */
export const PERIODS = ["7d", "30d", "90d", "all"] as const;
export type Period = (typeof PERIODS)[number];

export interface ResolvedRange {
  /** First day, inclusive. */
  from: Day;
  /** Last day, inclusive. */
  to: Day;
}

/**
 * Resolves a report range. `Nd` means the last N days ending today (today included), in `tz`.
 * `all` starts at `earliestDay` (the first day with data) or, when there is none, at today.
 * Explicit `from` / `to` win over `period`; a missing `to` is today, a missing `from` is `earliestDay`.
 */
export function resolveRange(
  input: { period?: Period | undefined; from?: Day | undefined; to?: Day | undefined },
  now: Date,
  tz: string,
  options: { defaultPeriod?: Period; earliestDay?: Day | null } = {},
): ResolvedRange {
  const today = dayOf(now, tz);
  const explicit = input.from !== undefined || input.to !== undefined;
  const to = input.to ?? today;
  if (explicit) {
    const from = input.from ?? options.earliestDay ?? to;
    return { from: minDay(from, to), to };
  }
  const period = input.period ?? options.defaultPeriod ?? "30d";
  if (period === "all") {
    const earliest = options.earliestDay ?? today;
    return { from: minDay(earliest, to), to };
  }
  const n = Number.parseInt(period, 10);
  return { from: addDays(to, -(n - 1)), to };
}

export interface RollupWindow {
  /** First REPORT_TZ day recomputed. */
  first_day: Day;
  /** Last REPORT_TZ day recomputed (today). */
  last_day: Day;
  /** Start instant (inclusive): local midnight of `first_day`. */
  start: Date;
  /** End instant (exclusive): `now`. */
  end: Date;
}

/**
 * Rollup window: the last `days` REPORT_TZ days including today, from local midnight of the first day up to `now`.
 * With `days = 2` at 00:30 it covers yesterday (complete) and the first 30 minutes of today, so the run just after
 * midnight finalises yesterday. Reruns recompute the same days and produce the same rows.
 */
export function rollupWindow(days: number, now: Date, tz: string): RollupWindow {
  if (!Number.isInteger(days) || days < 1 || days > 90) throw new RangeError("days must be an integer from 1 to 90");
  const last_day = dayOf(now, tz);
  const first_day = addDays(last_day, -(days - 1));
  return { first_day, last_day, start: startOfDay(first_day, tz), end: now };
}
