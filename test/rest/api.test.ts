import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AccessKeySource, useAccessKeys } from "../../src/auth";
import { ROUTES } from "../../src/contract";

/**
 * End-to-end REST tests through the Worker itself (`SELF.fetch`) on the admin host, with the Access
 * verifier pointed at a locally generated key pair (no network). Tokens carry the `email` claim of a
 * person unless said otherwise.
 */
const ADMIN = "https://admin.example.com";
const ALICE = "alice@example.com";

let privateKey: CryptoKey;
let publicKey: AccessKeySource;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  publicKey = pair.publicKey as AccessKeySource;
  useAccessKeys(env.ACCESS_TEAM_DOMAIN, publicKey);
});

async function token(claims: JWTPayload = {}): Promise<string> {
  return new SignJWT({ email: ALICE, ...claims })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuedAt()
    .setExpirationTime("10m")
    .setIssuer(`https://${env.ACCESS_TEAM_DOMAIN}`)
    .setAudience(env.ACCESS_AUD)
    .sign(privateKey);
}

/** A GET or a JSON-body request to the REST API with an Access JWT. */
async function api(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return SELF.fetch(`${ADMIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": await token(), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function method(path: string, verb: string, body?: unknown): Promise<Response> {
  return SELF.fetch(`${ADMIN}${path}`, {
    method: verb,
    headers: { "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": await token() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// biome-ignore lint/suspicious/noExplicitAny: test helper reading arbitrary JSON bodies
type Json = any;
const read = async (response: Response): Promise<Json> => response.json();

beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM link_daily"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM utm_presets"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare("DELETE FROM rollup_runs"),
  ]);
});

const createBody = (externalRef: string) => ({
  host: "example.com",
  target_url: "https://example.com/blog/hello",
  external_ref: externalRef,
  tags: ["Blog"],
});

describe("REST: authentication", () => {
  it("answers 401 with the error envelope without a JWT", async () => {
    const response = await SELF.fetch(`${ADMIN}/api/v1/links`);
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await read(response)).toEqual({ error: { code: "unauthenticated", message: expect.any(String) } });
  });

  it("rejects a forged request that only carries the Access email header", async () => {
    const response = await SELF.fetch(`${ADMIN}/api/v1/links`, {
      headers: { "Cf-Access-Authenticated-User-Email": ALICE },
    });
    expect(response.status).toBe(401);
    expect((await read(response)).error.code).toBe("unauthenticated");
  });

  it("protects the OpenAPI document too", async () => {
    const response = await SELF.fetch(`${ADMIN}/api/v1/openapi.json`);
    expect(response.status).toBe(401);
  });
});

describe("REST: links", () => {
  it("creates, reads, replays and deletes a link", async () => {
    const created = await api("/api/v1/links", createBody("e2e:link-1"));
    expect(created.status).toBe(201);
    expect(created.headers.get("Cache-Control")).toBe("no-store");
    const first = await read(created);
    expect(first).toMatchObject({ created: true });
    const link = first.link;
    expect(link.path).toMatch(/^[A-HJ-NP-Za-km-z2-9]{7}$/);
    expect(link.short_url).toBe(`https://example.com/go/${link.path}`);
    expect(link.created_by).toBe(`user:${ALICE}`);
    expect(link.version).toBe(1);
    expect(link.tags).toEqual(["blog"]);
    expect(link.external_ref).toBe("e2e:link-1");

    const replay = await api("/api/v1/links", createBody("e2e:link-1"));
    expect(replay.status).toBe(200);
    expect(await read(replay)).toMatchObject({ created: false, link: { id: link.id } });

    const got = await api(`/api/v1/links/${link.id}`);
    expect(got.status).toBe(200);
    expect((await read(got)).id).toBe(link.id);

    const unknown = await api("/api/v1/links/9999");
    expect(unknown.status).toBe(404);
    expect((await read(unknown)).error.code).toBe("not_found");
  });

  it("updates with the seen version, and 409s a stale one", async () => {
    const link = (await read(await api("/api/v1/links", createBody("e2e:link-2")))).link;

    const updated = await method(`/api/v1/links/${link.id}`, "PATCH", {
      version: 1,
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring",
    });
    expect(updated.status).toBe(200);
    const after = await read(updated);
    expect(after).toMatchObject({ version: 2, utm_campaign: "spring", updated_by: `user:${ALICE}` });
    expect(after.final_url).toContain("utm_campaign=spring");

    const stale = await method(`/api/v1/links/${link.id}`, "PATCH", { version: 1, status: "disabled" });
    expect(stale.status).toBe(409);
    const staleBody = await read(stale);
    expect(staleBody.error).toMatchObject({ code: "version_conflict", details: { current_version: 2 } });

    const deleted = await SELF.fetch(`${ADMIN}/api/v1/links/${link.id}?version=2`, {
      method: "DELETE",
      headers: { "Cf-Access-Jwt-Assertion": await token() },
    });
    expect(deleted.status).toBe(200);
    const gone = await read(deleted);
    expect(gone.version).toBe(3);
    expect(gone.deleted_at).not.toBeNull();

    const afterDelete = await method(`/api/v1/links/${link.id}`, "PATCH", { version: 3 });
    expect(afterDelete.status).toBe(409);
    expect((await read(afterDelete)).error.code).toBe("link_deleted");
  });

  it("filters the list by external_ref and by utm presence", async () => {
    const withUtm = (await read(await api("/api/v1/links", createBody("e2e:link-3")))).link;
    await method(`/api/v1/links/${withUtm.id}`, "PATCH", {
      version: 1,
      utm_source: "x",
      utm_medium: "y",
      utm_campaign: "z",
    });
    const withoutUtm = (await read(await api("/api/v1/links", createBody("e2e:link-4")))).link;

    const byRef = await api("/api/v1/links?external_ref=e2e:link-4");
    const byRefBody = await read(byRef);
    expect(byRefBody.items).toHaveLength(1);
    expect(byRefBody.items[0].id).toBe(withoutUtm.id);
    expect(byRefBody.next_cursor).toBeNull();

    const none = (await read(await api("/api/v1/links?utm=none"))).items.map((l: Json) => l.id);
    expect(none).toContain(withoutUtm.id);
    expect(none).not.toContain(withUtm.id);

    const any = (await read(await api("/api/v1/links?utm=any"))).items.map((l: Json) => l.id);
    expect(any).toContain(withUtm.id);
    expect(any).not.toContain(withoutUtm.id);

    const facets = await api("/api/v1/facets");
    expect(await read(facets)).toMatchObject({ hosts: ["example.com"], campaigns: ["z"] });
  });

  it("rejects unknown body fields with the error envelope and issues", async () => {
    const response = await api("/api/v1/links", {
      host: "example.com",
      target_url: "https://example.com/x",
      utm_campain: "typo",
    });
    expect(response.status).toBe(400);
    const body = await read(response);
    expect(body.error.code).toBe("invalid_input");
    expect(body.error.message).toEqual(expect.any(String));
    expect(body.error.issues).toEqual([{ path: expect.any(String), message: expect.stringContaining("utm_campain") }]);
  });
});

describe("REST: presets", () => {
  it("creates, reads, updates and deletes a preset", async () => {
    const created = await api("/api/v1/presets", { name: "blog-threads", utm_source: "threads", utm_medium: "social" });
    expect(created.status).toBe(201);
    const preset = await read(created);
    expect(preset).toMatchObject({ name: "blog-threads", utm_source: "threads", created_by: `user:${ALICE}` });

    const duplicate = await api("/api/v1/presets", { name: "BLOG-THREADS", utm_source: "other" });
    expect(duplicate.status).toBe(409);
    expect((await read(duplicate)).error.code).toBe("name_taken");

    const listed = await api("/api/v1/presets");
    expect((await read(listed)).items).toHaveLength(1);

    const got = await api(`/api/v1/presets/${preset.id}`);
    expect(got.status).toBe(200);

    const updated = await method(`/api/v1/presets/${preset.id}`, "PATCH", { utm_campaign: "spring" });
    expect((await read(updated)).utm_campaign).toBe("spring");

    const gone = await SELF.fetch(`${ADMIN}/api/v1/presets/${preset.id}`, {
      method: "DELETE",
      headers: { "Cf-Access-Jwt-Assertion": await token() },
    });
    expect(gone.status).toBe(204);
    expect((await api(`/api/v1/presets/${preset.id}`)).status).toBe(404);
    expect((await read(await api("/api/v1/presets"))).items).toHaveLength(0);
  });
});

describe("REST: settings and CSV", () => {
  it("serves the settings overview", async () => {
    const response = await api("/api/v1/settings");
    expect(response.status).toBe(200);
    const body = await read(response);
    expect(body.admin_host).toBe("admin.example.com");
    expect(body.settings).toMatchObject({ utm: expect.anything(), defaults: expect.anything() });
    expect(body.mounts.map((m: Json) => m.host)).toEqual(["example.com", "shop.example"]);
  });

  it("serves export.csv where /links/{id} would swallow it", async () => {
    await api("/api/v1/links", createBody("e2e:csv-1"));
    const response = await api("/api/v1/links/export.csv?external_ref=e2e:csv-1");
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.text()).toContain("short_url,target_url");
  });
});

describe("REST: OpenAPI document", () => {
  it("lists every contract route", async () => {
    const doc = await read(await api("/api/v1/openapi.json"));
    const paths = doc.paths ?? {};
    for (const [name, route] of Object.entries(ROUTES)) {
      expect(paths[route.path]?.[route.method], `${name}: ${route.method} ${route.path}`).toBeDefined();
    }
  });
});

describe("REST: CSRF for browser writes", () => {
  // Access forwards its cookie on every authenticated request, service tokens included.
  const cookie = "CF_Authorization=t";

  const post = (headers: Record<string, string>, body: unknown) =>
    api("/api/v1/links", body, { Cookie: cookie, ...headers });

  it("rejects a POST from another origin", async () => {
    const wrong = await post({ Origin: "https://evil.example" }, createBody("e2e:csrf-2"));
    expect(wrong.status).toBe(403);
    expect((await read(wrong)).error.code).toBe("forbidden");
    const crossSite = await post({ "Sec-Fetch-Site": "cross-site" }, createBody("e2e:csrf-3"));
    expect(crossSite.status).toBe(403);
  });

  it("accepts the matching Origin, and a non-browser write with the forwarded cookie", async () => {
    const ok = await post({ Origin: ADMIN }, createBody("e2e:csrf-ok"));
    expect(ok.status).toBe(201);

    // A service-token call as Access delivers it: JWT plus the forwarded cookie, no Origin.
    const service = await post({}, createBody("e2e:csrf-service"));
    expect(service.status).toBe(201);
  });

  it("does not require an Origin for a read", async () => {
    const response = await api("/api/v1/links", undefined, { Cookie: cookie });
    expect(response.status).toBe(200);
  });
});
