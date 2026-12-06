import { describe, expect, it } from "vitest";
import {
  addDays,
  assertTimeZone,
  dayOf,
  daysBetween,
  diffDays,
  resolveRange,
  rollupWindow,
  startOfDay,
} from "../../src/contract";

describe("days", () => {
  it("finds the day in a time zone", () => {
    const t = new Date("2026-12-05T17:30:00Z");
    expect(dayOf(t, "UTC")).toBe("2026-12-05");
    expect(dayOf(t, "Asia/Taipei")).toBe("2026-12-06");
    expect(dayOf(t, "America/Los_Angeles")).toBe("2026-12-05");
  });

  it("does day arithmetic", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(diffDays("2026-12-01", "2026-12-06")).toBe(5);
    expect(daysBetween("2026-12-30", "2027-01-02")).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(daysBetween("2026-12-02", "2026-12-01")).toEqual([]);
    expect(() => addDays("2026-02-30", 1)).toThrow();
  });

  it("validates zone names", () => {
    expect(() => assertTimeZone("Asia/Taipei")).not.toThrow();
    expect(() => assertTimeZone("Mars/Base")).toThrow();
  });
});

describe("startOfDay", () => {
  it("finds local midnight", () => {
    expect(startOfDay("2026-12-06", "UTC").toISOString()).toBe("2026-12-06T00:00:00.000Z");
    expect(startOfDay("2026-12-06", "Asia/Taipei").toISOString()).toBe("2026-12-05T16:00:00.000Z");
    expect(startOfDay("2026-12-06", "Asia/Kolkata").toISOString()).toBe("2026-12-05T18:30:00.000Z");
    expect(startOfDay("2026-12-06", "America/New_York").toISOString()).toBe("2026-12-06T05:00:00.000Z");
  });

  it("handles daylight saving changes", () => {
    // New York: spring forward 2026-03-08, fall back 2026-11-01.
    expect(startOfDay("2026-03-08", "America/New_York").toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(startOfDay("2026-03-09", "America/New_York").toISOString()).toBe("2026-03-09T04:00:00.000Z");
    expect(startOfDay("2026-11-01", "America/New_York").toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(startOfDay("2026-11-02", "America/New_York").toISOString()).toBe("2026-11-02T05:00:00.000Z");
  });

  it("is consistent with dayOf", () => {
    for (const tz of ["UTC", "Asia/Taipei", "America/New_York", "Australia/Lord_Howe", "Pacific/Kiritimati"]) {
      for (const day of ["2026-01-01", "2026-03-08", "2026-04-05", "2026-10-04", "2026-11-01", "2026-12-31"]) {
        const start = startOfDay(day, tz);
        expect(dayOf(start, tz), `${tz} ${day}`).toBe(day);
        expect(dayOf(new Date(start.getTime() - 1), tz), `${tz} ${day} -1ms`).toBe(addDays(day, -1));
      }
    }
  });
});

describe("resolveRange", () => {
  const now = new Date("2026-12-06T10:00:00Z");

  it("resolves periods ending today, today included", () => {
    expect(resolveRange({ period: "7d" }, now, "UTC")).toEqual({ from: "2026-11-30", to: "2026-12-06" });
    expect(resolveRange({ period: "30d" }, now, "UTC")).toEqual({ from: "2026-11-07", to: "2026-12-06" });
    expect(resolveRange({ period: "90d" }, now, "Asia/Taipei")).toEqual({ from: "2026-09-08", to: "2026-12-06" });
  });

  it("uses the default period, 30 days unless told otherwise", () => {
    expect(resolveRange({}, now, "UTC")).toEqual({ from: "2026-11-07", to: "2026-12-06" });
    expect(resolveRange({}, now, "UTC", { defaultPeriod: "7d" })).toEqual({ from: "2026-11-30", to: "2026-12-06" });
  });

  it("starts 'all' at the earliest day with data", () => {
    expect(resolveRange({ period: "all" }, now, "UTC", { earliestDay: "2026-08-01" })).toEqual({
      from: "2026-08-01",
      to: "2026-12-06",
    });
    expect(resolveRange({ period: "all" }, now, "UTC")).toEqual({ from: "2026-12-06", to: "2026-12-06" });
  });

  it("explicit days win over the period", () => {
    expect(resolveRange({ from: "2026-12-01", to: "2026-12-03" }, now, "UTC")).toEqual({
      from: "2026-12-01",
      to: "2026-12-03",
    });
    expect(resolveRange({ from: "2026-12-01" }, now, "UTC")).toEqual({ from: "2026-12-01", to: "2026-12-06" });
    expect(resolveRange({ to: "2026-12-03" }, now, "UTC", { earliestDay: "2026-11-20" })).toEqual({
      from: "2026-11-20",
      to: "2026-12-03",
    });
  });
});

describe("rollupWindow", () => {
  it("covers the last N days including today, from local midnight", () => {
    const w = rollupWindow(2, new Date("2026-12-06T10:00:00Z"), "Asia/Taipei");
    expect(w.first_day).toBe("2026-12-05");
    expect(w.last_day).toBe("2026-12-06");
    expect(w.start.toISOString()).toBe("2026-12-04T16:00:00.000Z");
    expect(w.end.toISOString()).toBe("2026-12-06T10:00:00.000Z");
  });

  it("just after local midnight still includes yesterday", () => {
    const w = rollupWindow(2, new Date("2026-12-05T16:30:00Z"), "Asia/Taipei");
    expect([w.first_day, w.last_day]).toEqual(["2026-12-05", "2026-12-06"]);
  });

  it("accepts 1 to 90 days only", () => {
    const now = new Date("2026-12-06T10:00:00Z");
    expect(rollupWindow(1, now, "UTC").first_day).toBe("2026-12-06");
    expect(rollupWindow(90, now, "UTC").first_day).toBe("2026-09-08");
    for (const bad of [0, 91, 1.5, Number.NaN]) expect(() => rollupWindow(bad, now, "UTC")).toThrow();
  });
});
