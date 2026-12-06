import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ERROR_CODES,
  ERROR_STATUS,
  ErrorBodySchema,
  fromZodError,
  invalidInput,
  parseInput,
  SignpostError,
  toSignpostError,
} from "../../src/contract";

describe("error model", () => {
  it("maps every code to a status", () => {
    expect(Object.keys(ERROR_STATUS).sort()).toEqual([...ERROR_CODES].sort());
    expect(ERROR_STATUS).toMatchObject({
      invalid_input: 400,
      unauthenticated: 401,
      forbidden: 403,
      not_found: 404,
      method_not_allowed: 405,
      version_conflict: 409,
      path_taken: 409,
      external_ref_conflict: 409,
      link_deleted: 409,
      name_taken: 409,
      internal: 500,
      analytics_unavailable: 502,
    });
  });

  it("builds a body that matches the schema", () => {
    const error = new SignpostError("version_conflict", "Stale version", { details: { current_version: 4 } });
    expect(error.status).toBe(409);
    expect(ErrorBodySchema.parse(error.toBody())).toEqual({
      error: { code: "version_conflict", message: "Stale version", details: { current_version: 4 } },
    });
  });

  it("converts zod failures into invalid_input with every issue", () => {
    const schema = z.object({ a: z.string(), b: z.number() });
    const error = fromZodError(schema.safeParse({ a: 1, b: "x" }).error as z.ZodError);
    expect(error.code).toBe("invalid_input");
    expect(error.issues?.map((i) => i.path)).toEqual(["a", "b"]);
    expect(() => parseInput(schema, {})).toThrow(SignpostError);
    expect(parseInput(schema, { a: "x", b: 1 })).toEqual({ a: "x", b: 1 });
  });

  it("names the field in the message", () => {
    expect(invalidInput("target_url", "Not a valid URL").message).toBe("target_url: Not a valid URL");
  });

  it("recovers an error that lost its prototype (RPC) and hides unknown errors", () => {
    const plain = Object.assign(new Error("gone"), { code: "not_found", details: { id: 3 } });
    const restored = toSignpostError(plain);
    expect(restored).toBeInstanceOf(SignpostError);
    expect([restored.code, restored.status, restored.details]).toEqual(["not_found", 404, { id: 3 }]);

    const unknown = toSignpostError(new Error("database exploded: secret"));
    expect([unknown.code, unknown.message]).toEqual(["internal", "Internal error"]);
    expect(toSignpostError("string").code).toBe("internal");
  });
});
