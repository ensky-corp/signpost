import { describe, expect, it } from "vitest";
import {
  buildFinalUrl,
  DEFAULT_UTM_RULES,
  EMPTY_UTM,
  mergeUtm,
  normalizeUtm,
  SignpostError,
  type UtmFields,
  type UtmRules,
} from "../../src/contract";

const rules: UtmRules = DEFAULT_UTM_RULES;
const utm = (over: Partial<UtmFields>): UtmFields => ({ ...EMPTY_UTM, ...over });

function issueFields(fields: Partial<UtmFields>, r: UtmRules = rules, options?: { partial?: boolean }): string[] {
  try {
    normalizeUtm(fields, r, options);
    return [];
  } catch (e) {
    expect(e).toBeInstanceOf(SignpostError);
    expect((e as SignpostError).code).toBe("invalid_input");
    return (e as SignpostError).issues?.map((i) => i.path) ?? [];
  }
}

describe("normalizeUtm", () => {
  it("accepts nothing set without any required check", () => {
    expect(normalizeUtm({}, rules)).toEqual(EMPTY_UTM);
    expect(normalizeUtm({ utm_source: "  ", utm_medium: "" }, rules)).toEqual(EMPTY_UTM);
  });

  it("requires source, medium and campaign once any field is set", () => {
    expect(issueFields({ utm_source: "threads" })).toEqual(["utm_medium", "utm_campaign"]);
    expect(issueFields({ utm_term: "x" })).toEqual(["utm_source", "utm_medium", "utm_campaign"]);
    expect(normalizeUtm({ utm_source: "a", utm_medium: "b", utm_campaign: "c" }, rules)).toEqual(
      utm({ utm_source: "a", utm_medium: "b", utm_campaign: "c" }),
    );
  });

  it("follows the configured required fields", () => {
    expect(issueFields({ utm_source: "a" }, { ...rules, required: "source_medium" })).toEqual(["utm_medium"]);
    expect(issueFields({ utm_source: "a" }, { ...rules, required: "none" })).toEqual([]);
  });

  it("skips the required rule for partial values (presets)", () => {
    expect(issueFields({ utm_source: "x" }, rules, { partial: true })).toEqual([]);
    expect(issueFields({ utm_source: "BAD VALUE" }, rules, { partial: true })).toEqual(["utm_source"]);
  });

  it("trims and lower-cases", () => {
    expect(normalizeUtm({ utm_source: " Threads ", utm_medium: "SOCIAL", utm_campaign: "Spring-2026" }, rules)).toEqual(
      utm({ utm_source: "threads", utm_medium: "social", utm_campaign: "spring-2026" }),
    );
  });

  it("keeps case when lower-casing is off, and then needs A-Z allowed", () => {
    const off: UtmRules = { ...rules, lowercase: false };
    expect(issueFields({ utm_source: "A", utm_medium: "b", utm_campaign: "c" }, off)).toEqual(["utm_source"]);
    const upper: UtmRules = { ...off, allowed_chars: ["a-z", "A-Z", "0-9"] };
    expect(normalizeUtm({ utm_source: "A", utm_medium: "b", utm_campaign: "c" }, upper).utm_source).toBe("A");
  });

  it("enforces the allowed set", () => {
    const base = { utm_medium: "m", utm_campaign: "c" };
    for (const ok of ["a.b_c+d-e", "x9"]) expect(issueFields({ ...base, utm_source: ok })).toEqual([]);
    for (const bad of ["a b", "a&b", "a=b", "a/b", "a%20", "é", "日本", "a~b", "😀", "a\nb"]) {
      expect(issueFields({ ...base, utm_source: bad }), bad).toEqual(["utm_source"]);
    }
    expect(issueFields({ ...base, utm_source: "a~b" }, { ...rules, allowed_chars: ["a-z", "~"] })).toEqual([]);
  });

  it("limits length to 100", () => {
    const base = { utm_medium: "m", utm_campaign: "c" };
    expect(issueFields({ ...base, utm_source: "a".repeat(100) })).toEqual([]);
    expect(issueFields({ ...base, utm_source: "a".repeat(101) })).toEqual(["utm_source"]);
  });

  it("reports all problems at once", () => {
    expect(issueFields({ utm_source: "a b", utm_term: "c d" })).toEqual([
      "utm_source",
      "utm_term",
      "utm_medium",
      "utm_campaign",
    ]);
  });
});

describe("mergeUtm (utm_preset semantics)", () => {
  const preset = utm({ utm_source: "threads", utm_medium: "social" });
  const current = utm({ utm_source: "old", utm_medium: "old", utm_campaign: "keep", utm_term: "t" });

  it("create: preset values, then explicit overrides", () => {
    expect(mergeUtm(EMPTY_UTM, preset, { utm_campaign: "spring", utm_medium: "dm" })).toEqual(
      utm({ utm_source: "threads", utm_medium: "dm", utm_campaign: "spring" }),
    );
  });

  it("create without preset: only explicit fields", () => {
    expect(mergeUtm(EMPTY_UTM, null, { utm_source: "a" })).toEqual(utm({ utm_source: "a" }));
  });

  it("update: omitted fields keep their current value", () => {
    expect(mergeUtm(current, null, { utm_campaign: "new" })).toEqual({ ...current, utm_campaign: "new" });
    expect(mergeUtm(current, null, {})).toEqual(current);
  });

  it("update with preset: preset's non-empty values replace, its empty fields keep the current value", () => {
    expect(mergeUtm(current, preset, {})).toEqual({ ...current, utm_source: "threads", utm_medium: "social" });
  });

  it("update with preset: explicit fields win over the preset", () => {
    expect(mergeUtm(current, preset, { utm_source: "x" }).utm_source).toBe("x");
  });

  it("null clears, including a value the preset would set", () => {
    expect(mergeUtm(current, null, { utm_term: null }).utm_term).toBeNull();
    expect(mergeUtm(current, preset, { utm_source: null }).utm_source).toBeNull();
  });
});

describe("buildFinalUrl", () => {
  const full = utm({ utm_source: "threads", utm_medium: "social", utm_campaign: "spring" });

  it("returns the target unchanged without UTM", () => {
    expect(buildFinalUrl("https://example.com/a?x=1", EMPTY_UTM)).toBe("https://example.com/a?x=1");
  });

  it("appends in field order", () => {
    expect(buildFinalUrl("https://example.com/a", full)).toBe(
      "https://example.com/a?utm_source=threads&utm_medium=social&utm_campaign=spring",
    );
    expect(buildFinalUrl("https://example.com/a?x=1", utm({ utm_source: "a", utm_content: "b c" }))).toBe(
      "https://example.com/a?x=1&utm_source=a&utm_content=b%20c",
    );
  });

  it("replaces parameters with the same name and keeps the others as they were", () => {
    expect(
      buildFinalUrl(
        "https://example.com/a?utm_source=old&q=a%20b+c&utm_term=t&utm_source=dup#frag",
        utm({ utm_source: "new" }),
      ),
    ).toBe("https://example.com/a?q=a%20b+c&utm_term=t&utm_source=new#frag");
  });

  it("leaves existing UTM parameters that the link does not set", () => {
    expect(buildFinalUrl("https://example.com/a?utm_campaign=x", utm({ utm_source: "a" }))).toBe(
      "https://example.com/a?utm_campaign=x&utm_source=a",
    );
  });
});
