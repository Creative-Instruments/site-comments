import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLIPBOARD_CONVERSION_CONCURRENCY,
  CLIPBOARD_JPEG_QUALITY,
  convertScreenshotForClipboardHtml,
  prepareClipboardScreenshots,
  screenshotDataUrlToPngBlob,
} from '../../src/list/clipboard-images';
import { groupComments, toClipboardHtml } from '../../src/list/export';
import type { Comment } from '../../src/store';

function comment(number: number, overrides: Partial<Comment> = {}): Comment {
  return {
    id: String(number),
    number,
    pageUrl: 'https://example.test/review',
    pageTitle: 'Review',
    text: `Note ${number}`,
    anchor: { selector: 'h1', xFraction: 0, yFraction: 0, pageX: 0, pageY: 0 },
    createdAt: '2026-12-20T17:00:00Z',
    updatedAt: '2026-12-20T17:00:00Z',
    hasScreenshot: true,
    done: false,
    ...overrides,
  };
}

describe('clipboard screenshot conversion', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubCanvas(
    convertToBlob: (options?: ImageEncodeOptions) => Promise<Blob>,
    bitmapSize: { width: number; height: number } = { width: 408, height: 228 },
  ) {
    const drawImage = vi.fn();
    const close = vi.fn();
    const createdSizes: { width: number; height: number }[] = [];
    const canvases: { width: number; height: number }[] = [];

    vi.stubGlobal('fetch', vi.fn(async () => ({
      blob: async () => new Blob([new Uint8Array([1, 2, 3])], { type: 'image/webp' }),
    })));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({
      width: bitmapSize.width,
      height: bitmapSize.height,
      close,
    })));
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(public width: number, public height: number) {
        createdSizes.push({ width, height });
        canvases.push(this);
      }
      getContext() {
        return { drawImage };
      }
      convertToBlob = convertToBlob;
    });

    return { drawImage, close, createdSizes, canvases };
  }

  it('converts WebP screenshots to PNG with CSS-pixel dimensions, releases bitmap and canvas, and never outputs WebP', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const convertToBlob = vi.fn(async (options?: ImageEncodeOptions) => {
      expect(options).toEqual({ type: 'image/png' });
      return new Blob([pngBytes], { type: 'image/png' });
    });
    const { drawImage, close, createdSizes, canvases } = stubCanvas(convertToBlob, { width: 816, height: 456 });

    const converted = await convertScreenshotForClipboardHtml('data:image/webp;base64,UklGRg==', {
      devicePixelRatio: 2,
    });

    expect(createdSizes).toEqual([{ width: 816, height: 456 }]);
    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(canvases[0]).toMatchObject({ width: 0, height: 0 });
    expect(converted).toEqual({
      dataUrl: 'data:image/png;base64,iVBORw==',
      width: 408,
      height: 228,
    });
    expect(converted?.dataUrl).not.toContain('image/webp');
  });

  it('falls back to JPEG when converted PNG exceeds the size threshold and JPEG is smaller', async () => {
    const bigPng = new Uint8Array(600);
    const smallJpeg = new Uint8Array([0xff, 0xd8, 0xff]);
    const convertToBlob = vi.fn(async (options?: ImageEncodeOptions) => {
      if (options?.type === 'image/png') return new Blob([bigPng], { type: 'image/png' });
      expect(options).toEqual({ type: 'image/jpeg', quality: CLIPBOARD_JPEG_QUALITY });
      return new Blob([smallJpeg], { type: 'image/jpeg' });
    });
    const { close, canvases } = stubCanvas(convertToBlob);

    const converted = await convertScreenshotForClipboardHtml('data:image/webp;base64,UklGRg==', {
      maxPngBytes: 256,
      devicePixelRatio: 1,
    });

    expect(convertToBlob).toHaveBeenCalledTimes(2);
    expect(close).toHaveBeenCalledTimes(1);
    expect(canvases[0]).toMatchObject({ width: 0, height: 0 });
    expect(converted).toEqual({
      dataUrl: 'data:image/jpeg;base64,/9j/',
      width: 408,
      height: 228,
    });
  });

  it('keeps PNG when PNG exceeds the threshold but JPEG is not smaller', async () => {
    const pngBytes = new Uint8Array(300);
    const largerJpeg = new Uint8Array(400);
    const convertToBlob = vi.fn(async (options?: ImageEncodeOptions) => {
      if (options?.type === 'image/png') return new Blob([pngBytes], { type: 'image/png' });
      return new Blob([largerJpeg], { type: 'image/jpeg' });
    });
    stubCanvas(convertToBlob);

    const converted = await convertScreenshotForClipboardHtml('data:image/webp;base64,UklGRg==', {
      maxPngBytes: 100,
    });

    expect(converted?.dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('returns undefined when WebP decoding fails instead of leaking WebP', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      blob: async () => new Blob([new Uint8Array([1])], { type: 'image/webp' }),
    })));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => {
      throw new Error('Invalid image');
    }));

    const converted = await convertScreenshotForClipboardHtml('data:image/webp;base64,UklGRg==');
    expect(converted).toBeUndefined();
  });

  it('prepares PNG/JPEG maps with CSS dimensions for copied HTML and counts failed conversions as missing', async () => {
    const convertToBlob = vi.fn(async () => new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' }));
    stubCanvas(convertToBlob, { width: 816, height: 456 });

    const groups = groupComments([
      comment(1, { hasScreenshot: true }),
      comment(2, { hasScreenshot: true }),
      comment(3, { hasScreenshot: true }),
      comment(4, { hasScreenshot: false }),
    ]);
    const stored = new Map<string, string | undefined>([
      ['1', 'data:image/webp;base64,UklGRg=='],
      ['2', 'data:image/jpeg;base64,/9j/'],
      ['3', 'not an image'],
    ]);

    const { images, missing } = await prepareClipboardScreenshots(groups, async (id) => stored.get(id), {
      devicePixelRatio: 2,
    });
    expect(missing).toBe(1);
    expect(images.get('1')).toEqual({ dataUrl: 'data:image/png;base64,iVBORw==', width: 408, height: 228 });
    expect(images.get('2')).toEqual({ dataUrl: 'data:image/jpeg;base64,/9j/', width: 408, height: 228 });
    expect(images.has('3')).toBe(false);

    const html = toClipboardHtml(groups, images, 'example.test');
    expect(html).toContain('src="data:image/png;base64,iVBORw==" alt="Screenshot for comment 1" width="408" height="228"');
    expect(html).toContain('src="data:image/jpeg;base64,/9j/" alt="Screenshot for comment 2" width="408" height="228"');
    expect(html).not.toContain('data:image/webp');
    expect(html.match(/<img /g)).toHaveLength(2);
  });

  it('bounds concurrent screenshot conversions and releases every canvas as it completes', async () => {
    let active = 0;
    let peak = 0;
    const convertToBlob = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' });
    });
    const { close, canvases } = stubCanvas(convertToBlob);

    const groups = groupComments([1, 2, 3, 4, 5, 6].map((n) => comment(n, { hasScreenshot: true })));
    const { images, missing } = await prepareClipboardScreenshots(
      groups,
      async () => 'data:image/webp;base64,UklGRg==',
    );

    expect(missing).toBe(0);
    expect(images.size).toBe(6);
    expect(peak).toBe(CLIPBOARD_CONVERSION_CONCURRENCY);
    expect(close).toHaveBeenCalledTimes(6);
    expect(canvases).toHaveLength(6);
    for (const canvas of canvases) {
      expect(canvas).toMatchObject({ width: 0, height: 0 });
    }
  });

  it('encodes any valid screenshot to an image/png Blob and wraps convertToBlob DOMExceptions', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const convertToBlob = vi.fn(async (options?: ImageEncodeOptions) => {
      expect(options).toEqual({ type: 'image/png' });
      return new Blob([pngBytes], { type: 'image/png' });
    });
    const { close, canvases } = stubCanvas(convertToBlob);

    const blob = await screenshotDataUrlToPngBlob('data:image/webp;base64,UklGRg==');
    expect(blob.type).toBe('image/png');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(pngBytes);
    expect(close).toHaveBeenCalledTimes(1);
    expect(canvases[0]).toMatchObject({ width: 0, height: 0 });

    const failing = stubCanvas(async () => {
      throw new DOMException('Canvas encoding failed', 'EncodingError');
    });
    await expect(screenshotDataUrlToPngBlob('data:image/webp;base64,UklGRg=='))
      .rejects.toThrow('Could not copy the screenshot.');
    expect(failing.canvases[0]).toMatchObject({ width: 0, height: 0 });

    await expect(screenshotDataUrlToPngBlob(undefined)).rejects.toThrow('Screenshot unavailable.');
    await expect(screenshotDataUrlToPngBlob('not an image')).rejects.toThrow('Screenshot unavailable.');
  });
});
