import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type AccessKeySource, useAccessKeys } from "../../src/auth";
import { MCP_TOOLS } from "../../src/contract";
import type { Env } from "../../src/env";
import { handleMcp } from "../../src/mcp";

/**
 * End-to-end MCP tests through the Worker itself (`SELF.fetch`) on the admin host, with the Access
 * verifier pointed at a locally generated key pair (no network). The client speaks Streamable HTTP:
 * one JSON-RPC message per POST, `Accept: application/json, text/event-stream`, answers parsed from
 * a JSON body or an SSE stream.
 */
const ADMIN = "https://admin.example.com";
const ALICE = "alice@example.com";

// biome-ignore lint/suspicious/noExplicitAny: test helper reading arbitrary JSON bodies
type Json = any;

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

let nextId = 0;

/**
 * One JSON-RPC POST to `/mcp` with an Access JWT; resolves with the decoded JSON-RPC message.
 * workerd only materialises the `Host` header when it is set explicitly, so the tests set it (and so
 * exercise the endpoint's host allowlist the way a real client does).
 */
async function mcp(method: string, params?: unknown): Promise<Json> {
  const response = await SELF.fetch(`${ADMIN}/mcp`, {
    method: "POST",
    headers: {
      Host: "admin.example.com",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Cf-Access-Jwt-Assertion": await token(),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++nextId, method, ...(params === undefined ? {} : { params }) }),
  });
  return parseMessage(response);
}

async function callTool(name: string, args: unknown): Promise<Json> {
  return mcp("tools/call", { name, arguments: args });
}

/** Unwraps the HTTP response of the MCP endpoint: a JSON body, or the last SSE `data:` frame. */
async function parseMessage(response: Response): Promise<Json> {
  expect(response.status).toBe(200);
  const contentType = response.headers.get("Content-Type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const text = await response.text();
    const frames = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim());
    expect(frames.length).toBeGreaterThan(0);
    return JSON.parse(frames[frames.length - 1]);
  }
  return response.json();
}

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

describe("MCP endpoint", () => {
  it("answers 401 with the error envelope without a JWT", async () => {
    const response = await SELF.fetch(`${ADMIN}/mcp`, {
      method: "POST",
      headers: {
        Host: "admin.example.com",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({ error: { code: "unauthenticated", message: expect.any(String) } });
  });

  it("rejects a wrong Host header", async () => {
    // Direct call: the router would 404 an unknown host before the endpoint runs; the endpoint's own
    // allowlist (ADMIN_HOST) is what protects a deployment whose routing is misconfigured.
    const request = new Request("https://evil.example/mcp", {
      method: "POST",
      headers: {
        Host: "evil.example",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "Cf-Access-Jwt-Assertion": await token(),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const response = await handleMcp(request, env as Env, {} as ExecutionContext);
    expect(response.status).toBe(403);
    const body: Json = await response.json();
    expect(body.error.message).toContain("evil.example");
  });

  it("initializes with the server identity", async () => {
    const message = await mcp("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "signpost-test", version: "0.0.0" },
    });
    expect(message.result.serverInfo.name).toBe("signpost");
    expect(message.result.serverInfo.version).toBe("0.0.0");
    expect(message.result.capabilities.tools).toBeDefined();
  });

  it("lists exactly the contract tools", async () => {
    const message = await mcp("tools/list", {});
    const names = message.result.tools.map((t: Json) => t.name).sort();
    expect(names).toEqual(Object.keys(MCP_TOOLS).sort());
    const create = message.result.tools.find((t: Json) => t.name === "create_link");
    expect(create.title).toBe(MCP_TOOLS.create_link.title);
    expect(create.description).toBe(MCP_TOOLS.create_link.description);
    expect(create.inputSchema).toMatchObject({ type: "object" });
    expect(create.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    const list = message.result.tools.find((t: Json) => t.name === "list_links");
    expect(list.annotations).toMatchObject({ readOnlyHint: true });
  });
});

describe("MCP tools: links", () => {
  it("creates, reads, updates and hits a stale version", async () => {
    const created = await callTool("create_link", createBody("mcp:link-1"));
    const first = created.result;
    expect(first.isError).toBeUndefined();
    expect(first.structuredContent).toMatchObject({ created: true });
    const link = first.structuredContent.link;
    expect(link.path).toMatch(/^[A-HJ-NP-Za-km-z2-9]{7}$/);
    expect(link.short_url).toBe(`https://example.com/go/${link.path}`);
    expect(link.created_by).toBe(`user:${ALICE}`);
    expect(link.version).toBe(1);
    expect(link.tags).toEqual(["blog"]);
    expect(JSON.parse(first.content[0].text)).toEqual(first.structuredContent);

    const got = await callTool("get_link", { id: link.id });
    expect(got.result.structuredContent.id).toBe(link.id);
    expect(got.result.structuredContent.final_url).toBe("https://example.com/blog/hello");

    const updated = await callTool("update_link", {
      id: link.id,
      version: 1,
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "spring",
    });
    expect(updated.result.structuredContent).toMatchObject({
      id: link.id,
      version: 2,
      utm_campaign: "spring",
      updated_by: `user:${ALICE}`,
    });

    const stale = await callTool("update_link", { id: link.id, version: 1, status: "disabled" });
    expect(stale.result.isError).toBe(true);
    const body = JSON.parse(stale.result.content[0].text);
    expect(body.error).toMatchObject({ code: "version_conflict", details: { current_version: 2 } });
  });

  it("replays a create with the same external_ref", async () => {
    const first = (await callTool("create_link", createBody("mcp:link-2"))).result.structuredContent;
    const replay = (await callTool("create_link", createBody("mcp:link-2"))).result.structuredContent;
    expect(replay).toMatchObject({ created: false, link: { id: first.link.id } });
  });

  it("filters the list by external_ref", async () => {
    const a = (await callTool("create_link", createBody("mcp:link-3"))).result.structuredContent.link;
    const b = (await callTool("create_link", createBody("mcp:link-4"))).result.structuredContent.link;
    const listed = (await callTool("list_links", { external_ref: "mcp:link-4" })).result.structuredContent;
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0].id).toBe(b.id);
    expect(listed.next_cursor).toBeNull();
    const all = (await callTool("list_links", {})).result.structuredContent;
    expect(all.items.map((item: Json) => item.id).sort()).toEqual([a.id, b.id].sort());
  });
});

describe("MCP tools: presets", () => {
  it("creates a preset and applies it to a link", async () => {
    const preset = (
      await callTool("create_preset", {
        name: "blog-threads",
        utm_source: "threads",
        utm_medium: "social",
      })
    ).result.structuredContent;
    expect(preset).toMatchObject({ name: "blog-threads", utm_source: "threads", created_by: `user:${ALICE}` });

    const listed = (await callTool("list_presets", {})).result.structuredContent;
    expect(listed.items).toHaveLength(1);

    const created = (
      await callTool("create_link", {
        host: "example.com",
        target_url: "https://example.com/blog/preset",
        utm_preset: "blog-threads",
        utm_campaign: "december",
      })
    ).result.structuredContent;
    expect(created.link).toMatchObject({
      utm_source: "threads",
      utm_medium: "social",
      utm_campaign: "december",
      utm_term: null,
      utm_content: null,
    });
  });
});

describe("MCP tools: stats", () => {
  it("reports click counts from the rollup table", async () => {
    const link = (await callTool("create_link", createBody("mcp:link-5"))).result.structuredContent.link;
    await env.DB.prepare("INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, ?, 'ae', 3, 1)")
      .bind(link.id, "2026-12-05")
      .run();
    const counts = (await callTool("get_click_counts", { ids: [link.id, 9999] })).result.structuredContent;
    expect(counts).toMatchObject({
      range: { from: null, to: null },
      items: [{ id: link.id, clicks: 3, bot_clicks: 1 }],
      missing: [9999],
    });
  });

  it("serves the settings overview", async () => {
    const overview = (await callTool("get_settings", {})).result.structuredContent;
    expect(overview.admin_host).toBe("admin.example.com");
    expect(overview.mounts.map((mount: Json) => mount.host)).toEqual(["example.com", "shop.example"]);
    expect(overview.settings).toMatchObject({ utm: expect.anything(), defaults: expect.anything() });
  });
});

describe("MCP tools: unknown tool", () => {
  it("answers a JSON-RPC error", async () => {
    const message = await callTool("no_such_tool", {});
    expect(message.error).toMatchObject({ code: -32602, message: expect.stringContaining("no_such_tool") });
  });
});
