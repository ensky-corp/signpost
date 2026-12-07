#!/usr/bin/env node
/**
 * `pnpm media`: regenerates docs/assets/{links,link,campaigns,settings}.png and docs/assets/demo.gif.
 *
 * 1. capture.mjs   runs render.media.ts inside workerd: seeds a local D1, renders the admin pages and calls the MCP
 *                  `create_link` tool through the Worker.
 * 2. shots.mjs     screenshots the pages in Chromium.
 * 3. gif.mjs       renders the three scenes of the hero GIF frame by frame and encodes them.
 */
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { capture } from "./capture.mjs";
import { demoGif } from "./gif.mjs";
import { launchChromium, repoRoot } from "./lib.mjs";
import { screenshots } from "./shots.mjs";

const outDir = join(repoRoot, "docs", "assets");
const started = Date.now();
const step = (message) => console.log(`[media ${((Date.now() - started) / 1000).toFixed(1)}s] ${message}`);
const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;

await mkdir(outDir, { recursive: true });

step("seeding the demo data and rendering the pages in workerd");
const captured = await capture(repoRoot);

const browser = await launchChromium();
try {
  step("screenshots");
  for (const shot of await screenshots(browser, captured, outDir)) {
    step(`  ${shot.file.replace(`${repoRoot}/`, "")}  ${kb(shot.bytes)}`);
  }
  step("hero GIF (about 100 frames)");
  const gif = await demoGif(browser, captured, join(outDir, "demo.gif"));
  step(`  docs/assets/demo.gif  ${kb(gif.bytes)}, ${gif.frames} frames, ${gif.seconds.toFixed(1)} s`);
} finally {
  await browser.close();
}

// Fail loudly when an asset goes over the budget the README promises.
const budgets = { "links.png": 400, "link.png": 400, "campaigns.png": 400, "settings.png": 400, "demo.gif": 5120 };
for (const [name, limitKb] of Object.entries(budgets)) {
  const { size } = await stat(join(outDir, name));
  if (size > limitKb * 1024) throw new Error(`${name} is ${kb(size)}, over the ${limitKb} KB budget`);
}
step("done");
