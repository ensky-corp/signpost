import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("smoke", () => {
  it("responds 404 to unknown requests", async () => {
    const response = await SELF.fetch("https://example.com/");
    expect(response.status).toBe(404);
  });
});
