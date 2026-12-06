import type { D1Migration } from "@cloudflare/vitest-pool-workers";
import type { Env as SignpostEnv } from "../src/env";

declare global {
  namespace Cloudflare {
    interface Env extends SignpostEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
