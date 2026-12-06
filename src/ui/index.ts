import type { Env } from "../env";

/** Server-rendered admin UI on the admin host (everything outside `/api/v1` and `/mcp`). Owner: U6. */
export async function handleUi(_request: Request, _env: Env, _ctx: ExecutionContext): Promise<Response> {
  return new Response("Not implemented", { status: 501 });
}
