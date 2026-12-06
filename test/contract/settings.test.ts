import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  LookupRecordSchema,
  lookupCacheKey,
  parseLookupRecord,
  SETTING_KEYS,
  SettingsPatchSchema,
  settingsFromRows,
  settingsPatchToRows,
} from "../../src/contract";

describe("settings", () => {
  it("falls back to defaults for missing, unknown and broken rows", () => {
    expect(settingsFromRows([])).toEqual(DEFAULT_SETTINGS);
    expect(settingsFromRows([{ key: "nope", value: "1" }])).toEqual(DEFAULT_SETTINGS);
    expect(settingsFromRows([{ key: "defaults.path_length", value: "not json" }])).toEqual(DEFAULT_SETTINGS);
    expect(settingsFromRows([{ key: "defaults.path_length", value: "99" }])).toEqual(DEFAULT_SETTINGS);
  });

  it("reads stored values", () => {
    const settings = settingsFromRows([
      { key: "defaults.host", value: '"example.com"' },
      { key: "defaults.path_length", value: "9" },
      { key: "utm.required", value: '"source_medium"' },
      { key: "stats.count_bots", value: "true" },
    ]);
    expect(settings.defaults).toEqual({ host: "example.com", path_length: 9, redirect_code: 302 });
    expect(settings.utm.required).toBe("source_medium");
    expect(settings.stats.count_bots).toBe(true);
  });

  it("flattens a patch to rows that read back", () => {
    const patch = SettingsPatchSchema.parse({
      defaults: { path_length: 8 },
      utm: { lowercase: false, allowed_chars: ["a-z", "A-Z"] },
    });
    const rows = settingsPatchToRows(patch);
    expect(rows.map((r) => r.key)).toEqual(["defaults.path_length", "utm.lowercase", "utm.allowed_chars"]);
    const back = settingsFromRows(rows);
    expect(back.defaults.path_length).toBe(8);
    expect(back.utm).toMatchObject({ lowercase: false, allowed_chars: ["a-z", "A-Z"] });
    expect(settingsPatchToRows({})).toEqual([]);
    for (const row of rows) expect(SETTING_KEYS).toContain(row.key);
  });

  it("validates patches", () => {
    expect(SettingsPatchSchema.safeParse({ defaults: { path_length: 3 } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ defaults: { redirect_code: 200 } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ utm: { allowed_chars: ["[a-z]+"] } }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ utm: { allowed_chars: [] } }).success).toBe(false);
  });
});

describe("cache lookup record", () => {
  it("builds a stable key per host and path", () => {
    expect(lookupCacheKey("Example.com", "a/b")).toBe("https://cache.signpost.invalid/lookup/v1/example.com/a%2Fb");
    expect(new URL(lookupCacheKey("example.com", "a~b.c-d_e")).pathname).toBe("/lookup/v1/example.com/a~b.c-d_e");
  });

  it("parses what the redirect path stores and treats anything else as a miss", () => {
    const hit = {
      v: 1,
      found: true,
      link_id: 5,
      final_url: "https://example.com/x?utm_source=a",
      redirect_code: 302,
      status: "active",
      expires_at: null,
    };
    expect(parseLookupRecord(hit)).toEqual(hit);
    expect(parseLookupRecord({ v: 1, found: false })).toEqual({ v: 1, found: false });
    expect(parseLookupRecord({ ...hit, redirect_code: 200 })).toBeNull();
    expect(parseLookupRecord({ ...hit, v: 2 })).toBeNull();
    expect(parseLookupRecord("nope")).toBeNull();
    expect(LookupRecordSchema.safeParse({ v: 1, found: true }).success).toBe(false);
  });
});
