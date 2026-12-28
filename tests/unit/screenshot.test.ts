import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeCropRect,
  createCaptureQueue,
  cropImageDataUrl,
  isRateLimitError,
  screenshotFailureMessage,
} from '../../src/screenshot';

describe('computeCropRect', () => {
  it('adds 24 CSS px of margin around an element that meets the minimum size', () => {
    const crop = computeCropRect({
      elementRect: { left: 200, top: 150, width: 400, height: 220 },
      clickPoint: { x: 350, y: 240 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(crop).toEqual({ x: 176, y: 126, width: 448, height: 268 });
  });

  it('expands small elements to at least 320 x 200 CSS px centred on the click point', () => {
    const crop = computeCropRect({
      elementRect: { left: 500, top: 340, width: 60, height: 32 },
      clickPoint: { x: 520, y: 350 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(crop).toEqual({ x: 360, y: 250, width: 320, height: 200 });
  });

  it('applies minimum height only on the short axis while keeping a wider element with margin', () => {
    const crop = computeCropRect({
      elementRect: { left: 100, top: 200, width: 500, height: 60 },
      clickPoint: { x: 180, y: 230 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(crop).toEqual({ x: 76, y: 130, width: 548, height: 200 });
  });

  it('clamps to viewport edges without shrinking below the minimum size', () => {
    const topLeft = computeCropRect({
      elementRect: { left: 10, top: 8, width: 50, height: 24 },
      clickPoint: { x: 20, y: 16 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(topLeft).toEqual({ x: 0, y: 0, width: 320, height: 200 });

    const bottomRight = computeCropRect({
      elementRect: { left: 1040, top: 710, width: 50, height: 24 },
      clickPoint: { x: 1080, y: 730 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(bottomRight).toEqual({ x: 780, y: 550, width: 320, height: 200 });
  });

  it('clamps margins and partially off-screen elements to the viewport bounds', () => {
    const crop = computeCropRect({
      elementRect: { left: -60, top: 10, width: 500, height: 300 },
      clickPoint: { x: 120, y: 150 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(crop).toEqual({ x: 0, y: 0, width: 464, height: 334 });
  });

  it('never exceeds a viewport smaller than the 320 x 200 minimum', () => {
    const crop = computeCropRect({
      elementRect: { left: 40, top: 30, width: 50, height: 30 },
      clickPoint: { x: 60, y: 45 },
      viewport: { width: 240, height: 160 },
      devicePixelRatio: 1,
    });
    expect(crop).toEqual({ x: 0, y: 0, width: 240, height: 160 });
  });

  it('crops around the click point at up to 1000 x 700 when the element is bigger than the viewport', () => {
    const bothAxes = computeCropRect({
      elementRect: { left: 0, top: 0, width: 1400, height: 1800 },
      clickPoint: { x: 600, y: 420 },
      viewport: { width: 1200, height: 900 },
      devicePixelRatio: 1,
    });
    expect(bothAxes).toEqual({ x: 100, y: 70, width: 1000, height: 700 });

    const bodyLike = computeCropRect({
      elementRect: { left: 0, top: -200, width: 1100, height: 1800 },
      clickPoint: { x: 550, y: 375 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(bodyLike).toEqual({ x: 50, y: 25, width: 1000, height: 700 });

    const clampedLarge = computeCropRect({
      elementRect: { left: 0, top: 0, width: 2000, height: 2000 },
      clickPoint: { x: 120, y: 80 },
      viewport: { width: 1200, height: 900 },
      devicePixelRatio: 1,
    });
    expect(clampedLarge).toEqual({ x: 0, y: 0, width: 1000, height: 700 });

    const smallViewport = computeCropRect({
      elementRect: { left: 0, top: 0, width: 1400, height: 1800 },
      clickPoint: { x: 400, y: 300 },
      viewport: { width: 800, height: 600 },
      devicePixelRatio: 1,
    });
    expect(smallViewport).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });

  it('keeps a narrow tall element tight horizontally while capping vertically around the click point', () => {
    const crop = computeCropRect({
      elementRect: { left: 100, top: -100, width: 400, height: 1600 },
      clickPoint: { x: 250, y: 400 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });
    expect(crop).toEqual({ x: 76, y: 50, width: 448, height: 700 });
  });

  it('scales coordinates and dimensions by device pixel ratio 2 and clamps to actual bitmap size', () => {
    const dpr2 = computeCropRect({
      elementRect: { left: 200, top: 150, width: 400, height: 220 },
      clickPoint: { x: 350, y: 240 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 2,
    });
    expect(dpr2).toEqual({ x: 352, y: 252, width: 896, height: 536 });

    const dpr2Min = computeCropRect({
      elementRect: { left: 500, top: 340, width: 60, height: 32 },
      clickPoint: { x: 520, y: 350 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 2,
    });
    expect(dpr2Min).toEqual({ x: 720, y: 500, width: 640, height: 400 });

    const dpr2ScrollbarTrim = computeCropRect({
      elementRect: { left: 1040, top: 710, width: 50, height: 24 },
      clickPoint: { x: 1080, y: 730 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 2,
      imageSize: { width: 2170, height: 1500 },
    });
    expect(dpr2ScrollbarTrim).toEqual({ x: 1530, y: 1100, width: 640, height: 400 });
  });

  it('falls back to a minimum crop around the click point when the element has zero size', () => {
    const crop = computeCropRect({
      elementRect: { left: 400, top: 300, width: 0, height: 0 },
      clickPoint: { x: 400, y: 300 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 2,
    });
    expect(crop).toEqual({ x: 480, y: 400, width: 640, height: 400 });
  });

  it('adapts to actual bitmap scale if devicePixelRatio does not match captured image size', () => {
    const crop = computeCropRect({
      elementRect: { left: 200, top: 150, width: 400, height: 220 },
      clickPoint: { x: 350, y: 240 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 2,
      imageSize: { width: 1100, height: 750 },
    });
    expect(crop).toEqual({ x: 176, y: 126, width: 448, height: 268 });
  });
});

describe('createCaptureQueue', () => {
  it('paces captures beyond 2 per window', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const queue = createCaptureQueue({
      maxPerSecond: 2,
      windowMs: 1050,
      retryDelaysMs: [600, 1100],
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    await queue(async () => 'first');
    clock += 100;
    await queue(async () => 'second');
    clock += 100;
    await queue(async () => 'third');

    expect(sleeps).toEqual([850]);
  });

  it('spaces retries when Chrome reports a rate-limit error', async () => {
    let clock = 0;
    const sleeps: number[] = [];
    const queue = createCaptureQueue({
      maxPerSecond: 2,
      windowMs: 1050,
      retryDelaysMs: [600, 1100],
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    });

    let attempts = 0;
    const retried = await queue(async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');
      }
      return 'ok';
    });
    expect(retried).toBe('ok');
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([600]);
  });

  it('fails immediately on non-rate-limit errors without retrying', async () => {
    const sleeps: number[] = [];
    const queue = createCaptureQueue({
      sleep: async (ms) => { sleeps.push(ms); },
    });

    await expect(queue(async () => {
      throw new Error('Cannot access contents of url "chrome://settings/".');
    })).rejects.toThrow('Cannot access contents');
    expect(sleeps).toEqual([]);
    expect(isRateLimitError(new Error('MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND'))).toBe(true);
    expect(isRateLimitError(new Error('Permission denied'))).toBe(false);
  });
});

describe('cropImageDataUrl', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubCanvasPipeline(convertToBlob: (options?: ImageEncodeOptions) => Promise<Blob>) {
    const drawImage = vi.fn();
    const close = vi.fn();
    const canvasInstances: { width: number; height: number }[] = [];

    vi.stubGlobal('fetch', vi.fn(async () => ({
      blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    })));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: 2200,
      height: 1500,
      close,
    })));
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(public width: number, public height: number) {
        canvasInstances.push({ width, height });
      }
      getContext() {
        return { drawImage };
      }
      convertToBlob = convertToBlob;
    });

    return { drawImage, close, canvasInstances };
  }

  it('crops at DPR 2, encodes as WebP at 0.85 quality, and closes the bitmap', async () => {
    const convertToBlob = vi.fn(async (options?: ImageEncodeOptions) => {
      expect(options).toEqual({ type: 'image/webp', quality: 0.85 });
      return new Blob([new Uint8Array([0x52, 0x49, 0x46, 0x46])], { type: 'image/webp' });
    });
    const { drawImage, close, canvasInstances } = stubCanvasPipeline(convertToBlob);

    const result = await cropImageDataUrl('data:image/png;base64,AA==', {
      elementRect: { left: 200, top: 150, width: 400, height: 220 },
      clickPoint: { x: 350, y: 240 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 2,
    });

    expect(canvasInstances).toEqual([{ width: 896, height: 536 }]);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 352, 252, 896, 536, 0, 0, 896, 536);
    expect(close).toHaveBeenCalledTimes(1);
    expect(result).toBe('data:image/webp;base64,UklGRg==');
  });

  it('falls back to JPEG at 0.85 quality when WebP encoding fails or returns PNG', async () => {
    const convertToBlob = vi.fn(async (options?: ImageEncodeOptions) => {
      if (options?.type === 'image/webp') {
        return new Blob([new Uint8Array([1, 2])], { type: 'image/png' });
      }
      expect(options).toEqual({ type: 'image/jpeg', quality: 0.85 });
      return new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
    });
    const { close } = stubCanvasPipeline(convertToBlob);

    const result = await cropImageDataUrl('data:image/png;base64,AA==', {
      elementRect: { left: 200, top: 150, width: 400, height: 220 },
      clickPoint: { x: 350, y: 240 },
      viewport: { width: 1100, height: 750 },
      devicePixelRatio: 1,
    });

    expect(convertToBlob).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(result).toBe('data:image/jpeg;base64,/9j/');
  });
});

describe('screenshotFailureMessage', () => {
  it('returns actionable messages for offscreen and hidden captures and a fallback otherwise', () => {
    expect(screenshotFailureMessage('offscreen')).toBe('Scroll the pin into view, then retake.');
    expect(screenshotFailureMessage('hidden')).toBe('Switch back to this tab, then retake.');
    expect(screenshotFailureMessage('other')).toBe('Screenshot not saved.');
    expect(screenshotFailureMessage(undefined)).toBe('Screenshot not saved.');
  });
});

describe('production manifest permissions', () => {
  it('builds the production manifest without host permissions or source warning files', async () => {
    const outdir = await mkdtemp(join(tmpdir(), 'site-comments-prod-build-'));
    try {
      await promisify(execFile)(process.execPath, ['scripts/build.mjs', '--outdir', outdir]);

      const sourceManifest = JSON.parse(await readFile(new URL('../../src/manifest.json', import.meta.url), 'utf8')) as Record<string, unknown>;
      const builtManifest = JSON.parse(await readFile(join(outdir, 'manifest.json'), 'utf8')) as Record<string, unknown>;

      expect(sourceManifest.host_permissions).toBeUndefined();
      expect(builtManifest).toEqual(sourceManifest);
      expect((await readdir(outdir)).filter((name) => name.startsWith('source-warning.'))).toEqual([]);
    } finally {
      await rm(outdir, { recursive: true, force: true });
    }
  });
});
