import { isClipboardScreenshot, isScreenshot, type ClipboardImage, type PageGroup } from './export';

/**
 * PNG stays small for crisp UI screenshots (measured ~11–71 KB at 1x/2x),
 * while complex photographic crops can grow to 1.5–6 MB as PNG. Above this
 * threshold, fall back to JPEG when JPEG is smaller.
 */
export const MAX_CLIPBOARD_PNG_BYTES = 512 * 1024;
export const CLIPBOARD_JPEG_QUALITY = 0.85;
export const CLIPBOARD_CONVERSION_CONCURRENCY = 2;

export interface ClipboardConversionOptions {
  maxPngBytes?: number;
  devicePixelRatio?: number;
}

export interface PrepareClipboardOptions extends ClipboardConversionOptions {
  concurrency?: number;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return `data:${blob.type};base64,${bytesToBase64(bytes)}`;
}

export function estimateBase64Bytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) return 0;
  const payload = dataUrl.slice(comma + 1);
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

function resolveDevicePixelRatio(devicePixelRatio?: number): number {
  const candidate = devicePixelRatio ?? (typeof globalThis.devicePixelRatio === 'number' ? globalThis.devicePixelRatio : 1);
  return Number.isFinite(candidate) && candidate > 0 ? candidate : 1;
}

function toCssDimensions(
  pixelWidth: number,
  pixelHeight: number,
  devicePixelRatio?: number,
): { width: number; height: number } | undefined {
  if (!Number.isFinite(pixelWidth) || !Number.isFinite(pixelHeight) || pixelWidth <= 0 || pixelHeight <= 0) {
    return undefined;
  }
  const ratio = resolveDevicePixelRatio(devicePixelRatio);
  return {
    width: Math.max(1, Math.round(pixelWidth / ratio)),
    height: Math.max(1, Math.round(pixelHeight / ratio)),
  };
}

function releaseCanvas(canvas: OffscreenCanvas): void {
  canvas.width = 0;
  canvas.height = 0;
}

async function decodeBitmap(dataUrl: string): Promise<ImageBitmap> {
  const response = await fetch(dataUrl);
  const sourceBlob = await response.blob();
  return createImageBitmap(sourceBlob);
}

async function readCssDimensions(
  dataUrl: string,
  devicePixelRatio?: number,
): Promise<{ width: number; height: number } | undefined> {
  try {
    const bitmap = await decodeBitmap(dataUrl);
    try {
      return toCssDimensions(bitmap.width, bitmap.height, devicePixelRatio);
    } finally {
      bitmap.close();
    }
  } catch {
    return undefined;
  }
}

async function drawToCanvas(dataUrl: string): Promise<{ canvas: OffscreenCanvas; width: number; height: number }> {
  const bitmap = await decodeBitmap(dataUrl);
  try {
    const width = bitmap.width;
    const height = bitmap.height;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) {
      releaseCanvas(canvas);
      throw new Error('Could not convert the screenshot.');
    }
    context.drawImage(bitmap, 0, 0);
    return { canvas, width, height };
  } finally {
    bitmap.close();
  }
}

async function encodeJpeg(canvas: OffscreenCanvas): Promise<Blob | undefined> {
  try {
    const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality: CLIPBOARD_JPEG_QUALITY });
    if (jpeg.type === 'image/jpeg' && jpeg.size > 0) return jpeg;
  } catch {
    // JPEG encoding unavailable or failed.
  }
  return undefined;
}

/**
 * Decodes any stored screenshot data URL (WebP, PNG or JPEG) and encodes it as
 * an `image/png` Blob for direct binary clipboard writes (`ClipboardItem`).
 */
export async function screenshotDataUrlToPngBlob(dataUrl: string | undefined): Promise<Blob> {
  if (!isScreenshot(dataUrl)) throw new Error('Screenshot unavailable.');
  let canvas: OffscreenCanvas;
  try {
    ({ canvas } = await drawToCanvas(dataUrl));
  } catch {
    throw new Error('Screenshot unavailable.');
  }
  try {
    const png = await canvas.convertToBlob({ type: 'image/png' });
    if (png.type !== 'image/png' || png.size === 0) {
      throw new Error('Could not copy the screenshot.');
    }
    return png;
  } catch {
    throw new Error('Could not copy the screenshot.');
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * Converts a stored screenshot data URL into a PNG (or JPEG when PNG exceeds
 * `maxPngBytes` and JPEG is smaller) image with CSS-pixel dimensions for
 * clipboard `text/html`. Never returns a WebP data URL; returns `undefined` if
 * conversion fails.
 */
export async function convertScreenshotForClipboardHtml(
  dataUrl: string | undefined,
  options: ClipboardConversionOptions = {},
): Promise<ClipboardImage | undefined> {
  if (!isScreenshot(dataUrl)) return undefined;
  const maxPngBytes = options.maxPngBytes ?? MAX_CLIPBOARD_PNG_BYTES;
  const devicePixelRatio = options.devicePixelRatio;

  if (/^data:image\/jpeg;base64,/i.test(dataUrl)) {
    const dimensions = await readCssDimensions(dataUrl, devicePixelRatio);
    return { dataUrl, ...dimensions };
  }

  if (/^data:image\/png;base64,/i.test(dataUrl)) {
    const pngBytes = estimateBase64Bytes(dataUrl);
    if (pngBytes <= maxPngBytes) {
      const dimensions = await readCssDimensions(dataUrl, devicePixelRatio);
      return { dataUrl, ...dimensions };
    }
    try {
      const { canvas, width, height } = await drawToCanvas(dataUrl);
      try {
        const dimensions = toCssDimensions(width, height, devicePixelRatio);
        const jpeg = await encodeJpeg(canvas);
        if (jpeg && jpeg.size < pngBytes) {
          return { dataUrl: await blobToDataUrl(jpeg), ...dimensions };
        }
        return { dataUrl, ...dimensions };
      } finally {
        releaseCanvas(canvas);
      }
    } catch {
      // Keep the existing valid PNG if down-converting to JPEG fails.
      return { dataUrl };
    }
  }

  // Stored WebP: convert to PNG via OffscreenCanvas, falling back to JPEG if too large.
  try {
    const { canvas, width, height } = await drawToCanvas(dataUrl);
    try {
      const dimensions = toCssDimensions(width, height, devicePixelRatio);
      let png: Blob | undefined;
      try {
        const candidate = await canvas.convertToBlob({ type: 'image/png' });
        if (candidate.type === 'image/png' && candidate.size > 0) png = candidate;
      } catch {
        // Fall through to JPEG attempt below.
      }

      if (png && png.size <= maxPngBytes) {
        return { dataUrl: await blobToDataUrl(png), ...dimensions };
      }

      const jpeg = await encodeJpeg(canvas);
      if (jpeg && (!png || jpeg.size < png.size)) {
        return { dataUrl: await blobToDataUrl(jpeg), ...dimensions };
      }
      if (png) {
        return { dataUrl: await blobToDataUrl(png), ...dimensions };
      }
    } finally {
      releaseCanvas(canvas);
    }
  } catch {
    // Corrupt or unreadable screenshot; exclude it so status reports it as missing.
  }
  return undefined;
}

export async function prepareClipboardScreenshots(
  groups: readonly PageGroup[],
  readScreenshot: (id: string) => Promise<string | undefined>,
  options: PrepareClipboardOptions = {},
): Promise<{ images: Map<string, ClipboardImage>; missing: number }> {
  const withScreenshots = groups.flatMap(({ comments }) => comments.filter(({ hasScreenshot }) => hasScreenshot));
  const images = new Map<string, ClipboardImage>();
  const concurrency = Math.max(1, options.concurrency ?? CLIPBOARD_CONVERSION_CONCURRENCY);
  const workerCount = Math.min(concurrency, withScreenshots.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < withScreenshots.length) {
      const index = nextIndex;
      nextIndex += 1;
      const { id } = withScreenshots[index];
      const raw = await readScreenshot(id).catch(() => undefined);
      const converted = await convertScreenshotForClipboardHtml(raw, options);
      if (converted && isClipboardScreenshot(converted.dataUrl)) {
        images.set(id, converted);
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return { images, missing: withScreenshots.length - images.size };
}
