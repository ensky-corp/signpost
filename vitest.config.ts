import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations(fileURLToPath(new URL("./migrations", import.meta.url)));
  return {
    plugins: [
      cloudflareTest({
        remoteBindings: false,
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Passes through for test/ui/visual-render.test.ts (screenshots helper); empty otherwise.
            VISUAL: process.env.VISUAL ?? "",
          },
          // Real RPC for the `SignpostRpc` entrypoint tests: a service binding to the same worker
          // (the pool rewrites a binding named after the wrangler worker to the self binding).
          serviceBindings: { RPC: { name: "signpost", entrypoint: "SignpostRpc" } },
        },
      }),
    ],
    test: { setupFiles: ["./test/apply-migrations.ts"] },
  };
});
