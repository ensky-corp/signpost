import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import pngjs from "pngjs";
import { standalonePage } from "./lib.mjs";
import { encodeIndexedPng } from "./png.mjs";

const { PNG } = pngjs;

const WIDTH = 1280;
const SCALE = 2;

/** Desktop screenshot of one admin page, cropped below the last panel. */
async function shoot(browser, html, file, hide = []) {
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: 900 },
    deviceScaleFactor: SCALE,
    colorScheme: "light",
    locale: "en-US",
    timezoneId: "UTC",
  });
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  // Presentation only: use the full 1280 px (the app caps its column at 1120 px, which makes the wide tables scroll).
  await page.addStyleTag({ content: ".top .in,main{max-width:1240px!important}" });
  if (hide.length > 0) await page.addStyleTag({ content: `${hide.join(",")}{display:none!important}` });
  // Crop to the bottom of the content plus the page's own padding: no empty tail.
  const height = await page.evaluate(() => {
    const main = document.querySelector("main");
    const last = main?.lastElementChild ?? main;
    return Math.ceil((last?.getBoundingClientRect().bottom ?? 900) + window.scrollY) + 28;
  });
  const shot = PNG.sync.read(
    await page.screenshot({ clip: { x: 0, y: 0, width: WIDTH, height }, fullPage: true, type: "png" }),
  );
  const png = encodeIndexedPng(shot.data, shot.width, shot.height);
  await writeFile(file, png);
  await context.close();
  return { file, bytes: png.length, height };
}

/** Writes links.png, link.png, campaigns.png and settings.png into `outDir`. */
export async function screenshots(browser, captured, outDir) {
  await mkdir(outDir, { recursive: true });
  const css = captured["ui.css"].toString("utf8");
  const targets = [
    // The links page always renders the "New short link" form above the list; it is left out of the shot.
    ["links.png", "page-links", ["#create"]],
    ["link.png", "page-link", []],
    ["campaigns.png", "page-campaigns", []],
    ["settings.png", "page-settings", []],
  ];
  const done = [];
  for (const [name, key, hide] of targets) {
    const html = await standalonePage(captured[key].toString("utf8"), css);
    done.push(await shoot(browser, html, join(outDir, name), hide));
  }
  return done;
}
