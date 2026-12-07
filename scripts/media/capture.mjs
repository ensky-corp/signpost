import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Runs the workerd half (`render.media.ts`) and returns what it printed as `{ name: Buffer }`.
 * Each result is one line: `@@MEDIA <name> <base64>`.
 */
export function capture(repoRoot) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "pnpm",
      ["exec", "vitest", "run", "--config", "scripts/media/vitest.config.ts", "--silent=false", "--reporter=dot"],
      { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, CI: "1" } },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const results = {};
      for (const line of out.split("\n")) {
        const match = /^@@MEDIA (\S+) (\S+)$/.exec(line);
        if (match) results[match[1]] = Buffer.from(match[2], "base64");
      }
      if (code !== 0 || !results.mcp) {
        reject(new Error(`The render step failed (exit ${code}).\n${out.slice(-4000)}\n${err.slice(-2000)}`));
        return;
      }
      resolve(results);
    });
  });
}

/** Writes the captured results to a directory (for inspection and debugging). */
export async function saveCapture(results, dir) {
  await mkdir(dir, { recursive: true });
  for (const [name, data] of Object.entries(results)) {
    const file = name.includes(".") ? name : name.endsWith("mcp") ? `${name}.json` : `${name}.html`;
    await writeFile(join(dir, file), data);
  }
}
