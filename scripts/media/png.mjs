import { crc32, deflateSync } from "node:zlib";
import { buildPalette, indexPixels } from "./palette.mjs";

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

/** Row filter (0 none, 1 sub, 2 up) with the smallest sum of absolute values. */
function filterRows(indexed, width, height) {
  const raw = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = indexed.subarray(y * width, (y + 1) * width);
    const up = y > 0 ? indexed.subarray((y - 1) * width, y * width) : null;
    let best = { type: 0, cost: Number.POSITIVE_INFINITY };
    for (const type of [0, 1, 2]) {
      if (type === 2 && !up) continue;
      let cost = 0;
      for (let x = 0; x < width; x++) {
        const value = type === 0 ? row[x] : type === 1 ? row[x] - (x > 0 ? row[x - 1] : 0) : row[x] - up[x];
        const signed = ((value + 128) & 255) - 128;
        cost += Math.abs(signed);
      }
      if (cost < best.cost) best = { type, cost };
    }
    const base = y * (width + 1);
    raw[base] = best.type;
    for (let x = 0; x < width; x++) {
      const value = best.type === 0 ? row[x] : best.type === 1 ? row[x] - (x > 0 ? row[x - 1] : 0) : row[x] - up[x];
      raw[base + 1 + x] = value & 255;
    }
  }
  return raw;
}

/**
 * An 8-bit palette PNG (256 colours, no dithering) of an RGBA image. Interface screenshots are flat colours and text,
 * so this is visually the same and a fraction of the size of the 24-bit file.
 */
export function encodeIndexedPng(rgba, width, height) {
  const palette = buildPalette([rgba], 256);
  const indexed = indexPixels(rgba, palette);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 3; // colour type: palette
  const plte = Buffer.alloc(palette.length * 3);
  palette.forEach((color, i) => {
    plte.set(color, i * 3);
  });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("PLTE", plte),
    chunk("IDAT", deflateSync(filterRows(indexed, width, height), { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
