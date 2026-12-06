import { addDays, dayOf, type RollupWindow, startOfDay } from "../contract";

/**
 * Time bucketing for the rollup. Analytics Engine timestamps are UTC and the SQL API's time-zone support is not relied
 * on, so the query groups by UTC buckets and the code maps each bucket to a REPORT_TZ day.
 */

/** Days of the window per Analytics Engine query. 90 days is at most 13 slices, so a manual run stays far below the subrequest limit. */
export const ROLLUP_SLICE_DAYS = 7;

/**
 * Bucket width: 60 minutes when every day in the window starts on a whole UTC hour (all whole-hour zones, including
 * DST changes), else 15 minutes (zones such as India or Nepal; offsets are multiples of 15 minutes).
 * A bucket never straddles a REPORT_TZ midnight, so each maps to exactly one day.
 */
export function bucketMinutesFor(window: Pick<RollupWindow, "first_day" | "last_day">, tz: string): 15 | 60 {
  for (let day = window.first_day; day <= window.last_day; day = addDays(day, 1)) {
    const start = startOfDay(day, tz);
    if (start.getUTCMinutes() !== 0 || start.getUTCSeconds() !== 0) return 15;
  }
  return 60;
}

export interface Slice {
  start: Date;
  end: Date;
}

/** Splits the window into queries of at most `ROLLUP_SLICE_DAYS` local days; the last one ends at `window.end`. */
export function sliceWindow(window: RollupWindow, tz: string, sliceDays = ROLLUP_SLICE_DAYS): Slice[] {
  const slices: Slice[] = [];
  let first = window.first_day;
  while (first <= window.last_day) {
    const next = addDays(first, sliceDays);
    const start = startOfDay(first, tz);
    const boundary = startOfDay(next, tz);
    const end = new Date(Math.min(boundary.getTime(), window.end.getTime()));
    if (end > start) slices.push({ start, end });
    first = next;
  }
  return slices;
}

/** Memoised bucket (epoch seconds) to REPORT_TZ day; `Intl` is slow and the same bucket repeats once per link. */
export function createDayMapper(tz: string): (bucketSeconds: number) => string {
  const cache = new Map<number, string>();
  return (bucket) => {
    let day = cache.get(bucket);
    if (day === undefined) {
      day = dayOf(new Date(bucket * 1000), tz);
      cache.set(bucket, day);
    }
    return day;
  };
}
