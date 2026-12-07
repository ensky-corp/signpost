import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const require = createRequire(import.meta.url);

/** Embedded UI fonts (Overpass, the design's typeface) so screenshots look the same on every machine. */
const FONTS = [
  ["Overpass", 400, "@fontsource/overpass/files/overpass-latin-400-normal.woff2"],
  ["Overpass", 600, "@fontsource/overpass/files/overpass-latin-600-normal.woff2"],
  ["Overpass", 700, "@fontsource/overpass/files/overpass-latin-700-normal.woff2"],
  ["Overpass", 800, "@fontsource/overpass/files/overpass-latin-800-normal.woff2"],
  // The UI names "Overpass Mono" first; it is wider than the system monospace fonts real deployments fall back to,
  // so JetBrains Mono is registered under that name (same advance width as Menlo / SF Mono).
  ["Overpass Mono", 400, "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2"],
  ["Overpass Mono", 600, "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-600-normal.woff2"],
  ["Overpass Mono", 700, "@fontsource/jetbrains-mono/files/jetbrains-mono-latin-700-normal.woff2"],
];

let fontCss;
export async function fontFaceCss() {
  if (fontCss) return fontCss;
  const rules = [];
  for (const [family, weight, specifier] of FONTS) {
    const data = await readFile(require.resolve(specifier));
    rules.push(
      `@font-face{font-family:"${family}";font-weight:${weight};font-style:normal;font-display:block;src:url(data:font/woff2;base64,${data.toString("base64")}) format("woff2")}`,
    );
  }
  fontCss = rules.join("\n");
  return fontCss;
}

/**
 * The Worker's page with its stylesheet inlined (the Worker serves it from `/ui.css`) and the fonts embedded, so it
 * renders offline in any browser. The page's own script (copy button) stays untouched.
 */
export async function standalonePage(html, css) {
  const style = `<style>${await fontFaceCss()}\n${css}\n</style>`;
  return html.replace(/<link rel="stylesheet" href="\/ui\.css[^"]*">/, () => style);
}

/** Launches Chromium; explains how to install it when it is missing. */
export async function launchChromium() {
  const { chromium } = await import("playwright-core");
  try {
    return await chromium.launch();
  } catch (error) {
    throw new Error(
      `Could not start Chromium (${error.message.split("\n")[0]}). Install it once with: pnpm exec playwright-core install chromium`,
    );
  }
}
