export interface CssRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CssPoint {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface CropInput {
  elementRect: CssRect;
  clickPoint: CssPoint;
  viewport: Size;
  devicePixelRatio: number;
  /** Actual captured bitmap dimensions in device pixels, when available. */
  imageSize?: Size;
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CaptureGeometry {
  elementRect: CssRect;
  clickPoint: CssPoint;
  viewport: Size;
  devicePixelRatio: number;
  visualViewport?: {
    left: number;
    top: number;
    pageLeft: number;
    pageTop: number;
    width: number;
    height: number;
    scale: number;
  };
}

export type CaptureFailureReason = 'offscreen' | 'hidden' | 'other';

export interface CaptureScreenshotMessage {
  type: 'site-comments:capture-screenshot';
  commentId: string;
}

export interface MeasureCaptureMessage {
  type: 'site-comments:measure-capture';
  commentId: string;
}

export type MeasureCaptureResponse =
  | ({ ok: true } & CaptureGeometry)
  | { ok: false; reason: CaptureFailureReason; error: string };

export type CaptureScreenshotResponse =
  | { ok: true }
  | { ok: false; reason: CaptureFailureReason; error: string };

export const CAPTURE_SCREENSHOT_MESSAGE = 'site-comments:capture-screenshot';
export const MEASURE_CAPTURE_MESSAGE = 'site-comments:measure-capture';

export function screenshotFailureMessage(reason: CaptureFailureReason | undefined): string {
  switch (reason) {
    case 'offscreen':
      return 'Scroll the pin into view, then retake.';
    case 'hidden':
      return 'Switch back to this tab, then retake.';
    default:
      return 'Screenshot not saved.';
  }
}

export class CaptureError extends Error {
  constructor(
    public readonly reason: CaptureFailureReason,
    message = screenshotFailureMessage(reason),
  ) {
    super(message);
    this.name = 'CaptureError';
  }
}

export const CROP_MARGIN = 24;
export const MIN_CROP_WIDTH = 320;
export const MIN_CROP_HEIGHT = 200;
export const LARGE_CROP_MAX_WIDTH = 1000;
export const LARGE_CROP_MAX_HEIGHT = 700;
export const SCREENSHOT_QUALITY = 0.85;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

function resolveAxis(
  elemStart: number,
  elemSize: number,
  clickPos: number,
  viewportSize: number,
  margin: number,
  minSize: number,
  largeMaxSize: number,
  elementBiggerThanViewport: boolean,
): { start: number; size: number } {
  const safeClick = clamp(clickPos, 0, viewportSize);
  const safeElemSize = Math.max(0, elemSize);
  const paddedStart = elemStart - margin;
  const paddedEnd = elemStart + safeElemSize + margin;
  const paddedSize = paddedEnd - paddedStart;

  if (elementBiggerThanViewport && paddedSize > largeMaxSize) {
    const size = Math.min(largeMaxSize, viewportSize);
    const start = clamp(safeClick - size / 2, 0, Math.max(0, viewportSize - size));
    return { start, size };
  }

  const clampedStart = clamp(paddedStart, 0, viewportSize);
  const clampedEnd = clamp(paddedEnd, 0, viewportSize);
  const visibleSize = clampedEnd - clampedStart;

  if (visibleSize >= minSize) {
    return { start: clampedStart, size: visibleSize };
  }

  const size = Math.min(minSize, viewportSize);
  const start = clamp(safeClick - size / 2, 0, Math.max(0, viewportSize - size));
  return { start, size };
}

/**
 * Computes the screenshot crop rectangle in device pixels.
 *
 * Rules (in viewport CSS pixels, then scaled by devicePixelRatio):
 * - Element rectangle + 24px margin on all sides.
 * - At least 320 x 200 centred on the click point.
 * - At most the viewport, never past its edges.
 * - If the element is bigger than the viewport, crop around the click point
 *   at up to 1000 x 700.
 */
export function computeCropRect(input: CropInput): PixelRect {
  const dpr = Number.isFinite(input.devicePixelRatio) && input.devicePixelRatio > 0
    ? input.devicePixelRatio
    : 1;

  const rawViewportWidth = Math.max(1, input.viewport.width);
  const rawViewportHeight = Math.max(1, input.viewport.height);

  const imageWidth = input.imageSize ? input.imageSize.width : Math.round(rawViewportWidth * dpr);
  const imageHeight = input.imageSize ? input.imageSize.height : Math.round(rawViewportHeight * dpr);
  if (imageWidth <= 0 || imageHeight <= 0) {
    throw new Error('Captured screenshot is empty.');
  }

  let scaleX = dpr;
  let scaleY = dpr;
  let viewportWidth = rawViewportWidth;
  let viewportHeight = rawViewportHeight;

  if (input.imageSize) {
    // Allow up to ~32 CSS px for classic scrollbars or rounding before concluding the
    // captured bitmap was rendered at a different scale (e.g. DevTools DPR emulation).
    const tolerance = Math.max(32 * dpr, 32);
    if (Math.abs(imageWidth - rawViewportWidth * dpr) > tolerance) {
      scaleX = imageWidth / rawViewportWidth;
    } else {
      viewportWidth = Math.min(rawViewportWidth, imageWidth / scaleX);
    }
    if (Math.abs(imageHeight - rawViewportHeight * dpr) > tolerance) {
      scaleY = imageHeight / rawViewportHeight;
    } else {
      viewportHeight = Math.min(rawViewportHeight, imageHeight / scaleY);
    }
  }

  const elementBiggerThanViewport =
    input.elementRect.width > viewportWidth || input.elementRect.height > viewportHeight;

  const horizontal = resolveAxis(
    input.elementRect.left,
    input.elementRect.width,
    input.clickPoint.x,
    viewportWidth,
    CROP_MARGIN,
    MIN_CROP_WIDTH,
    LARGE_CROP_MAX_WIDTH,
    elementBiggerThanViewport,
  );
  const vertical = resolveAxis(
    input.elementRect.top,
    input.elementRect.height,
    input.clickPoint.y,
    viewportHeight,
    CROP_MARGIN,
    MIN_CROP_HEIGHT,
    LARGE_CROP_MAX_HEIGHT,
    elementBiggerThanViewport,
  );

  const x = clamp(Math.round(horizontal.start * scaleX), 0, imageWidth - 1);
  const y = clamp(Math.round(vertical.start * scaleY), 0, imageHeight - 1);
  const right = clamp(Math.round((horizontal.start + horizontal.size) * scaleX), x + 1, imageWidth);
  const bottom = clamp(Math.round((vertical.start + vertical.size) * scaleY), y + 1, imageHeight);

  return {
    x,
    y,
    width: right - x,
    height: bottom - y,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function encodeCanvas(canvas: OffscreenCanvas, quality = SCREENSHOT_QUALITY): Promise<Blob> {
  try {
    const webp = await canvas.convertToBlob({ type: 'image/webp', quality });
    if (webp.type === 'image/webp' && webp.size > 0) return webp;
  } catch {
    // Fall back to JPEG when WebP encoding is unavailable.
  }

  const jpeg = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  if (jpeg.size === 0) throw new Error('Could not encode the screenshot.');
  return jpeg;
}

export async function cropImageDataUrl(
  dataUrl: string,
  input?: Omit<CropInput, 'imageSize'>,
): Promise<string> {
  const response = await fetch(dataUrl);
  const sourceBlob = await response.blob();
  const bitmap = await createImageBitmap(sourceBlob);
  try {
    const crop = input
      ? computeCropRect({ ...input, imageSize: { width: bitmap.width, height: bitmap.height } })
      : { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
    const canvas = new OffscreenCanvas(crop.width, crop.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not draw the screenshot.');
    context.drawImage(
      bitmap,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      0,
      0,
      crop.width,
      crop.height,
    );
    const encoded = await encodeCanvas(canvas, SCREENSHOT_QUALITY);
    const bytes = new Uint8Array(await encoded.arrayBuffer());
    return `data:${encoded.type};base64,${bytesToBase64(bytes)}`;
  } finally {
    bitmap.close();
  }
}

export function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota|rate.?limit/i.test(message);
}

export interface CaptureQueueOptions {
  maxPerSecond?: number;
  windowMs?: number;
  retryDelaysMs?: number[];
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * Serializes captureVisibleTab calls, paces them to stay under Chrome's
 * ~2 captures/second quota, and spaces retries if Chrome still reports a quota error.
 */
export function createCaptureQueue(options: CaptureQueueOptions = {}) {
  const maxPerSecond = Math.max(1, options.maxPerSecond ?? 2);
  const windowMs = options.windowMs ?? 1050;
  const retryDelaysMs = options.retryDelaysMs ?? [600, 1100];
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;

  const recentCaptures: number[] = [];
  let pending = Promise.resolve();

  async function waitForSlot(): Promise<void> {
    const current = now();
    while (recentCaptures.length > 0 && current - recentCaptures[0] >= windowMs) {
      recentCaptures.shift();
    }
    if (recentCaptures.length >= maxPerSecond) {
      const waitMs = windowMs - (current - recentCaptures[0]);
      if (waitMs > 0) await sleep(waitMs);
      const afterWait = now();
      while (recentCaptures.length > 0 && afterWait - recentCaptures[0] >= windowMs) {
        recentCaptures.shift();
      }
    }
  }

  return function run<T>(task: () => Promise<T>): Promise<T> {
    const execute = pending.then(async () => {
      for (let attempt = 0; ; attempt += 1) {
        await waitForSlot();
        recentCaptures.push(now());
        try {
          return await task();
        } catch (error) {
          if (!isRateLimitError(error)) {
            recentCaptures.pop();
            throw error;
          }
          if (attempt >= retryDelaysMs.length) {
            throw error;
          }
          await sleep(retryDelaysMs[attempt]);
        }
      }
    });
    pending = execute.then(() => undefined, () => undefined);
    return execute;
  };
}
