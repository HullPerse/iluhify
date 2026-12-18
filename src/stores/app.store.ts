import { createSignalStore } from '@hullperse/hp_utils/signal';
import { DEFAULT_LIKENESS, DEFAULT_SIDE } from '@/config/app.config';
import type { DetailSide, Direction, StageState, StatusState } from '@/types';

const store = createSignalStore();

const state = store.atom<StageState>('state', 'idle');
const side = store.atom<DetailSide>('side', DEFAULT_SIDE);
const likeness = store.atom<number>('likeness', DEFAULT_LIKENESS);
const speed = store.atom<number>('speed', 1);
const direction = store.atom<Direction>('direction', 'forward');
const progress = store.atom<number>('progress', 0);
const morphStatus = store.atom<string>('morphStatus', 'Файл не выбран');
const status = store.atom<StatusState>('status', { message: 'Готово', tone: 'info' });
const hasResult = store.atom<boolean>('hasResult', false);
const sourceReady = store.atom<boolean>('sourceReady', false);

const busy = store.derive<boolean>([state], () => {
  const current = state.get();

  return current === 'computing' || current === 'exporting';
});
const exporting = store.derive<boolean>([state], () => state.get() === 'exporting');

export const appStore = {
  store,
  state,
  side,
  likeness,
  speed,
  direction,
  progress,
  morphStatus,
  status,
  hasResult,
  sourceReady,
  busy,
  exporting,
};
