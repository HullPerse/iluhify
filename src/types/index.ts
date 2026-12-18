export type DetailSide = 96 | 128 | 160;
export type Direction = 'forward' | 'reverse';
export type StageState =
  | 'idle'
  | 'computing'
  | 'playing'
  | 'paused'
  | 'settled'
  | 'error'
  | 'exporting';
export type StatusTone = 'info' | 'ok' | 'error';

export interface StatusState {
  message: string;
  tone: StatusTone;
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

interface ErrorMessage {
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
