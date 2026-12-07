import { type CallToolResult, McpServer, type StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { authenticate } from "../auth";
import { type Identity, MCP_TOOLS, type McpContext, type McpToolName, toSignpostError } from "../contract";
import type { Env } from "../env";
import { createServices } from "../services";
import { mcpHandlerFor } from "./handlers";

/**
 * The stateless MCP endpoint at `/mcp` on the admin host (docs/api.md "MCP", docs/design.md
 * "One service layer, four entry points").
 *
 * Rules:
 * - Every request is authenticated first with the shared Access verifier; the JSON error envelope is
 *   the same as REST's (MCP clients normally reach this Worker behind Cloudflare Access, which fronts
 *   the 401, but the Worker still verifies).
 * - The MCP server and its HTTP handler are built per request, closing over the verified identity, so
 *   writes record `created_by` / `updated_by`. Admin traffic is small; the per-request build is the
 *   documented cost of a stateless server.
 * - Tools are exactly `MCP_TOOLS`: every tool calls one service method (handlers in `./handlers`) and
 *   answers with JSON text plus structured content per the contract's output schema.
 * - Errors: a `SignpostError` becomes an MCP tool error result (`isError: true`) whose text is the
 *   error body (`{ error: { code, message, issues?, details? } }`); unexpected errors are reduced to
 *   `internal` without their message, so internals never leak.
 */

const SERVER_INFO = { name: "signpost", version: "0.1.1" } as const;

/**
 * The contract's zod schemas satisfy the MCP SDK's Standard Schema interface at runtime, but this
 * repo's zod does not carry the `~standard.jsonSchema` typing (the SDK falls back to
 * `z.toJSONSchema` for zod), so a cast is needed. Type safety of the registered handlers is enforced
 * by `McpHandlers` instead.
 */
type SdkSchema = StandardSchemaWithJSON;

function buildMcpServer(ctx: McpContext): McpServer {
  const server = new McpServer(SERVER_INFO);
  for (const name of Object.keys(MCP_TOOLS) as McpToolName[]) {
    const spec = MCP_TOOLS[name];
    server.registerTool(
      name,
      {
        title: spec.title,
        description: spec.description,
        inputSchema: spec.input as unknown as SdkSchema,
        outputSchema: spec.output as unknown as SdkSchema,
        annotations: { ...spec.annotations },
      },
      (args) => callTool(name, args, ctx),
    );
  }
  return server;
}

/** Runs the tool's handler and wraps the result as JSON text plus structured content. */
async function callTool(name: McpToolName, args: unknown, ctx: McpContext): Promise<CallToolResult> {
  try {
    const result = await mcpHandlerFor(name)(ctx, args);
    return {
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result as Record<string, unknown>,
    };
  } catch (error) {
    const signpost = toSignpostError(error);
    return { content: [{ type: "text", text: JSON.stringify(signpost.toBody()) }], isError: true };
  }
}

/** The error envelope REST answers with, reused for the endpoint-level failures (401, 403, 500). */
function errorResponse(error: unknown): Response {
  const signpost = toSignpostError(error);
  return Response.json(signpost.toBody(), {
    status: signpost.status,
    headers: { "Cache-Control": "no-store" },
  });
}

/** `/mcp`: authenticate, then serve Streamable HTTP from a per-request server. */
export async function handleMcp(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let identity: Identity;
  try {
    identity = await authenticate(request, env);
  } catch (error) {
    return errorResponse(error);
  }
  const mcpContext: McpContext = { services: createServices(env), identity };
  const handler = createMcpHandler(() => buildMcpServer(mcpContext), {
    allowedHostnames: [env.ADMIN_HOST],
    // Browser MCP clients POST from the admin host's own origin; non-browser clients send no Origin
    // and are not affected.
    allowedOriginHostnames: [env.ADMIN_HOST],
  });
  return handler(request, env, ctx);
}
