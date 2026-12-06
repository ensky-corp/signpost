import { describe, expect, it } from "vitest";
import {
  breakdownItemsQuery,
  breakdownTotalQuery,
  mountTrafficQuery,
  probeQuery,
  rollupQuery,
  sqlBotFilter,
  sqlDataset,
  sqlDay,
  sqlDimension,
  sqlInstant,
  sqlLinkIndex,
  sqlNonNegInt,
} from "../../src/analytics/sql";

const start = new Date("2026-12-05T00:00:00.000Z");
const end = new Date("2026-12-06T08:30:00.000Z");

describe("SQL builders", () => {
  it("builds the rollup query exactly", () => {
    expect(rollupQuery({ dataset: "signpost_events", start, end, bucketMinutes: 60, limit: 10000, offset: 0 })).toBe(
      "SELECT toUnixTimestamp(toStartOfInterval(timestamp, INTERVAL '60' MINUTE)) AS bucket, index1 AS link, double2 AS bot, SUM(_sample_interval) AS n " +
        "FROM signpost_events " +
        "WHERE blob1 = 'click' AND timestamp >= toDateTime('2026-12-05 00:00:00') AND timestamp < toDateTime('2026-12-06 08:30:00') " +
        "GROUP BY bucket, link, bot ORDER BY bucket, link, bot LIMIT 10000 OFFSET 0 FORMAT JSON",
    );
  });

  it("uses 15-minute buckets and offsets when asked", () => {
    const sql = rollupQuery({ dataset: "d", start, end, bucketMinutes: 15, limit: 5, offset: 10 });
    expect(sql).toContain("INTERVAL '15' MINUTE");
    expect(sql).toContain("LIMIT 5 OFFSET 10");
  });

  it("builds the breakdown queries exactly, filtering by the index text and never by the double", () => {
    const input = { dataset: "signpost_events", dimension: "country", linkId: 42, bots: "exclude", start, end };
    expect(breakdownItemsQuery({ ...input, limit: 10 })).toBe(
      "SELECT blob4 AS dim, SUM(_sample_interval) AS n FROM signpost_events " +
        "WHERE blob1 = 'click' AND timestamp >= toDateTime('2026-12-05 00:00:00') AND timestamp < toDateTime('2026-12-06 08:30:00') AND index1 = '42' AND double2 = 0 " +
        "GROUP BY dim ORDER BY n DESC, dim ASC LIMIT 10 FORMAT JSON",
    );
    expect(breakdownTotalQuery(input)).toBe(
      "SELECT SUM(_sample_interval) AS n FROM signpost_events " +
        "WHERE blob1 = 'click' AND timestamp >= toDateTime('2026-12-05 00:00:00') AND timestamp < toDateTime('2026-12-06 08:30:00') AND index1 = '42' AND double2 = 0 FORMAT JSON",
    );
    expect(breakdownItemsQuery({ ...input, limit: 10 })).not.toContain("double1");
  });

  it("covers all links, the bot filters and the bot dimension", () => {
    const all = breakdownItemsQuery({ dataset: "d", dimension: "referrer", bots: "include", start, end, limit: 3 });
    expect(all).not.toContain("index1 =");
    expect(all).not.toContain("double2 =");
    expect(all).toContain("SELECT blob5 AS dim");
    const only = breakdownItemsQuery({ dataset: "d", dimension: "os", bots: "only", start, end, limit: 3 });
    expect(only).toContain("AND double2 = 1");
    const bot = breakdownItemsQuery({ dataset: "d", dimension: "bot", bots: "exclude", start, end, limit: 3 });
    expect(bot).toContain("SELECT if(double2 = 1, 'bot', 'human') AS dim");
    // The bot dimension shows both values, so the filter is not applied.
    expect(bot).not.toContain("AND double2 =");
  });

  it("builds the mount traffic and probe queries exactly", () => {
    expect(mountTrafficQuery({ dataset: "signpost_events", start })).toBe(
      "SELECT blob2 AS host, blob1 AS kind, SUM(_sample_interval) AS n FROM signpost_events " +
        "WHERE (blob1 = 'click' OR blob1 = 'miss') AND timestamp >= toDateTime('2026-12-05 00:00:00') GROUP BY host, kind ORDER BY host, kind LIMIT 1000 FORMAT JSON",
    );
    expect(probeQuery()).toBe("SELECT 1 AS ok FORMAT JSON");
  });

  it("counts with the sample interval, never COUNT()", () => {
    const sql = breakdownItemsQuery({ dataset: "d", dimension: "device", bots: "exclude", start, end, limit: 1 });
    expect(sql).toContain("SUM(_sample_interval)");
    expect(sql).not.toMatch(/COUNT\s*\(/i);
  });
});

describe("SQL validators reject anything that is not strictly shaped", () => {
  const injections = [
    "1' OR '1'='1",
    "1; DROP TABLE x",
    "x' --",
    "a b",
    "events; SELECT 1",
    "events--",
    "",
    "1 UNION SELECT blob1 FROM t",
    "'",
    '"',
    "\\",
    "a\nb",
  ];

  it("dataset names", () => {
    expect(sqlDataset("signpost_events")).toBe("signpost_events");
    for (const bad of [...injections, "9starts_with_digit", "a-b", "a.b", "x".repeat(65)]) {
      expect(() => sqlDataset(bad), bad).toThrow(RangeError);
    }
  });

  it("link ids", () => {
    expect(sqlLinkIndex(42)).toBe("'42'");
    for (const bad of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      2 ** 60,
      "1' OR '1'='1" as unknown as number,
    ]) {
      expect(() => sqlLinkIndex(bad), String(bad)).toThrow(RangeError);
    }
  });

  it("integers", () => {
    expect(sqlNonNegInt(0)).toBe("0");
    for (const bad of [-1, 1.5, Number.NaN, "1; DROP" as unknown as number]) {
      expect(() => sqlNonNegInt(bad)).toThrow(RangeError);
    }
  });

  it("days", () => {
    expect(sqlDay("2026-12-06")).toBe("'2026-12-06'");
    for (const bad of [...injections, "2026-13-01", "2026-02-30", "2026-12-06' OR '1'='1", "20261206"]) {
      expect(() => sqlDay(bad), bad).toThrow(RangeError);
    }
  });

  it("instants", () => {
    expect(sqlInstant(new Date("2026-12-06T08:30:00.000Z"))).toBe("toDateTime('2026-12-06 08:30:00')");
    expect(() => sqlInstant(new Date(Number.NaN))).toThrow(RangeError);
    expect(() => sqlInstant(new Date("1970-01-01T00:00:00Z"))).toThrow(RangeError);
  });

  it("dimensions and bot filters come from fixed lists", () => {
    expect(sqlDimension("country")).toBe("blob4");
    expect(sqlBotFilter("include")).toBeNull();
    for (const bad of [...injections, "blob4", "blob4, blob5", "COUNTRY", "country; --"]) {
      expect(() => sqlDimension(bad), bad).toThrow(RangeError);
      expect(() => sqlBotFilter(bad), bad).toThrow(RangeError);
    }
  });

  it("builders refuse injected values", () => {
    const base = { dataset: "d", dimension: "country", bots: "exclude", start, end, limit: 5 };
    expect(() => breakdownItemsQuery({ ...base, dataset: "d; DROP TABLE t" })).toThrow(RangeError);
    expect(() => breakdownItemsQuery({ ...base, dimension: "blob1 FROM x --" })).toThrow(RangeError);
    expect(() => breakdownItemsQuery({ ...base, bots: "include' OR '1'='1" })).toThrow(RangeError);
    expect(() => breakdownItemsQuery({ ...base, linkId: "1' OR '1'='1" as unknown as number })).toThrow(RangeError);
    expect(() => breakdownItemsQuery({ ...base, limit: "5; DROP" as unknown as number })).toThrow(RangeError);
    expect(() => breakdownTotalQuery({ ...base, dimension: "x" })).toThrow(RangeError);
    expect(() => rollupQuery({ dataset: "x'", start, end, bucketMinutes: 60, limit: 1, offset: 0 })).toThrow(
      RangeError,
    );
    expect(() => rollupQuery({ dataset: "d", start, end, bucketMinutes: 5 as 15, limit: 1, offset: 0 })).toThrow(
      RangeError,
    );
    expect(() => mountTrafficQuery({ dataset: "d--", start })).toThrow(RangeError);
  });
});
