import { applyPalette, GIFEncoder, quantize } from 'gifenc';

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Не удалось получить изображение из canvas'));
      },
      type,
      quality,
    );
  });
}

export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Thin wrapper around gifenc that quantizes each frame on its own palette
 * (the swarm changes color balance a lot between the first and final frames).
 */
export class GifWriter {
  private readonly encoder = GIFEncoder();

  constructor(
    readonly width: number,
    readonly height: number,
    readonly delayMs: number,
  ) {}

  addFrame(rgba: Uint8ClampedArray | Uint8Array): void {
    // rgb565 gives noticeably smoother gradients on warm skin tones than rgb444.
    const palette = quantize(rgba, 256, { format: 'rgb565' });
    const index = applyPalette(rgba, palette, 'rgb565');
    this.encoder.writeFrame(index, this.width, this.height, {
      palette,
      delay: this.delayMs,
    });
  }

  finish(): Uint8Array {
    this.encoder.finish();

    return this.encoder.bytes();
  }
}
