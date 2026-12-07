import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Runs `scripts/media/render.media.ts` inside workerd with the same Worker config and migrations as the test
 * suite. It is a separate config so `pnpm test` never picks the media job up (`*.media.ts` does not match
 * vitest's default include globs). Started by `pnpm media`.
 */
export default defineConfig(async () => {
  const migrations = await readD1Migrations(`${root}migrations`);
  return {
    root,
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: `${root}wrangler.jsonc` },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // A dummy token: only its presence matters, the Analytics Engine answers come from a local stub.
            AE_SQL_TOKEN: "media-demo-token",
          },
        },
      }),
    ],
    test: {
      include: ["scripts/media/*.media.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      testTimeout: 120_000,
    },
  };
});
