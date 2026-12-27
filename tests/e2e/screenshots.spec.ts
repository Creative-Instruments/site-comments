import { chromium, expect, test as base } from '@playwright/test';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

interface ExtensionHarness {
  context: BrowserContext;
  worker: Worker;
  url: string;
  close: () => Promise<void>;
}

interface TestFiles {
  folder: string;
  dist: string;
  url: string;
}

const test = base.extend<{ launchExtension: (deviceScaleFactor?: number) => Promise<ExtensionHarness> }, { testFiles: TestFiles }>({
  testFiles: [async ({}, use) => {
    const folder = await mkdtemp(join(tmpdir(), 'site-comments-shots-'));
    const dist = join(folder, 'dist');
    const server = createServer((request, response) => {
      const page = request.url === '/screenshot.html' ? 'screenshot.html' : 'review.html';
      void readFile(new URL(`../pages/${page}`, import.meta.url)).then(
        (html) => response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html),
        () => response.writeHead(500).end(),
      );
    });
    try {
      const stdio = await promisify(execFile)(process.execPath, ['scripts/build.mjs', '--test', dist]);
      if (stdio.stderr) process.stderr.write(stdio.stderr);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Could not start the local test server.');
      await use({ folder, dist, url: `http://127.0.0.1:${address.port}` });
    } finally {
      server.close();
      await rm(folder, { recursive: true, force: true });
    }
  }, { scope: 'worker' }],

  launchExtension: async ({ testFiles }, use) => {
    const cleanups: (() => Promise<void>)[] = [];
    await use(async (deviceScaleFactor = 1) => {
      const profile = await mkdtemp(join(testFiles.folder, 'profile-'));
      const args = [`--disable-extensions-except=${testFiles.dist}`, `--load-extension=${testFiles.dist}`];
      if (deviceScaleFactor !== 1) args.push(`--force-device-scale-factor=${deviceScaleFactor}`);
      const context = await chromium.launchPersistentContext(profile, {
        channel: 'chromium',
        headless: true,
        viewport: { width: 1100, height: 750 },
        deviceScaleFactor,
        args,
      });
      const close = async () => {
        await context.close();
        await rm(profile, { recursive: true, force: true });
      };
      cleanups.push(close);
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      return { context, worker, url: testFiles.url, close };
    });
    for (const cleanup of cleanups) {
      await cleanup().catch(() => undefined);
    }
  },
});

async function toggle(extension: ExtensionHarness, page: Page): Promise<void> {
  await page.bringToFront();
  await extension.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const testGlobal = globalThis as typeof globalThis & {
      toggleCommentModeForTest: (tabId: number) => Promise<void>;
    };
    await testGlobal.toggleCommentModeForTest(tab.id!);
  });
}

async function openScreenshotPage(extension: ExtensionHarness): Promise<Page> {
  const page = await extension.context.newPage();
  await page.goto(extension.url + '/screenshot.html');
  await toggle(extension, page);
  await expect(page.getByRole('toolbar', { name: 'Site Comments' })).toBeVisible();
  return page;
}

async function readStorage(worker: Worker): Promise<Record<string, unknown>> {
  return worker.evaluate(async () => {
    const keys = await chrome.storage.local.getKeys();
    return chrome.storage.local.get(keys);
  });
}

async function inspectDataUrl(
  page: Page,
  dataUrl: string,
  targetRgb: [number, number, number],
  tolerance = 24,
): Promise<{ width: number; height: number; matchingRatio: number }> {
  return page.evaluate(async ({ url, rgb, tol }) => {
    const blob = await (await fetch(url)).blob();
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(bitmap, 0, 0);
      const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      let matches = 0;
      const total = bitmap.width * bitmap.height;
      for (let i = 0; i < data.length; i += 4) {
        if (
          Math.abs(data[i] - rgb[0]) <= tol &&
          Math.abs(data[i + 1] - rgb[1]) <= tol &&
          Math.abs(data[i + 2] - rgb[2]) <= tol
        ) {
          matches += 1;
        }
      }
      return { width: bitmap.width, height: bitmap.height, matchingRatio: matches / total };
    } finally {
      bitmap.close();
    }
  }, { url: dataUrl, rgb: targetRgb, tol: tolerance });
}

test('captures and crops a distinctive coloured block, stores it, and displays the thumbnail', async ({ launchExtension }) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  await page.locator('#color-block').click({ position: { x: 180, y: 90 } });
  await page.locator('[data-site-comments] textarea').fill('Check green hero block');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-site-comments] textarea')).toBeHidden();

  const stored = await readStorage(extension.worker);
  const commentKey = Object.keys(stored).find((key) => key.startsWith('site-comments:comment:'));
  expect(commentKey).toBeDefined();
  const commentId = commentKey!.slice('site-comments:comment:'.length);
  const dataUrl = stored['site-comments:shot:' + commentId] as string | undefined;
  expect(dataUrl).toMatch(/^data:image\/(webp|jpeg);base64,/);

  // #color-block is 360 x 180; with 24 CSS px margin on each side -> 408 x 228.
  const info = await inspectDataUrl(page, dataUrl!, [25, 169, 116]);
  expect(Math.abs(info.width - 408)).toBeLessThanOrEqual(2);
  expect(Math.abs(info.height - 228)).toBeLessThanOrEqual(2);
  expect(info.matchingRatio).toBeGreaterThan(0.5);

  // The active pin keeps its violet fill and lime ring while the comment box is hidden.
  const pinColor = await inspectDataUrl(page, dataUrl!, [36, 13, 104]);
  expect(pinColor.matchingRatio).toBeGreaterThan(0.002);
  const ringColor = await inspectDataUrl(page, dataUrl!, [173, 241, 42]);
  expect(ringColor.matchingRatio).toBeGreaterThan(0.001);

  await page.getByRole('button', { name: 'Comment 1', exact: true }).click();
  const thumbnail = page.locator('[data-site-comments] .screenshot-image');
  await expect(thumbnail).toBeVisible();
  await expect(thumbnail).toHaveAttribute('src', dataUrl!);
  await expect(page.getByRole('button', { name: 'Retake screenshot', exact: true })).toBeVisible();
  await expect(page.getByText('Screenshot not saved')).toBeHidden();
});

test('scales cropped screenshot dimensions accurately at deviceScaleFactor 2', async ({ launchExtension }) => {
  const extension = await launchExtension(2);
  const page = await openScreenshotPage(extension);

  await page.locator('#color-block').click({ position: { x: 180, y: 90 } });
  await page.locator('[data-site-comments] textarea').fill('Retina check');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-site-comments] textarea')).toBeHidden();

  const stored = await readStorage(extension.worker);
  const commentKey = Object.keys(stored).find((key) => key.startsWith('site-comments:comment:'));
  expect(commentKey).toBeDefined();
  const commentId = commentKey!.slice('site-comments:comment:'.length);
  const dataUrl = stored['site-comments:shot:' + commentId] as string | undefined;
  expect(dataUrl).toMatch(/^data:image\/(webp|jpeg);base64,/);

  // 408 x 228 CSS px at deviceScaleFactor 2 -> 816 x 456 device pixels.
  const info = await inspectDataUrl(page, dataUrl!, [25, 169, 116]);
  expect(Math.abs(info.width - 816)).toBeLessThanOrEqual(2);
  expect(Math.abs(info.height - 456)).toBeLessThanOrEqual(2);
  expect(info.matchingRatio).toBeGreaterThan(0.5);
});

test('keeps the comment and shows Screenshot not saved when capture fails, then recovers on retake', async ({ launchExtension }) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      setCaptureErrorForTest: (message: string | null) => void;
    };
    testGlobal.setCaptureErrorForTest('Permission lost after navigation');
  });

  await page.locator('#color-block').click({ position: { x: 180, y: 90 } });
  await page.locator('[data-site-comments] textarea').fill('Save even when capture fails');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByText('Screenshot not saved')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retake screenshot', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Comment 1', exact: true })).toBeVisible();

  const storedBeforeRetake = await readStorage(extension.worker);
  const commentKey = Object.keys(storedBeforeRetake).find((key) => key.startsWith('site-comments:comment:'));
  expect(commentKey).toBeDefined();
  const commentId = commentKey!.slice('site-comments:comment:'.length);
  expect(storedBeforeRetake['site-comments:shot:' + commentId]).toBeUndefined();

  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      setCaptureErrorForTest: (message: string | null) => void;
    };
    testGlobal.setCaptureErrorForTest(null);
  });

  await page.getByRole('button', { name: 'Retake screenshot', exact: true }).click();
  await expect(page.locator('[data-site-comments] .screenshot-image')).toBeVisible();
  await expect(page.getByText('Screenshot not saved')).toBeHidden();

  const storedAfterRetake = await readStorage(extension.worker);
  const dataUrl = storedAfterRetake['site-comments:shot:' + commentId] as string | undefined;
  expect(dataUrl).toMatch(/^data:image\/(webp|jpeg);base64,/);
  const info = await inspectDataUrl(page, dataUrl!, [25, 169, 116]);
  expect(info.matchingRatio).toBeGreaterThan(0.5);
});

test('retaking a screenshot on an existing comment replaces the stored image', async ({ launchExtension }) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  await page.locator('#color-block').click({ position: { x: 180, y: 90 } });
  await page.locator('[data-site-comments] textarea').fill('Watch colour change');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-site-comments] textarea')).toBeHidden();

  const storedFirst = await readStorage(extension.worker);
  const commentKey = Object.keys(storedFirst).find((key) => key.startsWith('site-comments:comment:'));
  expect(commentKey).toBeDefined();
  const commentId = commentKey!.slice('site-comments:comment:'.length);
  const firstShot = storedFirst['site-comments:shot:' + commentId] as string;
  expect(firstShot).toMatch(/^data:image\/(webp|jpeg);base64,/);
  expect((await inspectDataUrl(page, firstShot, [25, 169, 116])).matchingRatio).toBeGreaterThan(0.5);

  await page.locator('#color-block').evaluate((el: HTMLElement) => {
    el.style.background = '#1d4ed8';
  });

  await page.getByRole('button', { name: 'Comment 1', exact: true }).click();
  const thumbnail = page.locator('[data-site-comments] .screenshot-image');
  await expect(thumbnail).toHaveAttribute('src', firstShot);

  await page.getByRole('button', { name: 'Retake screenshot', exact: true }).click();
  await expect(thumbnail).not.toHaveAttribute('src', firstShot);

  const storedSecond = await readStorage(extension.worker);
  const secondShot = storedSecond['site-comments:shot:' + commentId] as string;
  expect(secondShot).toMatch(/^data:image\/(webp|jpeg);base64,/);
  expect(secondShot).not.toBe(firstShot);

  const blueInfo = await inspectDataUrl(page, secondShot, [29, 78, 216]);
  const greenInfo = await inspectDataUrl(page, secondShot, [25, 169, 116]);
  expect(blueInfo.matchingRatio).toBeGreaterThan(0.5);
  expect(greenInfo.matchingRatio).toBeLessThan(0.05);
});

test('re-measures geometry at capture time when the page scrolls while waiting in the queue', async ({ launchExtension }) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      holdCaptureQueueForTest: () => Promise<void>;
    };
    return testGlobal.holdCaptureQueueForTest();
  });

  await page.locator('#scrolled-block').click({ position: { x: 180, y: 90 } });
  const textarea = page.locator('[data-site-comments] textarea');
  await textarea.fill('Captured after scrolling');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(textarea).toHaveAttribute('readonly', '');
  const usePage = page.getByRole('button', { name: 'Use the page', exact: true, includeHidden: true });
  await expect(usePage).toBeDisabled();
  await expect(usePage).toBeHidden();
  // Let the content script finish its paint wait and enter the service worker capture queue.
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }));

  const pageButton = page.locator('#small-button');
  await pageButton.evaluate((element) => {
    element.addEventListener('click', () => element.setAttribute('data-clicked', 'true'));
  });
  await pageButton.click({ modifiers: ['Alt'] });
  await expect(pageButton).not.toHaveAttribute('data-clicked', 'true');

  // Move #scrolled-block completely out of its pre-scroll viewport position while queued.
  await page.evaluate(() => window.scrollTo(0, 360));

  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      releaseCaptureQueueForTest: () => void;
    };
    testGlobal.releaseCaptureQueueForTest();
  });

  await expect(textarea).toBeHidden();
  await expect(usePage).toBeEnabled();

  const stored = await readStorage(extension.worker);
  const commentKey = Object.keys(stored).find((key) => key.startsWith('site-comments:comment:'));
  expect(commentKey).toBeDefined();
  const commentId = commentKey!.slice('site-comments:comment:'.length);
  const dataUrl = stored['site-comments:shot:' + commentId] as string | undefined;
  expect(dataUrl).toMatch(/^data:image\/(webp|jpeg);base64,/);

  const amberInfo = await inspectDataUrl(page, dataUrl!, [245, 158, 11]);
  expect(Math.abs(amberInfo.width - 408)).toBeLessThanOrEqual(2);
  expect(Math.abs(amberInfo.height - 228)).toBeLessThanOrEqual(2);
  expect(amberInfo.matchingRatio).toBeGreaterThan(0.5);
});

test('shows actionable failure messages when the pin is scrolled off screen or the tab becomes inactive', async ({ launchExtension }) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      holdCaptureQueueForTest: () => Promise<void>;
    };
    return testGlobal.holdCaptureQueueForTest();
  });

  await page.locator('#color-block').click({ position: { x: 180, y: 90 } });
  const textarea = page.locator('[data-site-comments] textarea');
  await textarea.fill('Off-screen failure note');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(textarea).toHaveAttribute('readonly', '');
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }));

  await page.evaluate(() => window.scrollTo(0, 1000));
  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      releaseCaptureQueueForTest: () => void;
    };
    testGlobal.releaseCaptureQueueForTest();
  });

  await expect(textarea).not.toHaveAttribute('readonly', '');
  await expect(textarea).toBeVisible();
  await expect(page.getByText('Scroll the pin into view, then retake.')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));

  // Now hold the queue again, trigger Retake, and switch to another tab while waiting.
  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      holdCaptureQueueForTest: () => Promise<void>;
    };
    return testGlobal.holdCaptureQueueForTest();
  });

  await page.getByRole('button', { name: 'Retake screenshot', exact: true }).click();
  await expect(textarea).toHaveAttribute('readonly', '');
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  }));

  const otherTab = await extension.context.newPage();
  await otherTab.goto(extension.url + '/review.html');
  await otherTab.bringToFront();

  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      releaseCaptureQueueForTest: () => void;
    };
    testGlobal.releaseCaptureQueueForTest();
  });

  await expect(textarea).not.toHaveAttribute('readonly', '');
  await page.bringToFront();
  await expect(page.getByText('Switch back to this tab, then retake.')).toBeVisible();
});

test('re-measures geometry when the page scrolls during a quota retry delay', async ({ launchExtension }) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      failNextCaptureWithQuotaForTest: () => void;
    };
    testGlobal.failNextCaptureWithQuotaForTest();
  });

  await page.locator('#scrolled-block').click({ position: { x: 180, y: 90 } });
  const textarea = page.locator('[data-site-comments] textarea');
  await textarea.fill('Captured after quota retry scroll');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  try {
    await extension.worker.evaluate(() => {
      const testGlobal = globalThis as typeof globalThis & {
        waitForQuotaRetryForTest: () => Promise<void>;
      };
      return testGlobal.waitForQuotaRetryForTest();
    });
    // The failed attempt has measured the old layout. Hold the retry until the page has moved.
    await page.mouse.wheel(0, 360);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(360);
  } finally {
    await extension.worker.evaluate(() => {
      const testGlobal = globalThis as typeof globalThis & {
        releaseQuotaRetryForTest: () => void;
      };
      testGlobal.releaseQuotaRetryForTest();
    });
  }
  await expect(textarea).toBeHidden();

  const stored = await readStorage(extension.worker);
  const commentKey = Object.keys(stored).find((key) => key.startsWith('site-comments:comment:'));
  expect(commentKey).toBeDefined();
  const commentId = commentKey!.slice('site-comments:comment:'.length);
  const dataUrl = stored['site-comments:shot:' + commentId] as string | undefined;
  expect(dataUrl).toMatch(/^data:image\/(webp|jpeg);base64,/);

  const amberInfo = await inspectDataUrl(page, dataUrl!, [245, 158, 11]);
  expect(Math.abs(amberInfo.width - 408)).toBeLessThanOrEqual(2);
  expect(Math.abs(amberInfo.height - 228)).toBeLessThanOrEqual(2);
  expect(amberInfo.matchingRatio).toBeGreaterThan(0.5);
});

test('displays a real captured screenshot in the list page and embeds it in Save as HTML file', async ({ launchExtension }, testInfo) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  await page.locator('#color-block').click({ position: { x: 180, y: 90 } });
  await page.locator('[data-site-comments] textarea').fill('Captured screenshot in list and HTML');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-site-comments] textarea')).toBeHidden();

  const stored = await readStorage(extension.worker);
  const commentKey = Object.keys(stored).find((key) => key.startsWith('site-comments:comment:'));
  expect(commentKey).toBeDefined();
  const commentId = commentKey!.slice('site-comments:comment:'.length);
  const dataUrl = stored['site-comments:shot:' + commentId] as string | undefined;
  expect(dataUrl).toMatch(/^data:image\/(webp|jpeg);base64,/);

  const [list] = await Promise.all([
    extension.context.waitForEvent('page'),
    page.getByRole('button', { name: 'Open list', exact: true }).click(),
  ]);

  const listImage = list.getByRole('img', { name: 'Screenshot for comment 1' });
  await expect(listImage).toBeVisible();
  await expect(listImage).toHaveAttribute('src', dataUrl!);
  await expect.poll(() => listImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  const [download] = await Promise.all([
    list.waitForEvent('download'),
    list.getByRole('button', { name: 'Save as HTML file', exact: true }).click(),
  ]);
  const host = new URL(page.url()).host;
  expect(download.suggestedFilename()).toMatch(/^site-comments-127\.0\.0\.1-\d+-\d{4}-\d{2}-\d{2}\.html$/);
  expect(download.suggestedFilename()).toContain(host.replace(':', '-'));
  await expect(list.getByRole('status')).toHaveText('HTML file prepared.');

  const htmlPath = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(htmlPath);
  const htmlContent = await readFile(htmlPath, 'utf8');
  expect(htmlContent).toContain(dataUrl!);

  const exported = await extension.context.newPage();
  await exported.goto(pathToFileURL(htmlPath).href);
  const exportedImage = exported.getByRole('img', { name: 'Screenshot for comment 1' });
  await expect(exportedImage).toBeVisible();
  await expect(exportedImage).toHaveAttribute('src', dataUrl!);
  await expect.poll(() => exportedImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});

test('converts captured WebP screenshots to PNG for Copy with screenshots and copies image/png per comment', async ({ launchExtension }) => {
  const extension = await launchExtension(1);
  const page = await openScreenshotPage(extension);

  // Comment #1 has a real captured WebP screenshot.
  await page.locator('#color-block').click({ position: { x: 180, y: 90 } });
  await page.locator('[data-site-comments] textarea').fill('Copy this green hero block');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('[data-site-comments] textarea')).toBeHidden();

  // Comment #2 has no screenshot (simulate capture failure so Copy screenshot stays hidden on it).
  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      setCaptureErrorForTest: (message: string | null) => void;
    };
    testGlobal.setCaptureErrorForTest('Simulated capture failure');
  });
  await page.locator('#small-button').click({ position: { x: 12, y: 12 } });
  await page.locator('[data-site-comments] textarea').fill('Note without screenshot');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Screenshot not saved')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await extension.worker.evaluate(() => {
    const testGlobal = globalThis as typeof globalThis & {
      setCaptureErrorForTest: (message: string | null) => void;
    };
    testGlobal.setCaptureErrorForTest(null);
  });

  const storedBefore = await readStorage(extension.worker);
  const comment1Key = Object.keys(storedBefore).find((key) =>
    key.startsWith('site-comments:comment:') && (storedBefore[key] as { number?: number }).number === 1);
  expect(comment1Key).toBeDefined();
  const comment1Id = comment1Key!.slice('site-comments:comment:'.length);
  const storedShot = storedBefore['site-comments:shot:' + comment1Id] as string | undefined;
  expect(storedShot).toMatch(/^data:image\/webp;base64,/);

  const [list] = await Promise.all([
    extension.context.waitForEvent('page'),
    page.getByRole('button', { name: 'Open list', exact: true }).click(),
  ]);

  await expect(list.getByRole('button', { name: 'Copy screenshot for comment 1', exact: true })).toBeVisible();
  await expect(list.getByRole('button', { name: 'Copy screenshot for comment 2', exact: true })).toBeHidden();

  await extension.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: extension.url });
  const readClipboard = async () => {
    await page.bringToFront();
    try {
      return await page.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        const entries = await Promise.all(item.types.map(async (type) => {
          const blob = await item.getType(type);
          if (type.startsWith('text/')) return [type, { kind: 'text' as const, value: await blob.text() }];
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let binary = '';
          const chunk = 0x8000;
          for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
          }
          return [type, {
            kind: 'binary' as const,
            size: bytes.length,
            magic: Array.from(bytes.slice(0, 4)),
            dataUrl: `data:${type};base64,${btoa(binary)}`,
          }];
        }));
        return Object.fromEntries(entries) as Record<
          string,
          { kind: 'text'; value: string } | { kind: 'binary'; size: number; magic: number[]; dataUrl: string }
        >;
      });
    } finally {
      await list.bringToFront();
    }
  };

  // 1. Copy with screenshots converts stored WebP into PNG inside text/html.
  await list.getByRole('button', { name: 'Copy with screenshots', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('Copied with screenshots.');
  const rich = await readClipboard();
  expect(rich['text/html']?.kind).toBe('text');
  const copiedHtml = (rich['text/html'] as { kind: 'text'; value: string }).value;
  expect(copiedHtml).not.toContain('data:image/webp');
  const pngMatch = copiedHtml.match(/src="(data:image\/png;base64,[A-Za-z0-9+/]+=*)"/);
  expect(pngMatch).not.toBeNull();
  const sizeMatch = copiedHtml.match(/<img [^>]*width="(\d+)" height="(\d+)"/);
  expect(sizeMatch).not.toBeNull();
  expect(Math.abs(Number(sizeMatch![1]) - 408)).toBeLessThanOrEqual(2);
  expect(Math.abs(Number(sizeMatch![2]) - 228)).toBeLessThanOrEqual(2);
  const htmlPngInfo = await inspectDataUrl(page, pngMatch![1], [25, 169, 116]);
  expect(htmlPngInfo.matchingRatio).toBeGreaterThan(0.5);

  // Stored screenshot stays WebP (unchanged in chrome.storage.local).
  const storedAfter = await readStorage(extension.worker);
  expect(storedAfter['site-comments:shot:' + comment1Id]).toBe(storedShot);

  // Pasting into a local contenteditable target preserves the PNG image (not Docs/Gmail, local sanity check).
  await page.bringToFront();
  await page.evaluate(() => {
    const target = document.createElement('div');
    target.id = 'paste-target';
    target.contentEditable = 'true';
    target.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:100px;z-index:2147483647;background:#fff';
    document.body.append(target);
    target.focus();
  });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v');
  await expect.poll(() => page.evaluate(() => {
    const img = document.querySelector<HTMLImageElement>('#paste-target img');
    return img ? { prefix: img.src.slice(0, 22), width: img.naturalWidth } : null;
  })).toEqual({ prefix: 'data:image/png;base64,', width: expect.any(Number) });
  expect(await page.evaluate(() => document.querySelector<HTMLImageElement>('#paste-target img')!.naturalWidth)).toBeGreaterThan(0);
  await page.evaluate(() => document.getElementById('paste-target')?.remove());
  await list.bringToFront();

  // 2. Per-comment Copy screenshot writes a single image/png ClipboardItem.
  await list.getByRole('button', { name: 'Copy screenshot for comment 1', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('Screenshot for comment #1 copied.');
  const imageClip = await readClipboard();
  expect(Object.keys(imageClip)).toEqual(['image/png']);
  const pngItem = imageClip['image/png'];
  expect(pngItem.kind).toBe('binary');
  if (pngItem.kind === 'binary') {
    expect(pngItem.size).toBeGreaterThan(0);
    expect(pngItem.magic).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const info = await inspectDataUrl(page, pngItem.dataUrl, [25, 169, 116]);
    expect(info.matchingRatio).toBeGreaterThan(0.5);
  }

  // 3. Failure paths: corrupt stored image shows failure status on Copy screenshot and never claims success on Copy with screenshots.
  await extension.worker.evaluate(async () => {
    const testGlobal = globalThis as typeof globalThis & {
      setScreenshotForTest: (number: number, dataUrl: string) => Promise<void>;
    };
    await testGlobal.setScreenshotForTest(1, 'not an image');
  });
  await list.getByRole('button', { name: 'Copy screenshot for comment 1', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('Screenshot unavailable.');
  await list.getByRole('button', { name: 'Copy with screenshots', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('Comments copied. 1 screenshot could not be included.');
});
