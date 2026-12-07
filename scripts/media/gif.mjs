import { writeFile } from "node:fs/promises";
import gifenc from "gifenc";
import pngjs from "pngjs";
import { standalonePage } from "./lib.mjs";
import { buildPalette } from "./palette.mjs";
import { adminPage, browserPage, H, TICK_MS, TL, terminalPage, terminalTimeline, W } from "./stage.mjs";

/** What the user types to the agent in scene 1. */
export const PROMPT =
  "Make a short link for https://example.com/spring-sale for our Threads post, with the spring-sale campaign";

const { applyPalette, GIFEncoder } = gifenc;
const { PNG } = pngjs;

const TRANSITION_STEPS = [0.25, 0.5, 0.75];
const TRANSPARENT = 255;

/** Steps one scene through time and returns its frames as `{ rgba, delay }` (identical neighbours merged). */
export async function captureScene(browser, html, duration) {
  const context = await browser.newContext({
    viewport: { width: W, height: H },
    deviceScaleFactor: 1,
    colorScheme: "light",
    locale: "en-US",
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  if (await page.evaluate(() => typeof window.__ready === "function")) await page.evaluate(() => window.__ready());
  const frames = [];
  for (let t = 0; t <= duration; t += TICK_MS) {
    await page.evaluate((ms) => window.__setT(ms), t);
    const png = PNG.sync.read(await page.screenshot({ type: "png" }));
    const last = frames[frames.length - 1];
    if (last?.rgba.equals(png.data)) last.delay += TICK_MS;
    else frames.push({ rgba: png.data, delay: TICK_MS });
  }
  await context.close();
  return frames;
}

/** Cross-fade frames between the last frame of one scene and the first of the next. */
function crossfade(from, to) {
  return TRANSITION_STEPS.map((alpha) => {
    const rgba = Buffer.alloc(from.length);
    for (let i = 0; i < from.length; i++) rgba[i] = Math.round(from[i] * (1 - alpha) + to[i] * alpha);
    return { rgba, delay: TICK_MS, full: true };
  });
}

/**
 * One 255-colour palette for a whole scene, so the same colour always gets the same index inside it (per-frame
 * palettes would leave faint seams between repainted and untouched areas).
 */
function scenePalette(frames) {
  const palette = buildPalette(
    frames.map((frame) => frame.rgba),
    255,
  );
  while (palette.length < 255) palette.push([0, 0, 0]);
  palette.push([0, 0, 0]);
  return palette;
}

/**
 * Encodes frames as a GIF. A frame with `full` repaints every pixel; any other frame stores only the pixels that
 * changed since the previous frame (the rest is transparent and keeps the previous picture).
 */
function encode(frames) {
  const gif = GIFEncoder();
  let previous = null;
  for (const frame of frames) {
    const { rgba, delay } = frame;
    const palette = frame.palette ?? scenePalette([frame]);
    const changed = [];
    for (let i = 0; i < W * H; i++) {
      const o = i * 4;
      if (
        frame.full ||
        previous === null ||
        rgba[o] !== previous[o] ||
        rgba[o + 1] !== previous[o + 1] ||
        rgba[o + 2] !== previous[o + 2]
      ) {
        changed.push(i);
      }
    }
    const packed = new Uint8Array(changed.length * 4);
    changed.forEach((pixel, j) => {
      packed.set(rgba.subarray(pixel * 4, pixel * 4 + 4), j * 4);
    });
    const mapped = applyPalette(packed, palette.slice(0, 255), "rgb565");
    const indexed = new Uint8Array(W * H).fill(TRANSPARENT);
    changed.forEach((pixel, j) => {
      indexed[pixel] = mapped[j];
    });
    gif.writeFrame(indexed, W, H, { palette, delay, transparent: true, transparentIndex: TRANSPARENT, dispose: 1 });
    previous = rgba;
  }
  gif.finish();
  return gif.bytes();
}

/** Builds docs/assets/demo.gif from the captured MCP call and the captured link page. */
export async function demoGif(browser, captured, outFile) {
  const mcp = JSON.parse(captured.mcp.toString("utf8"));
  const result = mcp.response.result.structuredContent;
  const args = mcp.request.params.arguments;
  const css = captured["ui.css"].toString("utf8");

  const terminalTl = terminalTimeline(PROMPT.length);
  const scenes = [
    [await terminalPage({ prompt: PROMPT, args, result, tl: terminalTl }), TL.terminal.duration],
    [
      await browserPage({ shortUrl: result.link.short_url, finalUrl: result.link.final_url, tl: TL.browser }),
      TL.browser.duration,
    ],
    [
      await adminPage({ pageHtml: await standalonePage(captured["page-link"].toString("utf8"), css), tl: TL.admin }),
      TL.admin.duration,
    ],
  ];
  const frames = [];
  for (const [html, duration] of scenes) {
    const scene = await captureScene(browser, html, duration);
    const palette = scenePalette(scene);
    scene.forEach((frame) => {
      frame.palette = palette;
    });
    // The first frame of a scene repaints everything (it follows a cross-fade with its own colours).
    scene[0].full = true;
    const last = frames[frames.length - 1];
    if (last) frames.push(...crossfade(last.rgba, scene[0].rgba));
    frames.push(...scene);
  }
  const bytes = encode(frames);
  await writeFile(outFile, bytes);
  const seconds = frames.reduce((n, frame) => n + frame.delay, 0) / 1000;
  return { file: outFile, bytes: bytes.length, frames: frames.length, seconds };
}
