import { drawSampleFromImage, makeThumbUrl } from "../lib/image";
import { SAMPLE_SIZE } from "../types";

export interface CropSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  label: string;
}

export interface CropView {
  zoom: number;
  /** Center of the square crop in source image pixels. */
  cx: number;
  cy: number;
}

export interface CropResult {
  imageData: ImageData;
  thumbUrl: string;
  view: CropView;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Drag / wheel / pinch square-crop editor in a modal dialog. It renders the
 * crop preview to a 2D canvas and rasterizes the chosen region to 256×256 for
 * the morph engine.
 */
export class CropModal {
  private readonly root: HTMLElement;
  private readonly card: HTMLElement;
  private readonly viewport: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly zoomSlider: HTMLInputElement;
  private readonly confirmBtn: HTMLButtonElement;

  private readonly onConfirm: (result: CropResult) => void;
  private readonly onCancel: () => void;

  private source: CropSource | null = null;
  private zoom = 1;
  private cx = 0;
  private cy = 0;
  private minSide = 1;
  private isOpen = false;
  private lastFocused: HTMLElement | null = null;
  private readonly resizeObserver: ResizeObserver;

  private readonly pointers = new Map<number, { x: number; y: number }>();
  private dragging = false;
  private dragX = 0;
  private dragY = 0;
  private pinch: {
    dist: number;
    midX: number;
    midY: number;
    zoom: number;
    cx: number;
    cy: number;
  } | null = null;

  constructor(
    root: HTMLElement,
    handlers: { onConfirm: (result: CropResult) => void; onCancel: () => void },
  ) {
    this.root = root;
    this.onConfirm = handlers.onConfirm;
    this.onCancel = handlers.onCancel;

    this.card = this.q<HTMLElement>("#cropCard");
    this.viewport = this.q<HTMLElement>("#cropViewport");
    this.canvas = this.q<HTMLCanvasElement>("#cropCanvas");
    this.zoomSlider = this.q<HTMLInputElement>("#cropZoom");
    this.confirmBtn = this.q<HTMLButtonElement>("#cropConfirm");

    const ctx = this.canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D недоступен");
    this.ctx = ctx;

    this.resizeObserver = new ResizeObserver(() => {
      if (!this.isOpen) return;
      this.resizeCanvas();
      this.draw();
    });
    this.resizeObserver.observe(this.viewport);

    for (const el of root.querySelectorAll<HTMLElement>("[data-crop-cancel]")) {
      el.addEventListener("click", () => this.cancel());
    }
    this.confirmBtn.addEventListener("click", () => this.confirm());
    this.q<HTMLButtonElement>("#cropZoomOut").addEventListener("click", () =>
      this.zoomBy(1 / 1.18),
    );
    this.q<HTMLButtonElement>("#cropZoomIn").addEventListener("click", () =>
      this.zoomBy(1.18),
    );
    this.q<HTMLButtonElement>("#cropReset").addEventListener("click", () =>
      this.resetView(),
    );

    this.zoomSlider.addEventListener("input", () => {
      this.zoom = clamp(Number(this.zoomSlider.value) || 1, MIN_ZOOM, MAX_ZOOM);
      this.clampView();
      this.draw();
    });

    // Pointer drag + pinch zoom.
    this.viewport.addEventListener("pointerdown", (event) =>
      this.onPointerDown(event),
    );
    this.viewport.addEventListener("pointermove", (event) =>
      this.onPointerMove(event),
    );
    const endPointer = (event: PointerEvent) => this.onPointerUp(event);
    this.viewport.addEventListener("pointerup", endPointer);
    this.viewport.addEventListener("pointercancel", endPointer);
    this.viewport.addEventListener("lostpointercapture", endPointer);
    this.viewport.addEventListener("wheel", (event) => this.onWheel(event), {
      passive: false,
    });
    this.viewport.addEventListener("keydown", (event) =>
      this.onViewportKey(event),
    );

    document.addEventListener("keydown", (event) => this.onDocumentKey(event));
  }

  private q<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`Не найден элемент ${selector}`);
    return el;
  }

  open(source: CropSource, initial?: CropView | null): void {
    this.source = source;
    this.minSide = Math.max(1, Math.min(source.width, source.height));

    if (initial) {
      this.zoom = clamp(initial.zoom, MIN_ZOOM, MAX_ZOOM);
      this.cx = initial.cx;
      this.cy = initial.cy;
    } else {
      this.zoom = 1;
      this.cx = source.width / 2;
      this.cy = source.height / 2;
    }
    this.clampView();

    this.lastFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    this.isOpen = true;
    this.root.hidden = false;
    this.root.classList.add("is-open");
    document.body.classList.add("modal-open");

    this.syncZoomUi();
    this.resizeCanvas();
    this.draw();

    // Let the browser lay out the dialog before focusing it.
    requestAnimationFrame(() => {
      if (this.isOpen) this.viewport.focus({ preventScroll: true });
    });
  }

  private close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.pointers.clear();
    this.pinch = null;
    this.dragging = false;
    this.root.classList.remove("is-open");
    this.root.hidden = true;
    document.body.classList.remove("modal-open");
    this.lastFocused?.focus({ preventScroll: true });
    this.lastFocused = null;
  }

  private cancel(): void {
    this.close();
    this.onCancel();
  }

  private confirm(): void {
    if (!this.source) return;
    const bounds = this.getCropBounds();
    const imageData = drawSampleFromImage(
      this.source.source,
      bounds.x,
      bounds.y,
      bounds.side,
      bounds.side,
      SAMPLE_SIZE,
    );
    const thumbUrl = makeThumbUrl(imageData.data, SAMPLE_SIZE, 192);
    const result: CropResult = {
      imageData,
      thumbUrl,
      view: { zoom: this.zoom, cx: this.cx, cy: this.cy },
    };
    this.close();
    this.onConfirm(result);
  }

  private getCropBounds(): { x: number; y: number; side: number } {
    const side = this.minSide / this.zoom;
    return { x: this.cx - side / 2, y: this.cy - side / 2, side };
  }

  private clampView(): void {
    if (!this.source) return;
    this.zoom = clamp(this.zoom, MIN_ZOOM, MAX_ZOOM);
    const side = this.minSide / this.zoom;
    const half = side / 2;
    this.cx = clamp(this.cx, half, Math.max(half, this.source.width - half));
    this.cy = clamp(this.cy, half, Math.max(half, this.source.height - half));
  }

  private syncZoomUi(): void {
    this.zoomSlider.value = String(this.zoom);
    this.zoomSlider.style.setProperty(
      "--fill",
      `${((this.zoom - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 100}%`,
    );
  }

  private resizeCanvas(): void {
    const rect = this.viewport.getBoundingClientRect();
    const cssSize = Math.max(1, Math.round(rect.width));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pixels = Math.max(1, Math.round(cssSize * dpr));
    if (this.canvas.width !== pixels || this.canvas.height !== pixels) {
      this.canvas.width = pixels;
      this.canvas.height = pixels;
    }
  }

  private draw(): void {
    if (!this.source) return;
    const { x, y, side } = this.getCropBounds();
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(
      this.source.source,
      x,
      y,
      side,
      side,
      0,
      0,
      this.canvas.width,
      this.canvas.height,
    );
  }

  private resetView(): void {
    if (!this.source) return;
    this.zoom = 1;
    this.cx = this.source.width / 2;
    this.cy = this.source.height / 2;
    this.clampView();
    this.syncZoomUi();
    this.draw();
  }

  /** Multiply zoom while keeping the center of the crop stable. */
  private zoomBy(factor: number): void {
    this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    this.clampView();
    this.syncZoomUi();
    this.draw();
  }

  private onWheel(event: WheelEvent): void {
    if (!this.source || !this.isOpen) return;
    event.preventDefault();
    const rect = this.viewport.getBoundingClientRect();
    const fx = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const fy = clamp((event.clientY - rect.top) / rect.height, 0, 1);

    const before = this.getCropBounds();
    const imgX = before.x + fx * before.side;
    const imgY = before.y + fy * before.side;
    const factor = Math.exp(-event.deltaY * 0.0016);
    const nextZoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    const nextSide = this.minSide / nextZoom;

    this.zoom = nextZoom;
    this.cx = imgX + (0.5 - fx) * nextSide;
    this.cy = imgY + (0.5 - fy) * nextSide;
    this.clampView();
    this.syncZoomUi();
    this.draw();
  }

  private onViewportKey(event: KeyboardEvent): void {
    if (!this.isOpen) return;
    const step = (this.minSide / this.zoom) * 0.06;
    let handled = true;
    switch (event.key) {
      case "ArrowLeft":
        this.cx -= step;
        break;
      case "ArrowRight":
        this.cx += step;
        break;
      case "ArrowUp":
        this.cy -= step;
        break;
      case "ArrowDown":
        this.cy += step;
        break;
      case "+":
      case "=":
        this.zoomBy(1.15);
        return;
      case "-":
      case "_":
        this.zoomBy(1 / 1.15);
        return;
      default:
        handled = false;
    }
    if (handled) {
      event.preventDefault();
      this.clampView();
      this.draw();
    }
  }

  private onPointerDown(event: PointerEvent): void {
    if (!this.isOpen || !this.source) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    this.viewport.focus({ preventScroll: true });
    try {
      this.viewport.setPointerCapture(event.pointerId);
    } catch {
      // ignore — capture is a nice-to-have
    }
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (this.pointers.size === 1) {
      this.dragging = true;
      this.dragX = event.clientX;
      this.dragY = event.clientY;
      this.pinch = null;
      this.viewport.classList.add("is-dragging");
    } else if (this.pointers.size === 2) {
      this.dragging = false;
      this.viewport.classList.remove("is-dragging");
      const [a, b] = [...this.pointers.values()];
      this.pinch = {
        dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        midX: (a.x + b.x) / 2,
        midY: (a.y + b.y) / 2,
        zoom: this.zoom,
        cx: this.cx,
        cy: this.cy,
      };
    }
  }

  private onPointerMove(event: PointerEvent): void {
    if (!this.isOpen || !this.pointers.has(event.pointerId) || !this.source)
      return;
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

    if (this.pointers.size === 1 && this.dragging) {
      const rect = this.viewport.getBoundingClientRect();
      const side = this.minSide / this.zoom;
      const ratio = side / Math.max(1, rect.width);
      const dx = event.clientX - this.dragX;
      const dy = event.clientY - this.dragY;
      this.dragX = event.clientX;
      this.dragY = event.clientY;
      this.cx -= dx * ratio;
      this.cy -= dy * ratio;
      this.clampView();
      this.draw();
    } else if (this.pointers.size === 2 && this.pinch) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const rect = this.viewport.getBoundingClientRect();
      const startSide = this.minSide / this.pinch.zoom;
      const pxToImage = startSide / Math.max(1, rect.width);

      this.zoom = clamp(
        this.pinch.zoom * (dist / this.pinch.dist),
        MIN_ZOOM,
        MAX_ZOOM,
      );
      this.cx = this.pinch.cx - (midX - this.pinch.midX) * pxToImage;
      this.cy = this.pinch.cy - (midY - this.pinch.midY) * pxToImage;
      this.clampView();
      this.syncZoomUi();
      this.draw();
    }
  }

  private onPointerUp(event: PointerEvent): void {
    if (!this.pointers.has(event.pointerId)) return;
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (this.pointers.size === 1) {
      const [remaining] = [...this.pointers.values()];
      this.dragging = true;
      this.dragX = remaining.x;
      this.dragY = remaining.y;
    } else {
      this.dragging = false;
      this.viewport.classList.remove("is-dragging");
    }
  }

  private onDocumentKey(event: KeyboardEvent): void {
    if (!this.isOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      this.cancel();
      return;
    }
    if (event.key === "Tab") {
      const focusables = [
        ...this.card.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), canvas[tabindex], [href], [tabindex="0"]',
        ),
      ].filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (active === first || !this.card.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }
}
