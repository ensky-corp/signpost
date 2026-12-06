import type { ResolvedMount } from "../contract";
import type { Env } from "../env";

/**
 * The public redirect path: path check, Cache API lookup record, replica read, Analytics Engine write, response.
 * Called by `handleFetch` for every request that resolves to a mount (valid or not). Owner: U2.
 */
export async function handleRedirect(
  _request: Request,
  _env: Env,
  _ctx: ExecutionContext,
  _resolved: ResolvedMount,
): Promise<Response> {
  throw new Error("not implemented");
}
