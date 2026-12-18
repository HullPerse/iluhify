/**
 * Area-average (box) resampling. Every destination pixel is the exact area-weighted
 * average of the source pixels it covers, which gives clean, alias-free downscales.
 */
export function resampleRGBA(
  src: Uint8ClampedArray | Uint8Array,
  srcSize: number,
  dstSize: number,
): Uint8Array {
  const out = new Uint8Array(dstSize * dstSize * 4);
  const scale = srcSize / dstSize;
  const srcRgbStride = srcSize * 4;

  for (let dy = 0; dy < dstSize; dy++) {
    const y0 = dy * scale;
    const y1 = (dy + 1) * scale;
    const sy0 = Math.floor(y0);
    const sy1 = Math.min(srcSize, Math.ceil(y1));

    for (let dx = 0; dx < dstSize; dx++) {
      const x0 = dx * scale;
      const x1 = (dx + 1) * scale;
      const sx0 = Math.floor(x0);
      const sx1 = Math.min(srcSize, Math.ceil(x1));

      let r = 0;
      let g = 0;
      let b = 0;
      let area = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        if (wy <= 0) continue;
        const rowBase = sy * srcRgbStride;
        for (let sx = sx0; sx < sx1; sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
          if (wx <= 0) continue;
          const w = wx * wy;
          const p = rowBase + sx * 4;
          r += src[p] * w;
          g += src[p + 1] * w;
          b += src[p + 2] * w;
          area += w;
        }
      }

      const o = (dy * dstSize + dx) * 4;
      if (area > 0) {
        out[o] = Math.round(r / area);
        out[o + 1] = Math.round(g / area);
        out[o + 2] = Math.round(b / area);
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Area-average a single-channel map (weights) to the grid size. */
export function resampleWeights(
  src: Uint8Array,
  srcSize: number,
  dstSize: number,
): Uint8Array {
  const out = new Uint8Array(dstSize * dstSize);
  const scale = srcSize / dstSize;

  for (let dy = 0; dy < dstSize; dy++) {
    const y0 = dy * scale;
    const y1 = (dy + 1) * scale;
    const sy0 = Math.floor(y0);
    const sy1 = Math.min(srcSize, Math.ceil(y1));

    for (let dx = 0; dx < dstSize; dx++) {
      const x0 = dx * scale;
      const x1 = (dx + 1) * scale;
      const sx0 = Math.floor(x0);
      const sx1 = Math.min(srcSize, Math.ceil(x1));

      let sum = 0;
      let area = 0;

      for (let sy = sy0; sy < sy1; sy++) {
        const wy = Math.min(sy + 1, y1) - Math.max(sy, y0);
        if (wy <= 0) continue;
        const rowBase = sy * srcSize;
        for (let sx = sx0; sx < sx1; sx++) {
          const wx = Math.min(sx + 1, x1) - Math.max(sx, x0);
          if (wx <= 0) continue;
          const w = wx * wy;
          sum += src[rowBase + sx] * w;
          area += w;
        }
      }
      out[dy * dstSize + dx] = area > 0 ? Math.round(sum / area) : 0;
    }
  }
  return out;
}
