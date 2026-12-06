import { handleAdmin } from "./admin";
import { CRON_IDENTITY, getMounts, ROLLUP_CRON_DAYS, resolveMount } from "./contract";
import type { Env } from "./env";
import { handleRedirect } from "./redirect";
import { createServices } from "./services";

/**
 * The single dispatch used by the Worker's `fetch` handler and by the RPC entrypoint's `fetch`:
 * admin host -> admin; a request inside a mount's prefix -> redirect path; anything else -> 404.
 */
export async function handleFetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname.toLowerCase() === env.ADMIN_HOST.toLowerCase()) return handleAdmin(request, env, ctx);
  const resolved = resolveMount(url, getMounts(env));
  if (resolved) return handleRedirect(request, env, ctx, resolved);
  return new Response("Not found", { status: 404 });
}

/** Hourly cron: recompute the last `ROLLUP_CRON_DAYS` days. */
export async function handleScheduled(env: Env): Promise<void> {
  await createServices(env).rollup.run({ days: ROLLUP_CRON_DAYS, trigger: "cron" }, CRON_IDENTITY);
}
