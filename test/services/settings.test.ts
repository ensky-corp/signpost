import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type SignpostError } from "../../src/contract";
import { clearTables, makeServices, NOW_ISO, USER } from "./helpers";

beforeEach(clearTables);

describe("SettingsService.get", () => {
  it("returns the defaults when no rows exist", async () => {
    const { settings } = makeServices();
    expect(await settings.get()).toEqual(DEFAULT_SETTINGS);
  });
});

describe("SettingsService.update", () => {
  it("writes only the patched keys and returns the new settings", async () => {
    const { settings } = makeServices();
    const updated = await settings.update(
      { defaults: { path_length: 9 }, utm: { required: "none" } },
      { kind: "service", id: "admin" },
    );
    expect(updated.defaults.path_length).toBe(9);
    expect(updated.utm.required).toBe("none");
    expect(updated.defaults.redirect_code).toBe(302); // untouched
    expect(updated.utm.lowercase).toBe(true); // untouched
    expect(await settings.get()).toEqual(updated);
  });

  it("a create after the change uses the new defaults", async () => {
    const { settings, links } = makeServices();
    await settings.update({ defaults: { host: "example.com", path_length: 4 } }, { kind: "service", id: "admin" });
    const { link } = await links.create({ target_url: "https://example.org/a" }, USER);
    expect(link.host).toBe("example.com");
    expect(link.path).toMatch(/^[A-HJ-NP-Za-km-z2-9]{4}$/);
  });

  it("upserts: a second update overwrites earlier rows", async () => {
    const { settings } = makeServices();
    await settings.update({ defaults: { path_length: 4 } }, { kind: "service", id: "admin" });
    await settings.update({ defaults: { path_length: 16 } }, { kind: "service", id: "admin" });
    expect((await settings.get()).defaults.path_length).toBe(16);
  });

  it("invalid values are 400", async () => {
    const { settings } = makeServices();
    const error = await settings
      .update({ defaults: { path_length: 3 } }, { kind: "service", id: "admin" })
      .catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
  });

  it("an empty patch changes nothing", async () => {
    const { settings } = makeServices();
    const updated = await settings.update({}, { kind: "service", id: "admin" });
    expect(updated).toEqual(DEFAULT_SETTINGS);
  });
});

describe("SettingsService.overview", () => {
  it("returns settings, mount summaries, identities and the migration name", async () => {
    const { links, presets, settings } = makeServices();
    const a = await links.create({ host: "example.com", path: "a", target_url: "https://example.org/1" }, USER);
    await links.create({ host: "shop.example", path: "b", target_url: "https://example.org/2" }, USER);
    await links.update(a.link.id, { version: 1, status: "disabled" }, { kind: "service", id: "editor" });
    await links.create(
      { host: "example.com", path: "c", target_url: "https://example.org/3" },
      { kind: "rpc", id: "social" },
    );
    await presets.create({ name: "p" }, USER); // must not appear in identities
    const deleted = await links.create({ host: "example.com", path: "d", target_url: "https://example.org/4" }, USER);
    await links.delete(deleted.link.id, USER);

    const overview = await settings.overview();
    expect(overview.settings).toEqual(DEFAULT_SETTINGS);
    expect(overview.admin_host).toBe("admin.example.com");
    expect(overview.report_tz).toBe("UTC");
    expect(overview.retention_days).toBe(90);
    expect(overview.schema_version).toBe("0001_init.sql");
    expect(overview.mounts).toEqual([
      { host: "example.com", prefix: "/go/", fallback: "https://example.com/", link_count: 2, requests_7d: null },
      { host: "shop.example", prefix: "/", fallback: "https://www.shop.example/", link_count: 1, requests_7d: null },
    ]);
    // requests_7d is null because Analytics Engine cannot be read from the test pool.
    const byIdentity = new Map(overview.identities.map((i) => [i.identity, i]));
    expect([...byIdentity.keys()].sort()).toEqual(["rpc:social", "service:editor", "user:alice@example.com"]);
    expect(byIdentity.get("user:alice@example.com")?.links_created).toBe(3);
    expect(byIdentity.get("rpc:social")?.links_created).toBe(1);
    expect(byIdentity.get("service:editor")?.links_created).toBe(0);
    expect(byIdentity.get("user:alice@example.com")?.last_update_at).toBe(NOW_ISO);
    // The rollup history is empty until the first run.
    expect(overview.last_rollup).toBeNull();
  });
});
