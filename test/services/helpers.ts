import { env } from "cloudflare:workers";
import type { Identity } from "../../src/contract";
import type { Env as SignpostEnv } from "../../src/env";
import { createServices } from "../../src/services";

/** A fixed instant so created_at/updated_at/expires_at are deterministic. */
export const NOW = new Date("2026-12-06T12:00:00.000Z");
export const NOW_ISO = NOW.toISOString();

export const USER: Identity = { kind: "user", id: "alice@example.com" };

export interface MakeServicesOptions {
  now?: () => Date;
  random?: (n: number) => Uint8Array;
  env?: Partial<SignpostEnv>;
}

/** Services against the test D1 primary, with a fixed clock and optional overrides. */
export function makeServices(options: MakeServicesOptions = {}) {
  const merged = { ...env, ...options.env } as unknown as SignpostEnv;
  return createServices(merged, { now: options.now ?? (() => NOW), random: options.random });
}

/** Empties every table so tests do not depend on isolation details. */
export async function clearTables(): Promise<void> {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM link_daily"),
    env.DB.prepare("DELETE FROM links"),
    env.DB.prepare("DELETE FROM utm_presets"),
    env.DB.prepare("DELETE FROM settings"),
    env.DB.prepare("DELETE FROM rollup_runs"),
  ]);
}

/** The code of a thrown SignpostError, for assertions. */
export function errorCode(error: unknown): string | undefined {
  return (error as { code?: string }).code;
}
