/**
 * Genetic pixel-assignment optimizer, ported from Spu7Nix/obamify (MIT).
 *
 * Every source pixel is a particle that has to pick one destination cell on the
 * square grid. The cost of putting source pixel s at destination d is:
 *
 *   colorCost(s, d) = Σ (sourceChannel - targetChannel)² × importance(d)
 *   spaceCost(s, d) = ((dx² + dy²) × proximity)²
 *   cost            = colorCost + spaceCost
 *
 * Random pairwise swaps are proposed inside a shrinking neighborhood; every
 * swap that lowers the total cost is accepted. The neighborhood radius decays
 * from the whole image to 2 cells, so the arrangement goes from broad color
 * matching to fine local polishing.
 */
export interface GeneticOptions {
  /** RGBA pixels of the source at grid resolution. */
  source: Uint8Array;
  /** RGBA pixels of the target at grid resolution. */
  target: Uint8Array;
  /** Importance per destination cell (0..255). */
  weights: Uint8Array;
  side: number;
  proximity: number;
  seed?: number;
  /** Swap attempts per cell per generation (obamify uses 128, 16 is plenty). */
  swapsPerCell?: number;
  onGeneration?: (info: GenerationInfo) => void;
}

export interface GenerationInfo {
  gen: number;
  maxDist: number;
  swaps: number;
  /** 0..1 estimate for the progress bar. */
  progress: number;
  /** Current mapping: destination index → source pixel index. */
  assignments: Int32Array;
}

export interface GeneticResult {
  assignments: Uint32Array;
  gens: number;
  ms: number;
  finalSwaps: number;
}

const DEFAULT_SWAPS_PER_CELL = 16;

export function runGenetic(options: GeneticOptions): GeneticResult {
  const { side, source, target, weights, proximity } = options;
  const seed = (options.seed ?? 12345) | 0;
  const swapsPerCell = options.swapsPerCell ?? DEFAULT_SWAPS_PER_CELL;
  const n = side * side;

  const srcR = new Uint8Array(n);
  const srcG = new Uint8Array(n);
  const srcB = new Uint8Array(n);
  const tgtR = new Uint8Array(n);
  const tgtG = new Uint8Array(n);
  const tgtB = new Uint8Array(n);
  const w = new Uint8Array(n);
  const srcX = new Int16Array(n);
  const srcY = new Int16Array(n);
  const dstX = new Int16Array(n);
  const dstY = new Int16Array(n);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    srcR[i] = source[p];
    srcG[i] = source[p + 1];
    srcB[i] = source[p + 2];
    tgtR[i] = target[p];
    tgtG[i] = target[p + 1];
    tgtB[i] = target[p + 2];
    w[i] = weights[i];
    const x = i % side;
    const y = (i / side) | 0;
    srcX[i] = x;
    srcY[i] = y;
    dstX[i] = x;
    dstY[i] = y;
  }

  const prox2 = proximity * proximity;
  const srcAt = new Int32Array(n);
  const h = new Float64Array(n);

  const cost = (s: number, d: number): number => {
    const dr = srcR[s] - tgtR[d];
    const dg = srcG[s] - tgtG[d];
    const db = srcB[s] - tgtB[d];
    const color = dr * dr + dg * dg + db * db;
    const ax = srcX[s] - dstX[d];
    const ay = srcY[s] - dstY[d];
    const spatial = ax * ax + ay * ay;
    return color * w[d] + spatial * spatial * prox2;
  };

  for (let i = 0; i < n; i++) {
    srcAt[i] = i;
    h[i] = cost(i, i);
  }

  // Deterministic, fast xorshift32 PRNG (same sequence on every run).
  let rngState = seed || 0x9e3779b9;
  const rng = (): number => {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return (rngState >>> 0) / 4294967296;
  };

  const swapsPerGen = swapsPerCell * n;
  let maxDist = side;
  let gen = 0;
  let swapsMade = 0;
  const started = performance.now();

  for (;;) {
    swapsMade = 0;
    for (let iter = 0; iter < swapsPerGen; iter++) {
      const apos = (rng() * n) | 0;
      const ax = dstX[apos];
      const ay = dstY[apos];
      const minX = Math.max(0, ax - maxDist);
      const maxX = Math.min(side - 1, ax + maxDist);
      const minY = Math.max(0, ay - maxDist);
      const maxY = Math.min(side - 1, ay + maxDist);
      const bx = minX + ((rng() * (maxX - minX + 1)) | 0);
      const by = minY + ((rng() * (maxY - minY + 1)) | 0);
      const bpos = by * side + bx;
      if (apos === bpos) continue;

      const sa = srcAt[apos];
      const sb = srcAt[bpos];

      const aNew = cost(sb, apos);
      const bNew = cost(sa, bpos);
      if (h[apos] + h[bpos] - aNew - bNew > 0) {
        srcAt[apos] = sb;
        srcAt[bpos] = sa;
        h[apos] = aNew;
        h[bpos] = bNew;
        swapsMade++;
      }
    }

    gen++;
    if (options.onGeneration) {
      const progress = 1 - (maxDist - 2) / Math.max(1, side - 2);
      options.onGeneration({
        gen,
        maxDist,
        swaps: swapsMade,
        progress: Math.max(0, Math.min(1, progress)),
        assignments: srcAt,
      });
    }

    if (maxDist < 4 && swapsMade < 10) break;
    maxDist = Math.max(2, Math.floor(maxDist * 0.99));
    if (gen > 4000) break;
  }

  return {
    assignments: Uint32Array.from(srcAt),
    gens: gen,
    ms: performance.now() - started,
    finalSwaps: swapsMade,
  };
}
