import type { Env } from "../env";

/** Stateless MCP endpoint at `/mcp` on the admin host (tools: `MCP_TOOLS`, handlers: `McpHandlers`). Owner: U5. */
export async function handleMcp(_request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
  return new Response("Not implemented", { status: 501 });
}
