import { attempt } from '@hullperse/hp_utils/attempt';
import targetUrl from '@/assets/target.webp';
import { SAMPLE_SIZE } from '@/config/engine.config';
import { centerSquareSample, loadImageFromUrl } from '@/lib/image';

/** The one and only target: a square crop of Ilya's photo. */
export const TARGET_URL: string = targetUrl;

/**
 * Importance map for the target portrait. Follows the idea of obamify's
 * weights map: the face gets the highest priority so the likeness survives,
 * while hair, hand, T-shirt and background still take part in the morph.
 */
function buildTargetWeights(size = SAMPLE_SIZE): Uint8Array {
  const weights = new Uint8Array(size * size);
  const fx = 0.555;
  const fy = 0.34;
  const frx = 0.205;
  const fry = 0.31;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const dist = Math.hypot((u - fx) / frx, (v - fy) / fry);
      const t = Math.max(0, Math.min(1, (1.08 - dist) / 0.36));
      const face = t * t * (3 - 2 * t);
      weights[y * size + x] = Math.round(Math.min(255, 80 + 175 * face));
    }
  }

  return weights;
}

export interface TargetSample {
  target256: Uint8ClampedArray;
  weights256: Uint8Array;
}

let targetPromise: Promise<TargetSample> | null = null;

/** Loads the target once and prepares the 256×256 pixels + importance map. */
export function loadTargetSample(): Promise<TargetSample> {
  if (!targetPromise) {
    targetPromise = (async () => {
      const img = await loadImageFromUrl(TARGET_URL);
      if (img.naturalWidth === 0) {
        // WebP decode can finish before naturalWidth updates on a few old engines.
        await attempt(img.decode());
      }
      const sample = centerSquareSample(img, img.naturalWidth || 1024, img.naturalHeight || 1024);

      return {
        target256: new Uint8ClampedArray(sample.data),
        weights256: buildTargetWeights(SAMPLE_SIZE),
      };
    })();
  }

  return targetPromise;
}
