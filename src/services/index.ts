import { getMounts, type ServiceDeps, type Services } from "../contract";
import type { Env } from "../env";
import { createLinkService } from "./links";
import { createPresetService } from "./presets";
import { createRollupService } from "./rollup";
import { createSettingsService } from "./settings";
import { createStatsService } from "./stats";

/** Builds all services for one request. Owner: U3a (composition); each factory has its own owner. */
export function createServices(
  env: Env,
  overrides: Partial<Pick<ServiceDeps, "now" | "random" | "fetch">> = {},
): Services {
  const deps: ServiceDeps = { env, mounts: getMounts(env), now: () => new Date(), ...overrides };
  const services: Services = {
    links: createLinkService(deps, () => services),
    presets: createPresetService(deps, () => services),
    settings: createSettingsService(deps, () => services),
    stats: createStatsService(deps, () => services),
    rollup: createRollupService(deps, () => services),
  };
  return services;
}
