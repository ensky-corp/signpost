import { beforeEach, describe, expect, it } from "vitest";
import type { SignpostError } from "../../src/contract";
import { clearTables, makeServices, NOW_ISO, USER } from "./helpers";

beforeEach(clearTables);

async function created() {
  const { links } = makeServices();
  return { links, ...(await links.create({ host: "example.com", target_url: "https://example.org/a" }, USER)) };
}

describe("LinkService.update", () => {
  it("changes fields and bumps version and updated_by/updated_at", async () => {
    const { link } = await created();
    const later = new Date(NOW_ISO);
    later.setUTCMinutes(later.getUTCMinutes() + 5);
    const { links: second } = makeServices({ now: () => later });
    const updated = await second.update(
      link.id,
      { version: 1, target_url: "https://example.org/b", status: "disabled", redirect_code: 301, tags: ["x"] },
      { kind: "service", id: "svc" },
    );
    expect(updated.version).toBe(2);
    expect(updated.target_url).toBe("https://example.org/b");
    expect(updated.status).toBe("disabled");
    expect(updated.redirect_code).toBe(301);
    expect(updated.tags).toEqual(["x"]);
    expect(updated.created_by).toBe("user:alice@example.com"); // untouched
    expect(updated.created_at).toBe(NOW_ISO);
    expect(updated.updated_by).toBe("service:svc");
    expect(updated.updated_at).toBe(later.toISOString());
    expect(updated.host).toBe("example.com");
    expect(updated.path).toBe(link.path);
  });

  it("a stale version is 409 version_conflict with the current version", async () => {
    const { links, link } = await created();
    await links.update(link.id, { version: 1, status: "disabled" }, USER);
    const error = await links.update(link.id, { version: 1, status: "active" }, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("version_conflict");
    expect((error as SignpostError).details).toEqual({ current_version: 2 });
  });

  it("an unknown id is 404", async () => {
    const { links } = makeServices();
    const error = await links.update(999, { version: 1, status: "active" }, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("not_found");
  });

  it("updating a deleted link is 409 link_deleted", async () => {
    const { links, link } = await created();
    await links.delete(link.id, USER);
    const error = await links.update(link.id, { version: 2, status: "active" }, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("link_deleted");
  });

  it("host, path and external_ref cannot be changed", async () => {
    const { links, link } = await created();
    await links.create({ host: "example.com", target_url: "https://example.org/ref", external_ref: "ref:1" }, USER);
    for (const patch of [
      { version: 1, host: "shop.example" },
      { version: 1, path: "new-path" },
      { version: 1, external_ref: "ref:2" },
    ]) {
      const error = await links.update(link.id, patch, USER).catch((e: unknown) => e);
      expect((error as SignpostError).code, JSON.stringify(patch)).toBe("invalid_input");
    }
  });

  it("expires_at null clears, omitted keeps", async () => {
    const { links, link } = await created();
    await links.create({ host: "example.com", path: "exp", target_url: "https://example.org/e" }, USER);
    const withExpiry = await links.update(link.id, { version: 1, expires_at: "2027-06-01T00:00:00Z" }, USER);
    expect(withExpiry.expires_at).toBe("2027-06-01T00:00:00.000Z");
    const kept = await links.update(link.id, { version: 2, status: "active" }, USER);
    expect(kept.expires_at).toBe("2027-06-01T00:00:00.000Z");
    const cleared = await links.update(link.id, { version: 3, expires_at: null }, USER);
    expect(cleared.expires_at).toBeNull();
  });

  it("utm fields: omitted keeps, explicit overrides, null clears", async () => {
    const { links, settings } = makeServices();
    const created = await links.create({ host: "example.com", target_url: "https://example.org/a" }, USER);
    const link = created.link;
    // Relax the required rule so a single field can be cleared.
    await settings.update({ utm: { required: "none" } }, { kind: "service", id: "admin" });
    const first = await links.update(
      link.id,
      { version: 1, utm_source: "threads", utm_medium: "social", utm_campaign: "spring" },
      USER,
    );
    expect(first.utm_source).toBe("threads");
    const second = await links.update(link.id, { version: 2, utm_campaign: "summer" }, USER);
    expect(second.utm_source).toBe("threads"); // kept
    expect(second.utm_campaign).toBe("summer");
    const third = await links.update(link.id, { version: 3, utm_source: null }, USER);
    expect(third.utm_source).toBeNull();
    expect(third.utm_medium).toBe("social");
  });

  it("utm_preset on update copies non-empty values over currents, empties never clear", async () => {
    const { links, presets } = makeServices();
    const created = await links.create({ host: "example.com", target_url: "https://example.org/a" }, USER);
    const link = created.link;
    await links.update(
      link.id,
      { version: 1, utm_source: "a", utm_medium: "b", utm_campaign: "c", utm_content: "keep-me" },
      USER,
    );
    await presets.create({ name: "new-utm", utm_source: "x", utm_medium: "y" }, USER);
    const updated = await links.update(link.id, { version: 2, utm_preset: "new-utm" }, USER);
    expect(updated.utm_source).toBe("x");
    expect(updated.utm_medium).toBe("y");
    expect(updated.utm_campaign).toBe("c"); // preset empty: current kept
    expect(updated.utm_content).toBe("keep-me");
  });

  it("utm_preset with an explicit field: the explicit field wins", async () => {
    const { links, presets } = makeServices();
    const created = await links.create({ host: "example.com", target_url: "https://example.org/a" }, USER);
    const link = created.link;
    await links.update(link.id, { version: 1, utm_source: "a", utm_medium: "b", utm_campaign: "c" }, USER);
    await presets.create({ name: "p", utm_source: "x", utm_medium: "y", utm_campaign: "z" }, USER);
    const updated = await links.update(link.id, { version: 2, utm_preset: "p", utm_medium: "override" }, USER);
    expect(updated.utm_source).toBe("x");
    expect(updated.utm_medium).toBe("override");
    expect(updated.utm_campaign).toBe("z");
  });

  it("an unknown preset on update is 400 on utm_preset", async () => {
    const { links, link } = await created();
    const error = await links.update(link.id, { version: 1, utm_preset: "ghost" }, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.[0]?.path).toBe("utm_preset");
  });

  it("an unrelated update keeps stored UTM values that tightened rules would reject", async () => {
    const { links, settings } = makeServices();
    const admin = { kind: "service", id: "admin" } as const;
    // Relax the rules first so the link can store UTM that violates the tighter rules used below.
    await settings.update(
      {
        utm: {
          lowercase: false,
          allowed_chars: ["a-z", "A-Z", "0-9", ".", "_", "+", "-"],
          required: "none",
        },
      },
      admin,
    );
    const created = await links.create(
      { host: "example.com", target_url: "https://example.org/a", utm_source: "Threads", utm_medium: "Social" },
      USER,
    );
    const link = created.link;
    expect(link.utm_source).toBe("Threads"); // stored as given
    // Tighten the rules back: lower-casing on, A-Z disallowed, campaign required (the stored link has none).
    await settings.update(
      {
        utm: {
          lowercase: true,
          allowed_chars: ["a-z", "0-9", ".", "_", "+", "-"],
          required: "source_medium_campaign",
        },
      },
      admin,
    );
    // Only `status`: the stored UTM must be kept exactly as it is, not re-validated or rewritten.
    const updated = await links.update(link.id, { version: 1, status: "disabled" }, USER);
    expect(updated.status).toBe("disabled");
    expect(updated.utm_source).toBe("Threads");
    expect(updated.utm_medium).toBe("Social");
    expect(updated.utm_campaign).toBeNull();
  });

  it("an update that touches UTM is still validated and normalized against the rules", async () => {
    const { links, settings } = makeServices();
    const admin = { kind: "service", id: "admin" } as const;
    await settings.update({ utm: { required: "source_medium" } }, admin);
    const created = await links.create(
      { host: "example.com", target_url: "https://example.org/a", utm_source: "alpha", utm_medium: "beta" },
      USER,
    );
    const link = created.link;
    // Tighten the rules: campaign now required too.
    await settings.update({ utm: { required: "source_medium_campaign" } }, admin);
    // Touching UTM re-validates the whole UTM set: the missing campaign is 400.
    const error = await links.update(link.id, { version: 1, utm_term: "shoes" }, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("invalid_input");
    expect((error as SignpostError).issues?.some((issue) => issue.path === "utm_campaign")).toBe(true);
    // An explicit value is still normalized (lower-cased) when the rules say so.
    const updated = await links.update(
      link.id,
      { version: 1, utm_source: "Alpha", utm_medium: "Beta", utm_campaign: "Spring" },
      USER,
    );
    expect(updated.utm_source).toBe("alpha");
    expect(updated.utm_medium).toBe("beta");
    expect(updated.utm_campaign).toBe("spring");
  });
});

describe("LinkService.delete", () => {
  it("soft deletes: sets deleted_at, bumps version, keeps the row", async () => {
    const { links, link } = await created();
    const later = new Date(NOW_ISO);
    later.setUTCMinutes(later.getUTCMinutes() + 1);
    const { links: second } = makeServices({ now: () => later });
    const deleted = await second.delete(link.id, USER);
    expect(deleted.deleted_at).toBe(later.toISOString());
    expect(deleted.version).toBe(2);
    expect(deleted.updated_by).toBe("user:alice@example.com");
    const got = await links.get(link.id);
    expect(got.deleted_at).toBe(later.toISOString()); // get includes deleted links
  });

  it("deleting an already deleted link returns it unchanged", async () => {
    const { links, link } = await created();
    const first = await links.delete(link.id, USER);
    const second = await links.delete(link.id, { kind: "service", id: "other" });
    expect(second.deleted_at).toBe(first.deleted_at);
    expect(second.version).toBe(first.version);
    expect(second.updated_by).toBe(first.updated_by);
  });

  it("an unknown id is 404", async () => {
    const { links } = makeServices();
    const error = await links.delete(999, USER).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("not_found");
  });

  it("a conditional delete with a stale version is 409 version_conflict", async () => {
    const { links, link } = await created();
    await links.update(link.id, { version: 1, status: "disabled" }, USER);
    const error = await links.delete(link.id, USER, { version: 1 }).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("version_conflict");
    expect((error as SignpostError).details).toEqual({ current_version: 2 });
  });

  it("a conditional delete with the current version succeeds", async () => {
    const { links, link } = await created();
    const deleted = await links.delete(link.id, USER, { version: 1 });
    expect(deleted.deleted_at).toBe(NOW_ISO);
    expect(deleted.version).toBe(2);
  });

  it("a conditional delete of an already deleted link returns it unchanged", async () => {
    const { links, link } = await created();
    const first = await links.delete(link.id, USER, { version: 1 });
    const second = await links.delete(link.id, USER, { version: 1 });
    expect(second.deleted_at).toBe(first.deleted_at);
    expect(second.version).toBe(first.version);
  });
});

describe("LinkService.get and facets", () => {
  it("get by id returns deleted links too, 404 for unknown", async () => {
    const { links, link } = await created();
    expect((await links.get(link.id)).id).toBe(link.id);
    await links.delete(link.id, USER);
    expect((await links.get(link.id)).deleted_at).not.toBeNull();
    const error = await links.get(424242).catch((e: unknown) => e);
    expect((error as SignpostError).code).toBe("not_found");
  });

  it("facets list distinct hosts, tags, campaigns, sources and mediums of live links", async () => {
    const { links, settings } = makeServices();
    // Relax the required rule so single-field UTM corpora are allowed.
    await settings.update({ utm: { required: "none" } }, { kind: "service", id: "admin" });
    await links.create(
      {
        host: "example.com",
        path: "a",
        target_url: "https://example.org/1",
        utm_source: "alpha",
        utm_medium: "email",
        utm_campaign: "spring",
        tags: ["blog"],
      },
      USER,
    );
    await links.create(
      {
        host: "shop.example",
        path: "b",
        target_url: "https://example.org/2",
        utm_source: "beta",
        utm_medium: "social",
        utm_campaign: "spring",
        tags: ["blog", "threads"],
      },
      USER,
    );
    const deleted = await links.create(
      {
        host: "example.com",
        path: "c",
        target_url: "https://example.org/3",
        utm_campaign: "hidden",
        tags: ["hidden"],
      },
      USER,
    );
    await links.delete(deleted.link.id, USER);
    const facets = await links.facets();
    expect(facets.hosts).toEqual(["example.com", "shop.example"]);
    expect(facets.tags).toEqual(["blog", "threads"]);
    expect(facets.campaigns).toEqual(["spring"]);
    expect(facets.sources).toEqual(["alpha", "beta"]);
    expect(facets.mediums).toEqual(["email", "social"]);
  });
});
