import gifenc from "gifenc";

const { quantize } = gifenc;

/**
 * A palette of at most `size` colours for the given RGBA buffers: the most common colours (backgrounds, panels, text)
 * are kept exactly, the rest is quantised. Sampling every `stride`-th pixel keeps big images fast.
 */
export function buildPalette(buffers, size, { exact = 24, stride = 7 } = {}) {
  const counts = new Map();
  for (const rgba of buffers) {
    for (let i = 0; i < rgba.length / 4; i += stride) {
      const key = (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const exactKeys = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, exact)
    .map(([key]) => key);
  const kept = new Set(exactKeys);
  const rest = [];
  for (const [key, n] of counts) {
    if (kept.has(key)) continue;
    for (let j = 0; j < Math.min(n, 64); j++) rest.push((key >> 16) & 255, (key >> 8) & 255, key & 255, 255);
  }
  const palette = exactKeys.map((key) => [(key >> 16) & 255, (key >> 8) & 255, key & 255]);
  if (rest.length > 0) palette.push(...quantize(Uint8Array.from(rest), size - palette.length, { format: "rgb565" }));
  return palette;
}

/** Index of the nearest palette colour for every pixel (exact 24-bit colours are cached). */
export function indexPixels(rgba, palette) {
  const out = new Uint8Array(rgba.length / 4);
  const cache = new Map();
  for (let i = 0; i < out.length; i++) {
    const r = rgba[i * 4];
    const g = rgba[i * 4 + 1];
    const b = rgba[i * 4 + 2];
    const key = (r << 16) | (g << 8) | b;
    let index = cache.get(key);
    if (index === undefined) {
      let best = Number.POSITIVE_INFINITY;
      index = 0;
      for (let p = 0; p < palette.length; p++) {
        const dr = r - palette[p][0];
        const dg = g - palette[p][1];
        const db = b - palette[p][2];
        const distance = dr * dr * 2 + dg * dg * 4 + db * db * 3;
        if (distance < best) {
          best = distance;
          index = p;
          if (distance === 0) break;
        }
      }
      cache.set(key, index);
    }
    out[i] = index;
  }
  return out;
}
