import { getMounts, type ServiceDeps, type Services } from "../contract";
import type { Env } from "../env";
import { createLinkService } from "./links";
import { createPresetService } from "./presets";
import { createRollupService } from "./rollup";
import { createSettingsService } from "./settings";
import { createStatsService } from "./stats";

/**
 * Builds all services for one request. Owner: U3a (composition); each factory has its own owner.
 * `stats` and `rollup` are constructed on first use: services call each other lazily (`services()`
 * inside methods, never while constructing), and a heavy or not-yet-implemented factory must not
 * break unrelated calls.
 */
export function createServices(
  env: Env,
  overrides: Partial<Pick<ServiceDeps, "now" | "random" | "fetch">> = {},
): Services {
  const deps: ServiceDeps = { env, mounts: getMounts(env), now: () => new Date(), ...overrides };
  let stats: Services["stats"] | undefined;
  let rollup: Services["rollup"] | undefined;
  const services: Services = {
    links: createLinkService(deps, () => services),
    presets: createPresetService(deps, () => services),
    settings: createSettingsService(deps, () => services),
    get stats() {
      if (stats === undefined) stats = createStatsService(deps, () => services);
      return stats;
    },
    get rollup() {
      if (rollup === undefined) rollup = createRollupService(deps, () => services);
      return rollup;
    },
  };
  return services;
}
