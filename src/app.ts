import { CropModal, type CropResult, type CropSource, type CropView } from './crop/CropModal';
import { canvasToBlob, GifWriter, triggerDownload } from './export/exporters';
import { decodeImageFile, type DecodedImage } from './lib/image';
import { resampleRGBA } from './lib/resample';
import { VoronoiRenderer } from './render/VoronoiRenderer';
import { MorphSim } from './sim/MorphSim';
import { loadTargetSample, TARGET_URL, type TargetSample } from './target';
import {
  DETAIL_OPTIONS,
  likenessToProximity,
  SAMPLE_SIZE,
  type AssignRequest,
  type DetailSide,
  type Direction,
  type DoneMessage,
  type MorphResult,
  type PreviewMessage,
  type WorkerRequest,
  type WorkerResponse,
} from './types';

const SETTINGS_KEY = 'iluhify:settings:v1';
const DEFAULT_SIDE: DetailSide = 128;
const DEFAULT_LIKENESS = 70;
const MAX_FILE_BYTES = 30 * 1024 * 1024;
const FIXED_SEED = 12345;

const GIF_SIZE = 448;
const GIF_FPS = 20;
const GIF_DELAY_MS = Math.round(1000 / GIF_FPS);
const GIF_STEPS_PER_FRAME = 3;
const GIF_DST_FORCE = 0.56;
const GIF_MAX_FRAMES = 170;
const GIF_ESTIMATED_FRAMES = 112;

const SPEEDS = [0.5, 1, 2] as const;

type StageState = 'idle' | 'computing' | 'playing' | 'paused' | 'settled' | 'error' | 'exporting';
type StatusTone = 'info' | 'ok' | 'error';

interface CurrentSource {
  name: string;
  image: CanvasImageSource;
  width: number;
  height: number;
  release: (() => void) | null;
  crop: CropView | null;
  data256: Uint8ClampedArray | null;
  thumbUrl: string | null;
}

interface PendingUpload {
  name: string;
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatCount(n: number): string {
  return new Intl.NumberFormat('ru-RU').format(n);
}

function isDetailSide(value: unknown): value is DetailSide {
  return typeof value === 'number' && (DETAIL_OPTIONS as readonly number[]).includes(value);
}

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

export class IluhifyApp {
  private readonly stage = this.$<HTMLElement>('stage');
  private readonly morphCanvas = this.$<HTMLCanvasElement>('morphCanvas');
  private readonly computeCanvas = this.$<HTMLCanvasElement>('computeCanvas');
  private readonly computeCtx: CanvasRenderingContext2D;
  private readonly computeHud = this.$<HTMLElement>('computeHud');
  private readonly computeHudText = this.$<HTMLElement>('computeHudText');
  private readonly computeHudPct = this.$<HTMLElement>('computeHudPct');
  private readonly exportOverlay = this.$<HTMLElement>('exportOverlay');
  private readonly exportFill = this.$<HTMLElement>('exportFill');
  private readonly exportPct = this.$<HTMLElement>('exportPct');
  private readonly exportTitle = this.$<HTMLElement>('exportTitle');
  private readonly exportSub = this.$<HTMLElement>('exportSub');
  private readonly stageError = this.$<HTMLElement>('stageError');
  private readonly stageErrorText = this.$<HTMLElement>('stageErrorText');
  private readonly stageRetryBtn = this.$<HTMLButtonElement>('stageRetryBtn');
  private readonly stageBadge = this.$<HTMLElement>('stageBadge');
  private readonly stageMeta = this.$<HTMLElement>('stageMeta');
  private readonly pairSource = this.$<HTMLImageElement>('pairSource');
  private readonly targetThumb = this.$<HTMLImageElement>('targetThumb');
  private readonly sourceThumbWrap = this.$<HTMLElement>('sourceThumbWrap');
  private readonly sourceLabel = this.$<HTMLElement>('sourceLabel');
  private readonly sourceHint = this.$<HTMLElement>('sourceHint');
  private readonly settingsCard = this.$<HTMLElement>('settingsCard');
  private readonly detailSeg = this.$<HTMLElement>('detailSeg');
  private readonly detailValue = this.$<HTMLElement>('detailValue');
  private readonly likenessSlider = this.$<HTMLInputElement>('likenessSlider');
  private readonly likenessOutput = this.$<HTMLOutputElement>('likenessOutput');
  private readonly resetSettingsBtn = this.$<HTMLButtonElement>('resetSettingsBtn');
  private readonly uploadBtn = this.$<HTMLButtonElement>('uploadBtn');
  private readonly fileInput = this.$<HTMLInputElement>('fileInput');
  private readonly replayBtn = this.$<HTMLButtonElement>('replayBtn');
  private readonly pauseBtn = this.$<HTMLButtonElement>('pauseBtn');
  private readonly pauseIconUse = this.$<SVGUseElement>('pauseIconUse');
  private readonly pauseBtnLabel = this.$<HTMLElement>('pauseBtnLabel');
  private readonly reverseBtn = this.$<HTMLButtonElement>('reverseBtn');
  private readonly reverseLabel = this.$<HTMLElement>('reverseLabel');
  private readonly speedBtn = this.$<HTMLButtonElement>('speedBtn');
  private readonly progressFill = this.$<HTMLElement>('progressFill');
  private readonly progressPct = this.$<HTMLElement>('progressPct');
  private readonly progressTrack = this.$<HTMLElement>('progressTrack');
  private readonly morphStatus = this.$<HTMLElement>('morphStatus');
  private readonly pngBtn = this.$<HTMLButtonElement>('pngBtn');
  private readonly gifBtn = this.$<HTMLButtonElement>('gifBtn');
  private readonly editCropBtn = this.$<HTMLButtonElement>('editCropBtn');
  private readonly statusMessage = this.$<HTMLElement>('statusMessage');
  private readonly cropModal: CropModal;

  private state: StageState = 'idle';
  private side: DetailSide = DEFAULT_SIDE;
  private likeness = DEFAULT_LIKENESS;
  private speed: (typeof SPEEDS)[number] = 1;
  private direction: Direction = 'forward';

  private targetSample: TargetSample | null = null;
  private current: CurrentSource | null = null;
  private pendingUpload: PendingUpload | null = null;

  private renderer: VoronoiRenderer | null = null;
  private rendererFatal = false;
  private result: MorphResult | null = null;
  private sim: MorphSim | null = null;

  private worker: Worker | null = null;
  private workerBusy = false;
  private jobCounter = 0;
  private activeJobId = 0;

  private rafId = 0;
  private lastTimestamp = 0;
  private accumulator = 0;
  private likenessTimer = 0;
  private dragDepth = 0;
  private exporting = false;
  private pngBusy = false;

  constructor() {
    const ctx = this.computeCanvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D недоступен');
    this.computeCtx = ctx;

    this.cropModal = new CropModal(this.$<HTMLElement>('cropModal'), {
      onConfirm: (result) => this.handleCropConfirm(result),
      onCancel: () => this.handleCropCancel(),
    });

    this.loadSettings();
    this.bindUi();
    this.applySettingsUi();
  }

  private $<T extends Element>(id: string): T {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Не найден элемент #${id}`);
    return el as unknown as T;
  }

  async init(): Promise<void> {
    this.targetThumb.src = TARGET_URL;
    try {
      this.renderer = new VoronoiRenderer(this.morphCanvas);
    } catch (error) {
      console.error('[iluhify] renderer init failed', error);
      this.rendererFatal = true;
      this.showError('WebGL2 недоступен в этом браузере. Откройте iluhify в свежем Chrome, Firefox или Safari.', false);
      return;
    }

    try {
      this.targetSample = await loadTargetSample();
    } catch (error) {
      console.error('[iluhify] target load failed', error);
      this.showError('Не удалось загрузить цель. Обновите страницу.', false);
      return;
    }

    this.stage.classList.add('is-empty');
    this.morphStatus.textContent = 'Файл не выбран';
    this.setProgress(0, 'Файл не выбран');
    this.setStatus('Готово');
    this.syncUi();
  }

  // Settings ------------------------------------------------------------------

  private loadSettings(): void {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { side?: unknown; likeness?: unknown };
      if (isDetailSide(parsed.side)) this.side = parsed.side;
      if (typeof parsed.likeness === 'number' && Number.isFinite(parsed.likeness)) {
        this.likeness = clamp(Math.round(parsed.likeness), 0, 100);
      }
    } catch {
      // localStorage may be unavailable.
    }
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify({ side: this.side, likeness: this.likeness }));
    } catch {
      // ignore
    }
  }

  private applySettingsUi(): void {
    for (const btn of this.detailSeg.querySelectorAll<HTMLButtonElement>('button[data-side]')) {
      const active = Number(btn.dataset.side) === this.side;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', String(active));
      btn.tabIndex = active ? 0 : -1;
    }
    const count = this.side * this.side;
    this.detailValue.textContent = `частиц: ${formatCount(count)}`;
    this.stageMeta.textContent = `сетка ${this.side} × ${this.side}`;
    this.likenessSlider.value = String(this.likeness);
    this.likenessOutput.textContent = `${this.likeness}%`;
  }

  private setSide(side: DetailSide): void {
    if (side === this.side || this.exporting) return;
    this.side = side;
    this.saveSettings();
    this.applySettingsUi();
    if (this.current?.data256) void this.startJob();
    else this.setStatus(`${side} × ${side}`);
  }

  private previewLikeness(value: number): void {
    this.likeness = clamp(Math.round(value), 0, 100);
    this.likenessOutput.textContent = `${this.likeness}%`;
  }

  private commitLikeness(): void {
    window.clearTimeout(this.likenessTimer);
    this.likenessTimer = window.setTimeout(() => {
      if (this.exporting) return;
      this.saveSettings();
      if (this.current?.data256) void this.startJob();
      else this.setStatus(`Сходство: ${this.likeness}%`);
    }, 260);
  }

  private resetSettings(): void {
    if (this.exporting) return;
    window.clearTimeout(this.likenessTimer);
    this.side = DEFAULT_SIDE;
    this.likeness = DEFAULT_LIKENESS;
    this.saveSettings();
    this.applySettingsUi();
    if (this.current?.data256) void this.startJob();
    else this.setStatus('Параметры сброшены');
  }

  // Events --------------------------------------------------------------------

  private bindUi(): void {
    this.uploadBtn.addEventListener('click', () => this.requestUpload());
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) void this.handleFile(file);
    });

    this.detailSeg.addEventListener('click', (event) => {
      const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('button[data-side]');
      if (!btn) return;
      const side = Number(btn.dataset.side);
      if (isDetailSide(side)) this.setSide(side);
    });
    this.detailSeg.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const index = DETAIL_OPTIONS.indexOf(this.side);
      const next = DETAIL_OPTIONS[(index + (event.key === 'ArrowRight' ? 1 : DETAIL_OPTIONS.length - 1)) % DETAIL_OPTIONS.length];
      const btn = this.detailSeg.querySelector<HTMLButtonElement>(`button[data-side="${next}"]`);
      btn?.focus();
      this.setSide(next);
    });

    this.likenessSlider.addEventListener('input', () => this.previewLikeness(Number(this.likenessSlider.value)));
    this.likenessSlider.addEventListener('change', () => this.commitLikeness());
    this.resetSettingsBtn.addEventListener('click', () => this.resetSettings());

    this.replayBtn.addEventListener('click', () => this.replay());
    this.pauseBtn.addEventListener('click', () => this.togglePause());
    this.reverseBtn.addEventListener('click', () => this.toggleReverse());
    this.speedBtn.addEventListener('click', () => this.cycleSpeed());
    this.pngBtn.addEventListener('click', () => void this.exportPng());
    this.gifBtn.addEventListener('click', () => void this.exportGif());
    this.editCropBtn.addEventListener('click', () => this.openCropForCurrent());
    this.stageRetryBtn.addEventListener('click', () => {
      if (!this.rendererFatal) void this.startJob();
    });

    window.addEventListener('dragenter', (event) => {
      if (!this.hasFiles(event)) return;
      event.preventDefault();
      this.dragDepth++;
      if (!this.exporting) this.stage.classList.add('is-dragover');
    });
    window.addEventListener('dragover', (event) => {
      if (!this.hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    });
    window.addEventListener('dragleave', (event) => {
      if (!this.hasFiles(event)) return;
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) this.stage.classList.remove('is-dragover');
    });
    window.addEventListener('drop', (event) => {
      if (!this.hasFiles(event)) return;
      event.preventDefault();
      this.dragDepth = 0;
      this.stage.classList.remove('is-dragover');
      const file = event.dataTransfer?.files?.[0];
      if (file) void this.handleFile(file);
    });

    window.addEventListener('beforeunload', () => {
      this.worker?.terminate();
    });
  }

  private hasFiles(event: DragEvent): boolean {
    const types = event.dataTransfer?.types;
    if (!types) return false;
    for (let i = 0; i < types.length; i++) if (types[i] === 'Files') return true;
    return false;
  }

  // Source loading and cropping -----------------------------------------------

  private requestUpload(): void {
    if (this.exporting) return;
    this.fileInput.click();
  }

  private async handleFile(file: File): Promise<void> {
    if (this.exporting) {
      this.setStatus('Дождитесь окончания сохранения GIF', 'error');
      return;
    }
    if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name)) {
      this.setStatus('Неподдерживаемый тип файла. Нужен JPG, PNG, WebP или GIF.', 'error');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      this.setStatus('Файл больше 30 МБ. Выберите изображение поменьше.', 'error');
      return;
    }

    let decoded: DecodedImage;
    try {
      decoded = await decodeImageFile(file);
    } catch (error) {
      console.error('[iluhify] decode failed', error);
      this.setStatus('Не удалось открыть изображение. Попробуйте JPG, PNG или WebP.', 'error');
      return;
    }

    this.pendingUpload?.release();
    this.pendingUpload = {
      name: file.name || 'изображение',
      source: decoded.source,
      width: decoded.width,
      height: decoded.height,
      release: decoded.release,
    };
    const cropSource: CropSource = {
      source: decoded.source,
      width: decoded.width,
      height: decoded.height,
      label: file.name || 'изображение',
    };
    this.cropModal.open(cropSource, null);
  }

  private replaceCurrent(next: CurrentSource): void {
    const prev = this.current;
    this.current = next;
    if (prev?.release && prev.release !== next.release) prev.release();
    this.updateSourceUi();
  }

  private applyCropResult(cur: CurrentSource, result: CropResult): void {
    cur.data256 = new Uint8ClampedArray(result.imageData.data);
    cur.thumbUrl = result.thumbUrl;
    cur.crop = result.view;
    if (this.current === cur) this.updateSourceUi();
  }

  private updateSourceUi(): void {
    const cur = this.current;
    if (!cur || !cur.thumbUrl || !cur.data256) {
      this.pairSource.hidden = true;
      this.pairSource.removeAttribute('src');
      this.sourceThumbWrap.classList.add('is-empty');
      this.sourceLabel.textContent = 'Файл не выбран';
      this.sourceLabel.removeAttribute('title');
      this.sourceHint.textContent = '';
      this.editCropBtn.disabled = true;
      return;
    }
    if (this.pairSource.getAttribute('src') !== cur.thumbUrl) this.pairSource.src = cur.thumbUrl;
    this.pairSource.hidden = false;
    this.sourceThumbWrap.classList.remove('is-empty');
    this.sourceLabel.textContent = cur.name;
    this.sourceLabel.title = cur.name;
    this.sourceHint.textContent = `${cur.width} × ${cur.height} px`;
    this.editCropBtn.disabled = this.exporting || this.state === 'computing';
  }

  private openCropForCurrent(): void {
    const cur = this.current;
    if (!cur || !cur.data256 || this.exporting || this.state === 'computing') return;
    const source: CropSource = {
      source: cur.image,
      width: cur.width,
      height: cur.height,
      label: cur.name,
    };
    this.cropModal.open(source, cur.crop);
  }

  private handleCropConfirm(result: CropResult): void {
    if (this.pendingUpload) {
      const pending = this.pendingUpload;
      this.pendingUpload = null;
      this.replaceCurrent({
        name: pending.name,
        image: pending.source,
        width: pending.width,
        height: pending.height,
        release: pending.release,
        crop: null,
        data256: null,
        thumbUrl: null,
      });
      if (this.current) this.applyCropResult(this.current, result);
      void this.startJob();
    } else if (this.current) {
      this.applyCropResult(this.current, result);
      void this.startJob();
    }
  }

  private handleCropCancel(): void {
    if (this.pendingUpload) {
      this.pendingUpload.release();
      this.pendingUpload = null;
      this.setStatus('Выбор файла отменён');
    }
  }

  // Assignment worker ---------------------------------------------------------

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./worker/assign.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => this.onWorkerMessage(event.data);
    worker.onerror = (event) => {
      console.error('[iluhify] worker error', event.message);
      this.workerBusy = false;
      this.worker?.terminate();
      this.worker = null;
      if (this.state === 'computing') {
        this.showError('Не удалось запустить расчёт. Попробуйте ещё раз.', true);
      }
    };
    this.worker = worker;
    return worker;
  }

  private restartWorker(): void {
    this.worker?.terminate();
    this.worker = null;
    this.workerBusy = false;
  }

  private async startJob(): Promise<void> {
    const source = this.current?.data256;
    const target = this.targetSample;
    const renderer = this.renderer;
    if (!source || !target || !renderer || this.rendererFatal) return;

    window.clearTimeout(this.likenessTimer);
    this.cancelRaf();
    this.activeJobId = ++this.jobCounter;
    const jobId = this.activeJobId;
    this.result = null;
    this.sim = null;
    this.direction = 'forward';
    this.accumulator = 0;
    this.lastTimestamp = 0;

    if (this.workerBusy) this.restartWorker();
    const worker = this.ensureWorker();

    this.state = 'computing';
    this.exporting = false;
    this.stage.classList.remove('is-empty');
    this.stageError.hidden = true;
    this.exportOverlay.hidden = true;

    const side = this.side;
    this.drawComputePreview(resampleRGBA(source, SAMPLE_SIZE, side), side);
    this.computeCanvas.hidden = false;
    this.computeHud.hidden = false;
    this.computeHudText.textContent = 'Подбор пикселей';
    this.computeHudPct.textContent = '0%';
    this.setProgress(0, this.statusText());
    this.setStatus('Подбор пикселей…');
    this.syncUi();

    const request: AssignRequest = {
      type: 'assign',
      jobId,
      side,
      proximity: likenessToProximity(this.likeness),
      seed: FIXED_SEED,
      source256: new Uint8ClampedArray(source),
      target256: new Uint8ClampedArray(target.target256),
      weights256: new Uint8Array(target.weights256),
    };
    const message: WorkerRequest = request;
    this.workerBusy = true;
    worker.postMessage(message);
  }

  private onWorkerMessage(message: WorkerResponse): void {
    if (message.jobId !== this.activeJobId) return;
    if (message.type === 'preview') {
      this.onPreview(message);
    } else if (message.type === 'done') {
      this.workerBusy = false;
      this.onJobDone(message);
    } else if (message.type === 'error') {
      this.workerBusy = false;
      console.error('[iluhify] worker task failed:', message.message);
      this.showError('Не удалось переставить пиксели. Попробуйте ещё раз.', true);
    }
  }

  private onPreview(message: PreviewMessage): void {
    if (this.state !== 'computing' || message.side !== this.side) return;
    this.drawComputePreview(message.pixels, message.side);
    const p = clamp(message.progress, 0, 1);
    this.computeHudPct.textContent = `${Math.round(p * 100)}%`;
    this.setProgress(p, this.statusText());
  }

  private drawComputePreview(pixels: Uint8Array | Uint8ClampedArray, side: number): void {
    if (this.computeCanvas.width !== side || this.computeCanvas.height !== side) {
      this.computeCanvas.width = side;
      this.computeCanvas.height = side;
    }
    const copy = new Uint8ClampedArray(side * side * 4);
    copy.set(pixels);
    this.computeCtx.putImageData(new ImageData(copy, side, side), 0, 0);
  }

  private onJobDone(message: DoneMessage): void {
    if (message.jobId !== this.activeJobId) return;
    const renderer = this.renderer;
    if (!renderer) return;

    this.computeCanvas.hidden = true;
    this.computeHud.hidden = true;

    this.result = {
      jobId: message.jobId,
      side: message.side,
      proximity: message.proximity,
      assignments: message.assignments,
      colors: message.colors,
      gens: message.gens,
      ms: message.ms,
    };
    this.side = message.side as DetailSide;
    renderer.setData(message.side, message.colors);
    this.sim = new MorphSim({ side: message.side, assignments: message.assignments });
    this.direction = 'forward';

    const seconds = (message.ms / 1000).toFixed(1).replace('.', ',');
    this.setStatus(`Расчёт: ${seconds} с`, 'ok');

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion) {
      this.sim.snapToTarget();
      renderer.updateSeeds(this.sim.posX, this.sim.posY);
      renderer.render();
      this.state = 'settled';
      this.setProgress(1, this.statusText());
      this.syncUi();
    } else {
      this.startPlayback('forward');
    }
  }

  private showError(text: string, retryable: boolean): void {
    this.cancelRaf();
    this.state = 'error';
    this.exporting = false;
    this.computeCanvas.hidden = true;
    this.computeHud.hidden = true;
    this.exportOverlay.hidden = true;
    this.stage.classList.remove('is-empty');
    this.stageError.hidden = false;
    this.stageErrorText.textContent = text;
    this.stageRetryBtn.hidden = !retryable;
    this.setProgress(0, this.statusText());
    this.setStatus(text, 'error');
    this.syncUi();
  }

  // Playback ------------------------------------------------------------------

  private cancelRaf(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private startPlayback(direction: Direction): void {
    const sim = this.sim;
    const renderer = this.renderer;
    if (!sim || !renderer || this.exporting) return;
    if (this.state === 'idle' || this.state === 'error' || this.state === 'exporting') return;

    this.cancelRaf();
    this.direction = direction;
    sim.reset(direction);
    this.accumulator = 0;
    this.lastTimestamp = 0;
    this.state = 'playing';

    renderer.updateSeeds(sim.posX, sim.posY);
    renderer.render();
    this.setProgress(0, this.statusText());
    this.syncUi();
    this.rafId = requestAnimationFrame(this.onFrame);
  }

  private replay(): void {
    if (!this.sim) return;
    this.startPlayback(this.direction);
  }

  private togglePause(): void {
    if (!this.sim) return;
    if (this.state === 'playing') {
      this.cancelRaf();
      this.state = 'paused';
      this.morphStatus.textContent = this.statusText();
      this.syncUi();
    } else if (this.state === 'paused') {
      this.state = 'playing';
      this.lastTimestamp = 0;
      this.morphStatus.textContent = this.statusText();
      this.syncUi();
      this.rafId = requestAnimationFrame(this.onFrame);
    }
  }

  private toggleReverse(): void {
    if (!this.sim || this.exporting) return;
    this.startPlayback(this.direction === 'forward' ? 'reverse' : 'forward');
  }

  private cycleSpeed(): void {
    if (this.exporting) return;
    const index = SPEEDS.indexOf(this.speed);
    this.speed = SPEEDS[(index + 1) % SPEEDS.length];
    const label = `${this.speed}×`.replace('.', ',');
    this.speedBtn.textContent = `Скорость: ${label}`;
    this.speedBtn.title = `Скорость: ${label}`;
    this.setStatus(`Скорость: ${label}`);
  }

  private onFrame = (now: number): void => {
    this.rafId = 0;
    const sim = this.sim;
    const renderer = this.renderer;
    if (this.state !== 'playing' || !sim || !renderer) return;

    if (this.lastTimestamp === 0) this.lastTimestamp = now;
    let dt = now - this.lastTimestamp;
    this.lastTimestamp = now;
    if (dt > 64) dt = 64;
    this.accumulator += dt * this.speed;

    const stepMs = 1000 / 60;
    let steps = 0;
    while (this.accumulator >= stepMs && steps < 4) {
      sim.step();
      steps++;
      this.accumulator -= stepMs;
    }
    if (this.accumulator > stepMs * 4) this.accumulator = 0;

    let done = false;
    if (sim.elapsedFrames >= 540 || sim.elapsedFrames % 5 === 0) done = sim.hasSettled();
    if (done) sim.snapToTarget();

    renderer.updateSeeds(sim.posX, sim.posY);
    renderer.render();

    const progress = done ? 1 : sim.estimateProgress();
    this.setProgress(progress, this.statusText());

    if (done) {
      this.state = 'settled';
      this.setProgress(1, this.statusText());
      this.setStatus(
        this.direction === 'forward'
          ? 'Готово'
          : 'Исходник восстановлен',
        'ok',
      );
      this.syncUi();
      return;
    }
    this.rafId = requestAnimationFrame(this.onFrame);
  };

  // UI sync -------------------------------------------------------------------

  private statusText(): string {
    switch (this.state) {
      case 'idle':
        return 'Файл не выбран';
      case 'computing':
        return 'Подбор пикселей…';
      case 'playing':
        return this.direction === 'forward' ? 'Превращение…' : 'Обратно…';
      case 'paused':
        return 'Пауза';
      case 'settled':
        return 'Готово';
      case 'exporting':
        return 'Сохранение GIF…';
      case 'error':
        return 'Ошибка';
    }
  }

  private setProgress(progress: number, status: string): void {
    const p = clamp(progress, 0, 1);
    this.progressFill.style.transform = `scaleX(${p})`;
    const pct = Math.round(p * 100);
    this.progressPct.textContent = `${pct}%`;
    this.progressTrack.setAttribute('aria-valuenow', String(pct));
    this.morphStatus.textContent = status;
  }

  private setStatus(message: string, tone: StatusTone = 'info'): void {
    this.statusMessage.textContent = message;
    this.statusMessage.classList.toggle('is-ok', tone === 'ok');
    this.statusMessage.classList.toggle('is-error', tone === 'error');
  }

  private syncUi(): void {
    const state = this.state;
    const busy = state === 'computing' || state === 'exporting';
    const exporting = state === 'exporting';
    const hasSim = !!this.sim && !!this.result;

    const badges: Record<StageState, string> = {
      idle: 'ожидание',
      computing: 'расчёт',
      playing: 'выполняется',
      paused: 'пауза',
      settled: 'готово',
      error: 'ошибка',
      exporting: 'сохранение',
    };
    this.stageBadge.textContent = badges[state];
    this.stageBadge.classList.toggle('is-active', state === 'computing' || state === 'playing' || state === 'exporting');
    this.stageBadge.classList.toggle('is-ok', state === 'settled');
    this.stageBadge.classList.toggle('is-error', state === 'error');

    this.replayBtn.disabled = busy || !hasSim;
    this.pauseBtn.disabled = busy || !hasSim || state === 'settled';
    this.reverseBtn.disabled = busy || !hasSim;
    this.pngBtn.disabled = busy || !hasSim;
    this.gifBtn.disabled = busy || !hasSim;

    const paused = state === 'paused';
    this.pauseIconUse.setAttribute('href', paused ? '#i-play' : '#i-pause');
    this.pauseBtnLabel.textContent = paused ? 'Продолжить' : 'Пауза';
    this.pauseBtn.title = paused ? 'Продолжить' : 'Пауза';

    const reversed = this.direction === 'reverse';
    this.reverseBtn.classList.toggle('is-active', reversed);
    this.reverseBtn.setAttribute('aria-pressed', String(reversed));
    this.reverseLabel.textContent = reversed ? 'Вперёд' : 'Обратно';
    const reverseTitle = reversed ? 'Вперёд' : 'Обратно';
    this.reverseBtn.title = reverseTitle;
    this.reverseBtn.setAttribute('aria-label', reverseTitle);

    this.editCropBtn.disabled = !this.current?.data256 || busy;
    this.uploadBtn.disabled = exporting;
    this.speedBtn.disabled = exporting;
    this.likenessSlider.disabled = exporting;
    this.resetSettingsBtn.disabled = exporting;
    for (const btn of this.detailSeg.querySelectorAll<HTMLButtonElement>('button')) btn.disabled = exporting;
    this.settingsCard.classList.toggle('is-busy', exporting);
  }

  // Export --------------------------------------------------------------------

  private async exportPng(): Promise<void> {
    const sim = this.sim;
    const renderer = this.renderer;
    const result = this.result;
    if (!sim || !renderer || !result || this.exporting || this.pngBusy || this.state === 'exporting') return;

    this.pngBusy = true;
    const wasPlaying = this.state === 'playing';
    this.cancelRaf();

    try {
      renderer.updateSeeds(sim.assignedX, sim.assignedY);
      renderer.render();
      const blob = await canvasToBlob(renderer.canvas, 'image/png');
      triggerDownload(blob, `iluhify-${result.side}x${result.side}.png`);
      this.setStatus('PNG сохранён', 'ok');
    } catch (error) {
      console.error('[iluhify] png export failed', error);
      this.setStatus('Не удалось сохранить PNG. Попробуйте ещё раз.', 'error');
    } finally {
      this.pngBusy = false;
      if (this.sim === sim) {
        renderer.updateSeeds(sim.posX, sim.posY);
        renderer.render();
        if (wasPlaying && this.state === 'playing' && this.rafId === 0) {
          this.lastTimestamp = 0;
          this.rafId = requestAnimationFrame(this.onFrame);
        }
      }
    }
  }

  private setExportOverlay(visible: boolean, progress = 0, title = 'Сохранение GIF', sub = 'кодирование кадров…'): void {
    this.exportOverlay.hidden = !visible;
    if (!visible) return;
    const p = clamp(progress, 0, 1);
    this.exportTitle.textContent = title;
    this.exportSub.textContent = sub;
    this.exportFill.style.transform = `scaleX(${p})`;
    this.exportPct.textContent = `${Math.round(p * 100)}%`;
  }

  private async exportGif(): Promise<void> {
    const liveSim = this.sim;
    const renderer = this.renderer;
    const result = this.result;
    if (!liveSim || !renderer || !result || this.exporting || this.state === 'exporting') return;

    const prevState = this.state;
    this.exporting = true;
    this.cancelRaf();
    this.state = 'exporting';
    this.setStatus('Сохранение GIF…');
    this.syncUi();
    this.setExportOverlay(true, 0);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    const restoreLive = () => {
      renderer.setData(result.side, result.colors);
      renderer.updateSeeds(liveSim.posX, liveSim.posY);
      renderer.render();
      this.exporting = false;
      this.setExportOverlay(false);
      this.state = prevState;
      this.setProgress(prevState === 'settled' ? 1 : liveSim.estimateProgress(), this.statusText());
      this.syncUi();
      if (prevState === 'playing') {
        this.lastTimestamp = 0;
        this.rafId = requestAnimationFrame(this.onFrame);
      }
    };

    try {
      const exportSim = new MorphSim({ side: result.side, assignments: result.assignments, dstForce: GIF_DST_FORCE });
      renderer.setData(result.side, result.colors);

      const temp = document.createElement('canvas');
      temp.width = GIF_SIZE;
      temp.height = GIF_SIZE;
      const tctx = temp.getContext('2d', { willReadFrequently: true });
      if (!tctx) throw new Error('Canvas 2D недоступен');
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';

      const writer = new GifWriter(GIF_SIZE, GIF_SIZE, GIF_DELAY_MS);
      let frames = 0;

      for (;;) {
        let done = false;
        if (exportSim.elapsedFrames >= 540) done = true;
        else if (exportSim.elapsedFrames > 0 && exportSim.elapsedFrames % 5 === 0) done = exportSim.hasSettled();
        if (done) exportSim.snapToTarget();

        renderer.updateSeeds(exportSim.posX, exportSim.posY);
        renderer.render();
        tctx.drawImage(renderer.canvas, 0, 0, GIF_SIZE, GIF_SIZE);
        writer.addFrame(tctx.getImageData(0, 0, GIF_SIZE, GIF_SIZE).data);
        frames++;

        if (done) break;
        if (frames >= GIF_MAX_FRAMES) {
          exportSim.snapToTarget();
          renderer.updateSeeds(exportSim.posX, exportSim.posY);
          renderer.render();
          tctx.drawImage(renderer.canvas, 0, 0, GIF_SIZE, GIF_SIZE);
          writer.addFrame(tctx.getImageData(0, 0, GIF_SIZE, GIF_SIZE).data);
          frames++;
          break;
        }

        for (let s = 0; s < GIF_STEPS_PER_FRAME; s++) exportSim.step();

        if (frames % 2 === 0) {
          this.setExportOverlay(true, Math.min(0.97, frames / GIF_ESTIMATED_FRAMES));
          await yieldToMain();
        }
      }

      this.setExportOverlay(true, 0.99, 'Сохранение GIF', 'упаковка файла…');
      await yieldToMain();
      const bytes = writer.finish();
      const blob = new Blob([bytes as unknown as BlobPart], { type: 'image/gif' });
      triggerDownload(blob, 'iluhify.gif');
      restoreLive();
      const mb = (blob.size / 1024 / 1024).toFixed(1).replace('.', ',');
      this.setStatus(`GIF сохранён · ${mb} МБ`, 'ok');
    } catch (error) {
      console.error('[iluhify] gif export failed', error);
      restoreLive();
      this.setStatus('Не удалось сохранить GIF. Попробуйте ещё раз.', 'error');
    }
  }
}
