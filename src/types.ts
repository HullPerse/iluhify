export const SAMPLE_SIZE = 256;
export const RENDER_SIZE = 1024;

export type DetailSide = 96 | 128 | 160;
export type Direction = 'forward' | 'reverse';

export const DETAIL_OPTIONS: readonly DetailSide[] = [96, 128, 160];

/** UI likeness (0..100) → spatial weight passed to the genetic assignment. */
export function likenessToProximity(likeness: number): number {
  const distanceFromTarget = 1 - Math.max(0, Math.min(100, likeness)) / 100;
  return 21 * Math.pow(distanceFromTarget, 2.5);
}

export interface AssignRequest {
  type: 'assign';
  jobId: number;
  side: number;
  proximity: number;
  seed: number;
  /** RGBA, SAMPLE_SIZE × SAMPLE_SIZE, flattened on white. */
  source256: Uint8ClampedArray;
  /** RGBA, SAMPLE_SIZE × SAMPLE_SIZE. */
  target256: Uint8ClampedArray;
  /** Single channel, SAMPLE_SIZE × SAMPLE_SIZE. */
  weights256: Uint8Array;
}

export interface PreviewMessage {
  type: 'preview';
  jobId: number;
  side: number;
  progress: number;
  /** RGBA, side × side. */
  pixels: Uint8ClampedArray;
}

export interface DoneMessage {
  type: 'done';
  jobId: number;
  side: number;
  proximity: number;
  /** For every destination cell (row-major): which source pixel lands there. */
  assignments: Uint32Array;
  /** RGB colors of the source pixels at grid resolution, 3 bytes per seed. */
  colors: Uint8Array;
  gens: number;
  ms: number;
}

export interface ErrorMessage {
  type: 'error';
  jobId: number;
  message: string;
}

export type WorkerRequest = AssignRequest;
export type WorkerResponse = PreviewMessage | DoneMessage | ErrorMessage;

export interface MorphResult {
  jobId: number;
  side: number;
  proximity: number;
  assignments: Uint32Array;
  colors: Uint8Array;
  gens: number;
  ms: number;
}
