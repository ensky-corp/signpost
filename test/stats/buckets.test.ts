import { describe, expect, it } from "vitest";
import { bucketMinutesFor, createDayMapper, ROLLUP_SLICE_DAYS, sliceWindow } from "../../src/analytics/buckets";
import { rollupWindow } from "../../src/contract";
import { NOW } from "./helpers";

describe("bucketing", () => {
  it("uses hourly buckets for whole-hour zones and 15 minutes otherwise", () => {
    for (const tz of ["UTC", "Asia/Taipei", "America/New_York", "Europe/Berlin"]) {
      expect(bucketMinutesFor(rollupWindow(90, NOW, tz), tz), tz).toBe(60);
    }
    expect(bucketMinutesFor(rollupWindow(2, NOW, "Asia/Kolkata"), "Asia/Kolkata")).toBe(15);
    expect(bucketMinutesFor(rollupWindow(2, NOW, "Asia/Kathmandu"), "Asia/Kathmandu")).toBe(15);
  });

  it("maps buckets to days in the report zone", () => {
    const taipei = createDayMapper("Asia/Taipei");
    expect(taipei(Date.parse("2026-12-05T15:00:00Z") / 1000)).toBe("2026-12-05");
    expect(taipei(Date.parse("2026-12-05T16:00:00Z") / 1000)).toBe("2026-12-06");
    const kolkata = createDayMapper("Asia/Kolkata");
    expect(kolkata(Date.parse("2026-12-05T18:15:00Z") / 1000)).toBe("2026-12-05");
    expect(kolkata(Date.parse("2026-12-05T18:30:00Z") / 1000)).toBe("2026-12-06");
  });

  it("slices a 90-day window into 7-day queries that cover it exactly once", () => {
    const window = rollupWindow(90, NOW, "UTC");
    const slices = sliceWindow(window, "UTC");
    expect(slices).toHaveLength(Math.ceil(90 / ROLLUP_SLICE_DAYS));
    expect(slices[0]?.start.toISOString()).toBe(window.start.toISOString());
    expect(slices.at(-1)?.end.toISOString()).toBe(NOW.toISOString());
    for (let i = 1; i < slices.length; i++) {
      expect(slices[i]?.start.toISOString()).toBe(slices[i - 1]?.end.toISOString());
    }
  });

  it("skips an empty slice when now is exactly midnight", () => {
    const midnight = new Date("2026-12-06T00:00:00.000Z");
    const slices = sliceWindow(rollupWindow(8, midnight, "UTC"), "UTC");
    expect(slices.every((s) => s.end > s.start)).toBe(true);
    expect(slices.at(-1)?.end.toISOString()).toBe(midnight.toISOString());
  });
});
