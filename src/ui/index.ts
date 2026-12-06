import type { Env } from "../env";
import { createUiApp } from "./app";

const app = createUiApp();

/** Server-rendered admin UI on the admin host (everything outside `/api/v1` and `/mcp`). Owner: U6. */
export async function handleUi(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  return app.fetch(request, env, ctx);
}
