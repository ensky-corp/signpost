import type { ServiceFactory, StatsService } from "../contract";

/** Owner: U4. */
export const createStatsService: ServiceFactory<StatsService> = () => {
  throw new Error("not implemented");
};
