import type { DetailSide } from '@/types';

export const SETTINGS_KEY = 'iluhify:settings:v1';
export const DEFAULT_SIDE: DetailSide = 128;
export const DEFAULT_LIKENESS = 70;
export const MAX_FILE_BYTES = 30 * 1024 * 1024;
export const FIXED_SEED = 12345;
export const DETAIL_OPTIONS: readonly DetailSide[] = [96, 128, 160];
export const DETAIL_SIDES: ReadonlySet<number> = new Set<number>(DETAIL_OPTIONS);
export const SPEEDS: readonly number[] = [0.5, 1, 2];
