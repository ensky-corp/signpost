import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { SignpostError as SignpostErrorType, SignpostRpcApi } from "../../src/contract";
import { clearTables } from "./helpers";

/**
 * The tests call the `SignpostRpc` entrypoint through a real service binding (self binding configured
 * in vitest.config.ts), so thrown errors cross the RPC boundary: `error.code` must survive while the
 * prototype does not. `error` is typed loosely on purpose — RPC consumers do the same.
 */
interface Rpc {
  RPC: SignpostRpcApi;
}

const rpc = (): SignpostRpcApi => (env as unknown as Rpc).RPC;

async function errorOf(promise: Promise<unknown>): Promise<SignpostErrorType> {
  try {
    await promise;
  } catch (error) {
    return error as SignpostErrorType;
  }
  throw new Error("expected the call to throw");
}

beforeEach(clearTables);

describe("SignpostRpc over a real RPC binding", () => {
  it("createLink stores the link with the rpc identity and replays external_ref", async () => {
    const input = { host: "example.com", target_url: "https://example.org/a", external_ref: "social:post:1" };
    const first = await rpc().createLink(input, "social");
    expect(first.created).toBe(true);
    expect(first.link.created_by).toBe("rpc:social");
    expect(first.link.external_ref).toBe("social:post:1");
    const replay = await rpc().createLink(input, "social");
    expect(replay.created).toBe(false);
    expect(replay.link.id).toBe(first.link.id);
  });

  it("errors keep their contract code across the RPC boundary", async () => {
    const error = await errorOf(rpc().getLink(424242));
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("not_found");
    // Consumers must check `code`, not `instanceof SignpostError`.
  });

  it("invalid input carries the issues", async () => {
    const error = await errorOf(rpc().createLink({ host: "example.com", target_url: "nope" }, "social"));
    expect(error.code).toBe("invalid_input");
    expect(error.issues?.[0]?.path).toBe("target_url");
  });

  it("a caller without createdBy is 400", async () => {
    const error = await errorOf(rpc().createLink({ host: "example.com", target_url: "https://example.org/a" }, ""));
    expect(error.code).toBe("invalid_input");
    expect(error.issues?.[0]?.path).toBe("id");
  });

  it("getLink returns deleted links", async () => {
    const { link } = await rpc().createLink({ host: "example.com", target_url: "https://example.org/a" }, "social");
    // Delete through the services on the same D1 database.
    const { createServices } = await import("../../src/services");
    await createServices(env).links.delete(link.id, { kind: "service", id: "tester" });
    const got = await rpc().getLink(link.id);
    expect(got.deleted_at).not.toBeNull();
  });

  it("getClickCounts sums the ae and import sources, in request order, with missing ids", async () => {
    const { createServices } = await import("../../src/services");
    const { links } = createServices(env);
    const a = (
      await links.create(
        { host: "example.com", target_url: "https://example.org/a" },
        { kind: "service", id: "tester" },
      )
    ).link.id;
    const b = (
      await links.create(
        { host: "example.com", target_url: "https://example.org/b" },
        { kind: "service", id: "tester" },
      )
    ).link.id;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-01', 'ae', 10, 4)",
      ).bind(a),
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-02', 'import', 5, 1)",
      ).bind(a),
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-03', 'ae', 2, 0)",
      ).bind(b),
    ]);
    const result = await rpc().getClickCounts([b, 424242, a, a]);
    expect(result.range).toEqual({ from: null, to: null });
    expect(result.items).toEqual([
      { id: b, clicks: 2, bot_clicks: 0 },
      { id: a, clicks: 15, bot_clicks: 5 },
    ]);
    expect(result.missing).toEqual([424242]);
  });

  it("getClickCounts honours the day range", async () => {
    const { createServices } = await import("../../src/services");
    const { links } = createServices(env);
    const a = (
      await links.create(
        { host: "example.com", target_url: "https://example.org/a" },
        { kind: "service", id: "tester" },
      )
    ).link.id;
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-01', 'ae', 1, 0)",
      ).bind(a),
      env.DB.prepare(
        "INSERT INTO link_daily (link_id, day, source, clicks, bot_clicks) VALUES (?, '2026-12-05', 'ae', 2, 0)",
      ).bind(a),
    ]);
    const result = await rpc().getClickCounts([a], { from: "2026-12-05", to: "2026-12-05" });
    expect(result.range).toEqual({ from: "2026-12-05", to: "2026-12-05" });
    expect(result.items).toEqual([{ id: a, clicks: 2, bot_clicks: 0 }]);
  });

  it("getClickCounts rejects more than 500 ids and non-array input", async () => {
    const tooMany = Array.from({ length: 501 }, (_, i) => i + 1);
    expect((await errorOf(rpc().getClickCounts(tooMany))).code).toBe("invalid_input");
    expect((await errorOf(rpc().getClickCounts([]))).code).toBe("invalid_input");
    expect((await errorOf(rpc().getClickCounts("nope" as never))).code).toBe("invalid_input");
  });

  it("fetch delegates to the router: 404 outside every mount", async () => {
    const response = await rpc().fetch(new Request("https://unknown.example/go/abc"));
    expect(response.status).toBe(404);
  });
});
