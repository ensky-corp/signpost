import { z } from "@hono/zod-openapi";

/**
 * Error model shared by REST, MCP and RPC. Every failure a caller can see is a `SignpostError`
 * with a stable `code`; the transport only decides how to show it.
 *
 * | code                 | HTTP | when                                                                           |
 * | -------------------- | ---- | ------------------------------------------------------------------------------ |
 * | invalid_input        | 400  | Input failed validation. `issues` lists every problem.                          |
 * | unauthenticated      | 401  | Missing, expired or wrongly signed Access JWT.                                  |
 * | forbidden            | 403  | Valid JWT without an `email` or `common_name`, or a browser write with a bad Origin. |
 * | not_found            | 404  | No such link, preset or route.                                                  |
 * | method_not_allowed   | 405  | Wrong HTTP method.                                                              |
 * | version_conflict     | 409  | `version` in an update or delete is stale. `details.current_version` has the new one. |
 * | path_taken           | 409  | `(host, path)` exists. `details.link_id` and `details.deleted` say which link.   |
 * | external_ref_conflict| 409  | `external_ref` exists with different host, path, target or UTM values.           |
 * | link_deleted         | 409  | The link is soft deleted: an update, or an `external_ref` replay of a deleted original. |
 * | name_taken           | 409  | A UTM preset with this name exists.                                              |
 * | internal             | 500  | Unexpected failure. The message never contains internals.                        |
 * | analytics_unavailable| 502  | Analytics Engine SQL API unreachable, token missing or rejected.                 |
 */
export const ERROR_CODES = [
  "invalid_input",
  "unauthenticated",
  "forbidden",
  "not_found",
  "method_not_allowed",
  "version_conflict",
  "path_taken",
  "external_ref_conflict",
  "link_deleted",
  "name_taken",
  "internal",
  "analytics_unavailable",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const ERROR_STATUS: Record<ErrorCode, 400 | 401 | 403 | 404 | 405 | 409 | 500 | 502> = {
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
};

/** One validation problem. `path` is a dotted field path such as `utm_source` or `tags.0`. */
export const IssueSchema = z
  .object({
    path: z.string().openapi({ example: "utm_campaign" }),
    message: z.string().openapi({ example: "utm_campaign is required when any UTM field is set" }),
  })
  .openapi("Issue");
export type Issue = z.infer<typeof IssueSchema>;

/** JSON body of every error response and the shape MCP puts in an error result. */
export const ErrorBodySchema = z
  .object({
    error: z.object({
      code: z.enum(ERROR_CODES),
      message: z.string(),
      issues: z.array(IssueSchema).optional(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  })
  .openapi("Error");
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

/**
 * The one error type. Own properties (`code`, `status`, `issues`, `details`) are plain JSON, so they
 * survive Workers RPC with enhanced error serialization (on by default for compatibility dates from
 * 2026-04-21; https://developers.cloudflare.com/workers/runtime-apis/rpc/error-handling/).
 * An RPC consumer must check `error.code`, not `instanceof SignpostError`.
 */
export class SignpostError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly issues?: Issue[];
  readonly details?: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, extra?: { issues?: Issue[]; details?: Record<string, unknown> }) {
    super(message);
    this.name = "SignpostError";
    this.code = code;
    this.status = ERROR_STATUS[code];
    if (extra?.issues) this.issues = extra.issues;
    if (extra?.details) this.details = extra.details;
  }

  toBody(): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.issues ? { issues: this.issues } : {}),
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

/** 400 with a single issue. */
export function invalidInput(path: string, message: string): SignpostError {
  return new SignpostError("invalid_input", `${path}: ${message}`, { issues: [{ path, message }] });
}

/** 400 from a list of issues. The message names the first one. */
export function invalidInputIssues(issues: Issue[]): SignpostError {
  const first = issues[0];
  const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : "";
  return new SignpostError("invalid_input", first ? `${first.path}: ${first.message}${more}` : "Invalid input", {
    issues,
  });
}

/** Converts a zod error into a 400. REST installs this as its validation hook. */
export function fromZodError(error: z.ZodError): SignpostError {
  return invalidInputIssues(
    error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message })),
  );
}

/** Parses with a schema and throws a 400 `SignpostError` on failure. Services use this on every input. */
export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw fromZodError(result.error);
  return result.data;
}

/** Anything thrown becomes a `SignpostError`; unknown errors become `internal` without leaking their message. */
export function toSignpostError(error: unknown): SignpostError {
  if (error instanceof SignpostError) return error;
  // An error that crossed an RPC boundary has lost its prototype but keeps `code`.
  if (error instanceof Error && "code" in error && isErrorCode((error as { code: unknown }).code)) {
    const e = error as Error & { code: ErrorCode; issues?: Issue[]; details?: Record<string, unknown> };
    return new SignpostError(e.code, e.message, { issues: e.issues, details: e.details });
  }
  return new SignpostError("internal", "Internal error");
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}
