/// <reference lib="webworker" />
import { attemptSync } from '@hullperse/hp_utils/attempt';
import { SAMPLE_SIZE } from '@/config/engine.config';
import { runGenetic } from '@/lib/genetic';
import { resampleRGBA, resampleWeights } from '@/lib/resample';
import type { WorkerRequest, WorkerResponse } from '@/types';

declare const self: DedicatedWorkerGlobalScope;

const ctx = self;

ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  if (!req || req.type !== 'assign') return;

  const { jobId, side, proximity, seed } = req;
  const [, failure] = attemptSync(() => {
    const n = side * side;
    const source = resampleRGBA(req.source256, SAMPLE_SIZE, side);
    const target = resampleRGBA(req.target256, SAMPLE_SIZE, side);
    const weights = resampleWeights(req.weights256, SAMPLE_SIZE, side);

    // Colors stay attached to their source pixel seed throughout the morph.
    const colors = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      colors[i * 3] = source[i * 4];
      colors[i * 3 + 1] = source[i * 4 + 1];
      colors[i * 3 + 2] = source[i * 4 + 2];
    }

    const result = runGenetic({
      source,
      target,
      weights,
      side,
      proximity,
      seed,
      onGeneration({ gen, progress, assignments }) {
        // The main thread gets a progressively improving pixel preview.
        if (gen > 1 && gen % 2 !== 0) return;
        const pixels = new Uint8ClampedArray(n * 4);
        for (let d = 0; d < n; d++) {
          const s = assignments[d] * 4;
          const o = d * 4;
          pixels[o] = source[s];
          pixels[o + 1] = source[s + 1];
          pixels[o + 2] = source[s + 2];
          pixels[o + 3] = 255;
        }
        const message: WorkerResponse = { type: 'preview', jobId, side, progress, pixels };
        ctx.postMessage(message, [pixels.buffer]);
      },
    });

    const done: WorkerResponse = {
      type: 'done',
      jobId,
      side,
      proximity,
      assignments: result.assignments,
      colors,
      gens: result.gens,
      ms: result.ms,
    };
    ctx.postMessage(done, [result.assignments.buffer, colors.buffer]);
  });
  if (!failure) return;
  const message: WorkerResponse = { type: 'error', jobId, message: failure.message };
  ctx.postMessage(message);
};
