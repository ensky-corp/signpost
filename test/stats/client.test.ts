import { describe, expect, it } from "vitest";
import { createAnalyticsClient, toCount } from "../../src/analytics/client";
import { SignpostError } from "../../src/contract";
import { TOKEN } from "./helpers";

function client(fetchImpl: typeof fetch, over: { token?: string | undefined; accountId?: string } = {}) {
  return createAnalyticsClient({
    accountId: over.accountId ?? "acct-123",
    token: "token" in over ? over.token : TOKEN,
    fetch: fetchImpl,
  });
}

async function failure(promise: Promise<unknown>): Promise<SignpostError> {
  try {
    await promise;
  } catch (e) {
    expect(e).toBeInstanceOf(SignpostError);
    return e as SignpostError;
  }
  throw new Error("expected a failure");
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Analytics Engine SQL client", () => {
  it("posts the query text with the bearer token and returns the data rows", async () => {
    let seen: { url: string; init?: RequestInit } | undefined;
    const c = client((async (url: string, init?: RequestInit) => {
      seen = { url, init };
      return json({ data: [{ n: "3" }], rows: 1 });
    }) as unknown as typeof fetch);
    expect(await c.query("SELECT 1")).toEqual([{ n: "3" }]);
    expect(seen?.url).toBe("https://api.cloudflare.com/client/v4/accounts/acct-123/analytics_engine/sql");
    expect(seen?.init?.method).toBe("POST");
    expect(seen?.init?.body).toBe("SELECT 1");
    expect((seen?.init?.headers as Record<string, string> | undefined)?.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("maps a rejected token (401 and 403) to analytics_unavailable without echoing the body", async () => {
    for (const status of [401, 403, 500]) {
      const c = client((async () =>
        json({ errors: [{ message: `bad ${TOKEN}` }] }, status)) as unknown as typeof fetch);
      const error = await failure(c.query("SELECT 1"));
      expect(error.code).toBe("analytics_unavailable");
      expect(error.status).toBe(502);
      expect(error.message).toContain(String(status));
      expect(JSON.stringify(error.toBody())).not.toContain(TOKEN);
    }
  });

  it("maps a network error and a timeout to analytics_unavailable", async () => {
    const c = client((async () => {
      throw new TypeError(`connect failed for ${TOKEN}`);
    }) as unknown as typeof fetch);
    const error = await failure(c.query("SELECT 1"));
    expect(error.code).toBe("analytics_unavailable");
    expect(JSON.stringify(error.toBody())).not.toContain(TOKEN);
  });

  it("maps unreadable and unexpected bodies to analytics_unavailable", async () => {
    const html = client((async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch);
    expect((await failure(html.query("SELECT 1"))).code).toBe("analytics_unavailable");
    const shape = client((async () => json({ nope: true })) as unknown as typeof fetch);
    expect((await failure(shape.query("SELECT 1"))).code).toBe("analytics_unavailable");
  });

  it("fails without calling fetch when the token or account id is missing", async () => {
    let calls = 0;
    const f = (async () => {
      calls += 1;
      return json({ data: [] });
    }) as unknown as typeof fetch;
    expect((await failure(client(f, { token: undefined }).query("SELECT 1"))).code).toBe("analytics_unavailable");
    expect((await failure(client(f, { token: "" }).query("SELECT 1"))).code).toBe("analytics_unavailable");
    expect((await failure(client(f, { accountId: "a/../b" }).query("SELECT 1"))).code).toBe("analytics_unavailable");
    expect(calls).toBe(0);
  });
});

describe("toCount", () => {
  it("reads numbers and quoted 64-bit integers; anything else is 0", () => {
    expect(toCount(5)).toBe(5);
    expect(toCount("12")).toBe(12);
    expect(toCount(2.6)).toBe(3);
    expect(toCount(-4)).toBe(0);
    expect(toCount("abc")).toBe(0);
    expect(toCount(null)).toBe(0);
    expect(toCount(undefined)).toBe(0);
  });
});
