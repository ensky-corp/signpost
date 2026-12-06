import type { Env } from "../env";
import { handleMcp } from "../mcp";
import { app as restApp } from "../rest/app";
import { handleUi } from "../ui";

/**
 * Everything on the admin host. Access authentication runs inside each branch (U3b provides the shared verifier).
 * `/api/v1/*` goes to REST, `/mcp` to MCP, the rest to the UI.
 */
export async function handleAdmin(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/v1" || pathname.startsWith("/api/v1/")) return restApp.fetch(request, env, ctx);
  if (pathname === "/mcp" || pathname.startsWith("/mcp/")) return handleMcp(request, env, ctx);
  return handleUi(request, env, ctx);
}
