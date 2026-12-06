import { describe, expect, it } from "vitest";
import {
  AE_COLUMNS,
  AE_LAYOUT_VERSION,
  assertSqlIdentifier,
  assertSqlInteger,
  buildDataPoint,
  type ClickEvent,
  type MissEvent,
  sqlTimestamp,
} from "../../src/contract";

const visitor = {
  country: "tw",
  referrer_host: "Threads.net",
  device: "mobile",
  browser: "instagram",
  os: "ios",
  bot: false,
} as const;

describe("buildDataPoint", () => {
  it("maps a click onto the documented slots", () => {
    const event: ClickEvent = { kind: "click", link_id: 42, host: "example.com", ...visitor };
    expect(buildDataPoint(event)).toEqual({
      indexes: ["42"],
      blobs: ["click", "example.com", "", "TW", "threads.net", "mobile", "instagram", "ios", ""],
      doubles: [42, 0, 1],
    });
  });

  it("flags bots in double2", () => {
    const point = buildDataPoint({ kind: "click", link_id: 1, host: "example.com", ...visitor, bot: true });
    expect(point.doubles[1]).toBe(1);
  });

  it("maps a miss: index is the host, path and reason are recorded", () => {
    const event: MissEvent = {
      kind: "miss",
      host: "example.com",
      path: "no/such",
      reason: "not_found",
      ...visitor,
      referrer_host: null,
      country: undefined,
    };
    expect(buildDataPoint(event)).toEqual({
      indexes: ["example.com"],
      blobs: ["miss", "example.com", "no/such", "XX", "", "mobile", "instagram", "ios", "not_found"],
      doubles: [0, 0, 1],
    });
  });

  it("keeps the link id on expired and disabled misses", () => {
    const point = buildDataPoint({
      kind: "miss",
      host: "example.com",
      path: "a",
      reason: "expired",
      link_id: 7,
      ...visitor,
    });
    expect(point.indexes).toEqual(["example.com"]);
    expect(point.blobs[8]).toBe("expired");
    expect(point.doubles).toEqual([7, 0, AE_LAYOUT_VERSION]);
  });

  it("normalises country and cuts long values to the limits", () => {
    const clip = (country: string) =>
      buildDataPoint({ kind: "click", link_id: 1, host: "h", ...visitor, country }).blobs[3];
    expect(clip("us")).toBe("US");
    expect(clip("T1")).toBe("XX");
    expect(clip("USA")).toBe("XX");
    expect(clip("")).toBe("XX");

    const miss = buildDataPoint({
      kind: "miss",
      host: "h".repeat(120),
      path: "p".repeat(500),
      reason: "invalid_path",
      ...visitor,
      referrer_host: "r".repeat(300),
    });
    expect(miss.indexes[0]?.length).toBe(96);
    expect(miss.blobs[2]?.length).toBe(200);
    expect(miss.blobs[4]?.length).toBe(100);
  });

  it("stays inside the Analytics Engine limits", () => {
    const point = buildDataPoint({
      kind: "miss",
      host: "h".repeat(253),
      path: "é".repeat(500),
      reason: "not_found",
      ...visitor,
      referrer_host: "r".repeat(300),
    });
    const bytes = point.blobs.reduce((n, b) => n + new TextEncoder().encode(b).length, 0);
    expect(point.blobs.length).toBeLessThanOrEqual(20);
    expect(point.doubles.length).toBeLessThanOrEqual(20);
    expect(bytes).toBeLessThan(16 * 1024);
    expect(new TextEncoder().encode(point.indexes[0]).length).toBeLessThanOrEqual(96);
  });

  it("column names match the slots written", () => {
    expect(AE_COLUMNS).toMatchObject({
      index: "index1",
      kind: "blob1",
      host: "blob2",
      reason: "blob9",
      link_id: "double1",
      bot: "double2",
      version: "double3",
    });
  });
});

describe("SQL guards", () => {
  it("accepts safe identifiers and integers only", () => {
    expect(assertSqlIdentifier("signpost_events")).toBe("signpost_events");
    for (const bad of ["", "a-b", "a b", "a;drop", "1abc", "a'b", "x".repeat(65)]) {
      expect(() => assertSqlIdentifier(bad), bad).toThrow();
    }
    expect(assertSqlInteger(42)).toBe(42);
    for (const bad of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60])
      expect(() => assertSqlInteger(bad)).toThrow();
  });

  it("formats timestamps for SQL", () => {
    expect(sqlTimestamp(new Date("2026-12-06T08:30:15.123Z"))).toBe("2026-12-06 08:30:15");
    expect(() => sqlTimestamp(new Date("nope"))).toThrow();
  });
});
