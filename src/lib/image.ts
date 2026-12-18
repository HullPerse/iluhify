import { SAMPLE_SIZE } from '../types';

export function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Не удалось загрузить изображение'));
    img.src = url;
  });
}

export interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** Call when the image is no longer needed (frees object URLs / bitmaps). */
  release: () => void;
}

/** Decode a user-selected file, honoring EXIF orientation when possible. */
export async function decodeImageFile(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close(),
        };
      }
    } catch {
      // Some browsers reject the options object or the format — fall through to <img>.
    }
  }

  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageFromUrl(url);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('Пустое изображение');
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** Draw any square-ish drawable onto a white 256×256 canvas and return its pixels. */
export function drawSampleFromImage(
  source: CanvasImageSource,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  size = SAMPLE_SIZE,
): ImageData {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D недоступен');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, size, size);
  return ctx.getImageData(0, 0, size, size);
}

/** Center-crop an image to a square and rasterize it at SAMPLE_SIZE. */
export function centerSquareSample(source: CanvasImageSource, width: number, height: number): ImageData {
  const side = Math.min(width, height);
  const sx = (width - side) / 2;
  const sy = (height - side) / 2;
  return drawSampleFromImage(source, sx, sy, side, side);
}

/** Resize a sample into a small square thumbnail data URL (JPEG on white). */
export function makeThumbUrl(data: Uint8ClampedArray, size: number, thumbSize = 192): string {
  const full = document.createElement('canvas');
  full.width = size;
  full.height = size;
  const fctx = full.getContext('2d');
  if (!fctx) return '';
  fctx.putImageData(new ImageData(new Uint8ClampedArray(data), size, size), 0, 0);
  const small = document.createElement('canvas');
  small.width = thumbSize;
  small.height = thumbSize;
  const sctx = small.getContext('2d');
  if (!sctx) return '';
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(full, 0, 0, thumbSize, thumbSize);
  return small.toDataURL('image/jpeg', 0.86);
}
