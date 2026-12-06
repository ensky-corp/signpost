import { beforeEach, describe, expect, it } from "vitest";
import type { SignpostError } from "../../src/contract";
import { clearTables, makeServices, NOW_ISO, USER } from "./helpers";

beforeEach(clearTables);

describe("PresetService", () => {
  it("creates a preset with normalized values and audit fields", async () => {
    const { presets } = makeServices();
    const preset = await presets.create(
      { name: " Spring ", utm_source: "Threads", utm_medium: "social", utm_campaign: "spring-sale" },
      USER,
    );
    expect(preset.name).toBe("Spring");
    expect(preset.utm_source).toBe("threads"); // lower-cased by the rules
    expect(preset.utm_medium).toBe("social");
    expect(preset.utm_campaign).toBe("spring-sale");
    expect(preset.utm_term).toBeNull();
    expect(preset.utm_content).toBeNull();
    expect(preset.created_by).toBe("user:alice@example.com");
    expect(preset.created_at).toBe(NOW_ISO);
    expect(preset.updated_at).toBe(NOW_ISO);
  });

  it("names are unique ignoring ASCII case", async () => {
    const { presets } = makeServices();
    await presets.create({ name: "blog-x" }, USER);
    const error = await presets.create({ name: "BLOG-X" }, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("name_taken");
  });

  it("finds by name ignoring ASCII case, null when missing", async () => {
    const { presets } = makeServices();
    const created = await presets.create({ name: "blog-x", utm_source: "x" }, USER);
    expect((await presets.findByName("BLOG-X"))?.id).toBe(created.id);
    expect((await presets.findByName("Blog-X"))?.id).toBe(created.id);
    expect(await presets.findByName("missing")).toBeNull();
  });

  it("presets are partial: the required UTM rule does not apply", async () => {
    const { presets } = makeServices();
    const preset = await presets.create({ name: "partial", utm_source: "only-source" }, USER);
    expect(preset.utm_source).toBe("only-source");
    expect(preset.utm_medium).toBeNull();
  });

  it("list orders by name; get and delete by id", async () => {
    const { presets } = makeServices();
    const b = await presets.create({ name: "beta" }, USER);
    const a = await presets.create({ name: "alpha" }, USER);
    expect((await presets.list()).map((p) => p.id)).toEqual([a.id, b.id]);
    expect((await presets.get(b.id)).name).toBe("beta");
    const unknown = await presets.get(999).catch((e: unknown) => e);
    expect((unknown as SignpostError).code).toBe("not_found");
    await presets.delete(b.id);
    expect(await presets.findByName("beta")).toBeNull();
    const deletedAgain = await presets.delete(b.id).catch((e: unknown) => e);
    expect((deletedAgain as SignpostError).code).toBe("not_found");
  });

  it("update changes name and fields; null clears; omitted keeps", async () => {
    const { presets } = makeServices();
    const created = await presets.create({ name: "first", utm_source: "a", utm_medium: "b", utm_campaign: "c" }, USER);
    const renamed = await presets.update(created.id, { name: "second", utm_campaign: null }, USER);
    expect(renamed.name).toBe("second");
    expect(renamed.utm_source).toBe("a"); // kept
    expect(renamed.utm_medium).toBe("b"); // kept
    expect(renamed.utm_campaign).toBeNull(); // cleared
    expect(renamed.updated_by).toBe("user:alice@example.com");
    const unknown = await presets.update(999, { utm_source: "x" }, USER).catch((e: unknown) => e);
    expect((unknown as SignpostError).code).toBe("not_found");
  });

  it("renaming onto an existing name is 409 name_taken, keeping one's own name is fine", async () => {
    const { presets } = makeServices();
    const a = await presets.create({ name: "one" }, USER);
    await presets.create({ name: "two" }, USER);
    const clash = await presets.update(a.id, { name: "TWO" }, USER).catch((e: unknown) => e);
    expect((clash as SignpostError).code).toBe("name_taken");
    const same = await presets.update(a.id, { name: "ONE" }, USER);
    expect(same.id).toBe(a.id);
  });

  it("invalid values are 400 with the field path", async () => {
    const { presets } = makeServices();
    const error = await presets.create({ name: "bad", utm_source: "has space" }, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.[0]?.path).toBe("utm_source");
  });

  it("preset values are lower-cased per settings, settings' allowed_chars apply", async () => {
    const { presets } = makeServices();
    const preset = await presets.create({ name: "rules", utm_source: "MiXeD.case_1", utm_medium: "ok.value" }, USER);
    expect(preset.utm_source).toBe("mixed.case_1");
    expect(preset.utm_medium).toBe("ok.value");
  });
});
