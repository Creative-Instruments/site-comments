import { chromium, expect, test as base } from '@playwright/test';
import type { BrowserContext, CDPSession, Locator, Page, Worker } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

function readClipboard(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const entries = await Promise.all(item.types.map(async type => [type, await (await item.getType(type)).text()]));
    return Object.fromEntries(entries);
  });
}

async function clickChromeAction(context: BrowserContext, worker: Worker, page: Page): Promise<void> {
  await page.bringToFront();
  await expect.poll(() => worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tab?.status;
  })).toBe('complete');
  const browser = await context.browser()!.newBrowserCDPSession();
  try {
    const { targetInfos } = await browser.send('Target.getTargets', { filter: [{ type: 'tab' }] }) as {
      targetInfos: { targetId: string; url: string }[];
    };
    const target = targetInfos.find(info => info.url === page.url());
    if (!target) throw Error('Phone fixture browser tab not found.');
    await browser.send('Extensions.triggerAction', { id: new URL(worker.url()).host, targetId: target.targetId });
  } finally {
    await browser.detach();
  }
}

async function extensionAttached(worker: Worker, tabId: number): Promise<boolean> {
  return worker.evaluate(async id => {
    try {
      await chrome.debugger.sendCommand({ tabId: id }, 'Page.getLayoutMetrics');
      return true;
    } catch (error) {
      if (error instanceof Error && error.message.includes('not attached')) return false;
      throw error;
    }
  }, tabId);
}

const test = base.extend<{ setupPhone: () => Promise<{ page: Page; worker: Worker; tabId: number }> }>({
  setupPhone: async ({}, use) => {
    const folder = await mkdtemp(join(tmpdir(), 'site-comments-phone-'));
    const dist = join(folder, 'dist');
    const fixture = await readFile(new URL('../pages/phone.html', import.meta.url), 'utf8');
    const server = createServer((request, response) => {
      if (!request.url?.startsWith('/phone.html')) {
        response.writeHead(204).end();
        return;
      }
      const mobile = request.headers['user-agent']?.includes('Mobile');
      const address = server.address();
      const port = typeof address === 'object' ? address?.port : undefined;
      const html = fixture.replace('SERVER_LAYOUT', mobile ? 'Mobile page from server' : 'Desktop page from server')
        .replace('OTHER_SITE', `http://localhost:${port}/phone.html`);
      const respond = () => response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      }).end(html);
      if (request.headers.cookie?.includes('slow-phone-reload=1')) setTimeout(respond, 7_200);
      else respond();
    });
    try {
      await promisify(execFile)(process.execPath, ['scripts/build.mjs', '--test', dist]);
      // Keep the test overlay inspectable but require the real toolbar grant.
      const manifestPath = join(dist, 'manifest.json');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      delete manifest.host_permissions;
      await writeFile(manifestPath, JSON.stringify(manifest));
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('Fixture server did not start.');
      const context = await chromium.launchPersistentContext(join(folder, 'profile'), {
        channel: 'chromium',
        headless: true,
        viewport: null,
        args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--window-size=1150,1050',
          '--enable-unsafe-extension-debugging'],
      });
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      try {
        await use(async () => {
          const page = await context.newPage();
          await page.goto(`http://127.0.0.1:${address.port}/phone.html`);
          await clickChromeAction(context, worker, page);
          await expect(page.getByRole('button', { name: 'Phone view', exact: true })).toBeEnabled();
          const tabId = await worker.evaluate(async url => {
            const tab = (await chrome.tabs.query({})).find(tab => tab.url === url);
            if (tab?.id === undefined) throw Error('Phone fixture tab not found.');
            return tab.id;
          }, page.url());
          return { page, worker, tabId };
        });
      } finally {
        await context.close();
      }
    } finally {
      server.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
});

async function phoneTouch(worker: Worker, tabId: number, type: string, points: { x: number; y: number }[]): Promise<void> {
  await worker.evaluate(({ tabId, type, points }) => chrome.debugger.sendCommand(
    { tabId }, 'Input.dispatchTouchEvent', { type, touchPoints: points },
  ), { tabId, type, points });
}

async function tap(worker: Worker, tabId: number, locator: Locator, position?: { x: number; y: number }): Promise<void> {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (!box) throw Error('Cannot tap a control outside the viewport.');
  await phoneTouch(worker, tabId, 'touchStart', [{
    x: box.x + (position?.x ?? box.width / 2),
    y: box.y + (position?.y ?? box.height / 2),
  }]);
  await phoneTouch(worker, tabId, 'touchEnd', []);
}

async function inspectShot(page: Page, dataUrl: string) {
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(await (await fetch(data)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    const near = (r: number, g: number, b: number, a: number, c: number, d: number) =>
      Math.abs(r-a) <= 24 && Math.abs(g-c) <= 24 && Math.abs(b-d) <= 24;
    let green = 0;
    let purple = 0;
    let purpleAtTop = 0;
    for (let i = 0; i < image.data.length; i += 4) {
      const [r, g, b] = image.data.subarray(i, i + 3);
      if (near(r, g, b, 25, 169, 116)) green++;
      if (near(r, g, b, 36, 13, 104)) {
        purple++;
        if (i / 4 / image.width < 100) purpleAtTop++;
      }
    }
    bitmap.close();
    return { width: image.width, height: image.height, green, purple, purpleAtTop };
  }, dataUrl);
}

test('renders mobile HTML, saves a DPR 3 pin crop, and exports its width and preset', async ({ setupPhone }, testInfo) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await page.screenshot({ path: testInfo.outputPath('desktop-toolbar.png') });
  await role('Phone view').click();
  await expect(page.getByRole('heading', { name: 'Mobile page from server' })).toBeVisible();
  await expect(role('Desktop view')).toBeEnabled();
  expect(await page.evaluate(() => ({ width: innerWidth, density: devicePixelRatio, touch: navigator.maxTouchPoints })))
    .toEqual({ width: 393, density: 3, touch: 1 });

  await tap(worker, tabId, page.locator('#target'), { x: 155, y: 110 });
  const editor = page.getByRole('textbox', { name: 'Comment 1', exact: true });
  await editor.fill('Review the mobile color block.');
  await expect(page.getByText('Phone · 393 px · iPhone', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { pageTouches: unknown }).pageTouches))
    .toEqual({ touchstart: 0, touchend: 0 });
  for (const panel of [page.getByRole('toolbar', { name: 'Site Comments' }), page.locator('[data-site-comments] .editor')]) {
    const box = await panel.boundingBox();
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(393);
  }
  const evidence = await worker.evaluate(id => chrome.debugger.sendCommand({ tabId: id }, 'Page.captureScreenshot', {
    format: 'png', fromSurface: true, captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: 393, height: 852, scale: 1 },
  }) as Promise<{ data: string }>, tabId);
  await writeFile(testInfo.outputPath('phone-editor.png'), Buffer.from(evidence.data, 'base64'));
  expect(await page.evaluate(() => innerWidth)).toBe(393);
  await page.evaluate(() => {
    Reflect.set(window, 'captureResizes', 0);
    const count = () => Reflect.set(window, 'captureResizes', Reflect.get(window, 'captureResizes') + 1);
    window.addEventListener('resize', count);
    window.visualViewport?.addEventListener('resize', count);
  });
  await tap(worker, tabId, role('Save'));
  await expect(editor).toBeHidden();
  expect(await page.evaluate(() => Reflect.get(window, 'captureResizes'))).toBe(0);
  const shot = await worker.evaluate(async () => {
    const key = (await chrome.storage.local.getKeys()).find(key => key.startsWith('site-comments:shot:'));
    return key ? (await chrome.storage.local.get(key))[key] as string : '';
  });
  expect(shot).toMatch(/^data:image\/(webp|jpeg);base64,/);
  const pixels = await inspectShot(page, shot);
  expect({ width: pixels.width, height: pixels.height }).toEqual({ width: 1074, height: 642 });
  expect(pixels.green).toBeGreaterThan(pixels.width * pixels.height * .55);
  expect(pixels.purple).toBeGreaterThan(300);
  expect(pixels.purpleAtTop).toBeLessThan(20);
  await tap(worker, tabId, role('Comment 1'));
  await tap(worker, tabId, role('Retake screenshot'));
  await expect(role('Retake screenshot')).toBeEnabled();
  expect(await page.evaluate(() => Reflect.get(window, 'captureResizes'))).toBe(0);
  await tap(worker, tabId, role('Cancel'));

  const openingList = page.context().waitForEvent('page');
  await tap(worker, tabId, role('Open list'));
  const list = await openingList;
  const label = 'Phone · 393 px · iPhone';
  await expect(list.getByText(label, { exact: true })).toBeVisible();
  await expect(list.getByRole('img', { name: 'Screenshot for comment 1' })).toBeVisible();
  await list.context().grantPermissions(['clipboard-read'], { origin: new URL(page.url()).origin });
  await list.getByRole('button', { name: 'Copy as Markdown', exact: true }).click();
  await expect(list.getByText('Markdown copied.')).toBeVisible();
  await page.bringToFront();
  expect((await readClipboard(page))['text/plain']).toContain(label);
  await list.bringToFront();
  await list.getByRole('button', { name: 'Copy with screenshots', exact: true }).click();
  await expect(list.getByText('Copied with screenshots.')).toBeVisible();
  await page.bringToFront();
  expect((await readClipboard(page))['text/html']).toContain(label);
  await list.bringToFront();
  const download = list.waitForEvent('download');
  await list.getByRole('button', { name: 'Save as HTML file', exact: true }).click();
  const path = await (await download).path();
  expect(await readFile(path!, 'utf8')).toContain(label);
  await list.screenshot({ path: testInfo.outputPath('phone-comment-list.png') });
  await list.close();

  await tap(worker, tabId, role('Desktop view'));
  await expect(page.getByRole('heading', { name: 'Desktop page from server' })).toBeVisible();
  await expect(role('Phone view')).toBeEnabled();
  await expect.poll(() => extensionAttached(worker, tabId)).toBe(false);
});

test('keeps a draft when leaving Phone view and remembers the Android preset', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  const preset = page.getByRole('combobox', { name: 'Phone preset' });
  await preset.selectOption('android');
  await expect(preset).toHaveValue('android');
  await expect(role('Phone view')).toBeEnabled();
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await expect.poll(() => page.evaluate(() => navigator.userAgent)).toContain('Android');
  expect(await page.evaluate(() => innerWidth)).toBe(412);
  await tap(worker, tabId, page.locator('#target'), { x: 155, y: 110 });
  const editor = page.getByRole('textbox', { name: 'Comment 1', exact: true });
  await editor.fill('Keep this draft.');
  await tap(worker, tabId, role('Desktop view'));
  await expect(role('Phone view')).toBeEnabled();
  await expect(editor).toHaveValue('Keep this draft.');
  await expect(page.getByText('Desktop view is on. Reload when you’re ready.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mobile page from server' })).toBeVisible();
  await expect.poll(() => extensionAttached(worker, tabId)).toBe(false);
  await role('Phone view').click();
  await expect(page.getByText('Save or cancel your draft before changing Phone view.')).toBeVisible();
  await expect(editor).toHaveValue('Keep this draft.');
  await role('Cancel').click();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Desktop page from server' })).toBeVisible();
  await clickChromeAction(page.context(), worker, page);
  await expect(preset).toHaveValue('android');
});

test('keeps emulation across sites, waits for a new toolbar grant, and detaches on close', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  const toolbar = page.getByRole('toolbar', { name: 'Site Comments' });
  expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(55);
  await expect(role('Move toolbar to bottom')).toHaveAttribute('title', 'Move toolbar to bottom');
  await tap(worker, tabId, role('Move toolbar to bottom'));
  await expect(role('Move toolbar to top')).toBeVisible();
  expect((await toolbar.boundingBox())!.y).toBeGreaterThan(780);
  await phoneTouch(worker, tabId, 'touchStart', [{ x: 120, y: 560 }]);
  for (const y of [535, 510, 475, 450]) await phoneTouch(worker, tabId, 'touchMove', [{ x: 120, y }]);
  await phoneTouch(worker, tabId, 'touchEnd', []);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  expect(await page.evaluate(() => (window as unknown as { pageTouches: unknown }).pageTouches))
    .toEqual({ touchstart: 0, touchend: 0 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Mobile page from server' })).toBeVisible();
  await expect(role('Move toolbar to top')).toBeVisible();
  expect((await toolbar.boundingBox())!.y).toBeGreaterThan(780);
  await expect(role('Desktop view')).toBeEnabled();
  await page.evaluate(() => scrollTo(0, 0));
  await tap(worker, tabId, role('Use the page'));
  await tap(worker, tabId, page.getByRole('link', { name: 'Next page on this site' }));
  await expect(page).toHaveURL(/page=next/);
  await expect(page.getByRole('heading', { name: 'Mobile page from server' })).toBeVisible();
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, role('Use the page'));
  await tap(worker, tabId, page.getByRole('link', { name: 'Visit a different site' }));
  await expect(page).toHaveURL(/localhost/);
  await expect(page.getByRole('heading', { name: 'Mobile page from server' })).toBeVisible();
  await expect(role('Desktop view')).toBeHidden();
  await clickChromeAction(page.context(), worker, page);
  await expect(role('Desktop view')).toBeEnabled();
  await page.close();
  await expect.poll(() => worker.evaluate(async id => (await chrome.debugger.getTargets()).some(target => target.tabId === id), tabId))
    .toBe(false);
});

interface ReloadGate {
  reloadPaused: Promise<void>;
  releaseReload: () => void;
}

async function holdReload(worker: Worker): Promise<{ requested: () => Promise<void>; release: () => Promise<void> }> {
  await worker.evaluate(() => {
    const state = globalThis as typeof globalThis & ReloadGate;
    let paused!: () => void;
    state.reloadPaused = new Promise<void>(resolve => { paused = resolve; });
    const gate = new Promise<void>(resolve => { state.releaseReload = resolve; });
    const reload = chrome.tabs.reload.bind(chrome.tabs);
    chrome.tabs.reload = (async (tabId: number) => {
      chrome.tabs.reload = reload;
      paused();
      await gate;
      return reload(tabId);
    }) as typeof chrome.tabs.reload;
  });
  return {
    requested: () => worker.evaluate(() => (globalThis as typeof globalThis & ReloadGate).reloadPaused),
    release: () => worker.evaluate(() => (globalThis as typeof globalThis & ReloadGate).releaseReload()),
  };
}

async function expectReadOnlyDuringReload(cdp: CDPSession): Promise<void> {
  const readEditor = async () => {
    const { result } = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const input = document.querySelector('[data-site-comments]').shadowRoot.querySelector('textarea');
        input.focus();
        return { readOnly: input.readOnly, value: input.value };
      })()`,
      returnByValue: true,
    });
    return result.value;
  };
  expect(await readEditor()).toEqual({ readOnly: true, value: 'Original text' });
  await cdp.send('Input.insertText', { text: ' should be blocked' });
  expect(await readEditor()).toEqual({ readOnly: true, value: 'Original text' });
}

test('locks a saved editor while either mode is waiting for a document reload', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('textbox', { name: 'Comment 1', exact: true });
  await page.locator('#target').click({ position: { x: 155, y: 110 } });
  await editor.fill('Original text');
  await role('Save').click();
  await expect(editor).toBeHidden();
  await role('Comment 1').click();
  const cdp = await page.context().newCDPSession(page);

  const entering = await holdReload(worker);
  const entryClick = role('Phone view').click();
  try {
    await entering.requested();
    await expectReadOnlyDuringReload(cdp);
  } finally {
    await entering.release();
  }
  await entryClick;
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, role('Comment 1'));
  await expect(editor).toHaveValue('Original text');

  const leaving = await holdReload(worker);
  const exitTap = tap(worker, tabId, role('Desktop view'));
  try {
    await leaving.requested();
    await expectReadOnlyDuringReload(cdp);
  } finally {
    await leaving.release();
  }
  await exitTap;
  await cdp.detach();
  await expect(role('Phone view')).toBeEnabled();
  await role('Comment 1').click();
  await expect(editor).toHaveValue('Original text');
});

test('recovers Phone view after Chrome stops the service worker', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await worker.evaluate(() => Reflect.set(globalThis, 'workerStopProbe', true));

  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
  } finally {
    await cdp.detach();
  }
  await page.reload();
  const activeWorker = () => page.context().serviceWorkers().find(candidate => candidate.url() === worker.url());
  await expect.poll(async () => {
    const candidate = activeWorker();
    if (!candidate) return 'stopped';
    return candidate.evaluate(() => Reflect.has(globalThis, 'workerStopProbe') ? 'old' : 'restarted').catch(() => 'stopped');
  }).toBe('restarted');
  await expect(role('Desktop view')).toBeEnabled();
  const recovered = activeWorker()!;
  await tap(recovered, tabId, role('Desktop view'));
  await expect(page.getByRole('heading', { name: 'Desktop page from server' })).toBeVisible();
  await expect.poll(() => extensionAttached(recovered, tabId)).toBe(false);
});

test('keeps Phone view active after moving the tab and closing its old window', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await worker.evaluate(async id => {
    const before = await chrome.tabs.get(id);
    await chrome.windows.create({ tabId: id, type: 'normal', width: 1150, height: 1050 });
    const remaining = await chrome.windows.getAll();
    if (remaining.some(window => window.id === before.windowId)) await chrome.windows.remove(before.windowId);
  }, tabId);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Mobile page from server' })).toBeVisible();
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, role('Done'));
  await expect(page.getByRole('heading', { name: 'Desktop page from server' })).toBeVisible();
  await expect(page.getByRole('toolbar', { name: 'Site Comments' })).toBeHidden();
  await expect.poll(() => extensionAttached(worker, tabId)).toBe(false);
});

test('a saved pin cannot reopen its editor while Chrome is applying phone metrics', async ({ setupPhone }) => {
  const { page, worker } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('textbox', { name: 'Comment 1', exact: true });
  await page.locator('#target').click({ position: { x: 155, y: 110 } });
  await editor.fill('Original text');
  await role('Save').click();
  await expect(editor).toBeHidden();

  await worker.evaluate(() => {
    const state = globalThis as typeof globalThis & {
      phoneMetricsPaused?: Promise<void>;
      releasePhoneMetrics?: () => void;
    };
    let paused!: () => void;
    state.phoneMetricsPaused = new Promise<void>(resolve => { paused = resolve; });
    const gate = new Promise<void>(resolve => { state.releasePhoneMetrics = resolve; });
    const send = chrome.debugger.sendCommand.bind(chrome.debugger);
    chrome.debugger.sendCommand = (async (target: chrome.debugger.Debuggee, method: string, params?: object) => {
      const result = await send(target, method, params);
      if (method === 'Emulation.setDeviceMetricsOverride') {
        chrome.debugger.sendCommand = send;
        paused();
        await gate;
      }
      return result;
    }) as typeof chrome.debugger.sendCommand;
  });

  await role('Phone view').click();
  try {
    await worker.evaluate(() => (globalThis as typeof globalThis & { phoneMetricsPaused: Promise<void> }).phoneMetricsPaused);
    await role('Comment 1').click();
    await expect(editor).toBeHidden();
    await page.keyboard.type('This must never open a draft');
    await expect(editor).toBeHidden();
  } finally {
    await worker.evaluate(() => (globalThis as typeof globalThis & { releasePhoneMetrics: () => void }).releasePhoneMetrics());
  }
  await expect(role('Desktop view')).toBeEnabled();
  const stored = await worker.evaluate(async () => {
    const keys = (await chrome.storage.local.getKeys()).filter(key => key.startsWith('site-comments:comment:'));
    return Object.values(await chrome.storage.local.get(keys));
  });
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ text: 'Original text' });
});

test('choosing Stay in either direction unlocks the toolbar when no reload starts', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => {
    document.documentElement.dataset.original = 'yes';
    window.addEventListener('beforeunload', event => {
      event.preventDefault();
      event.returnValue = '';
    });
  });
  // Simulate a stray loading event clearing the worker's watchdog. The
  // outgoing document still has to release its own editor lock.
  await worker.evaluate(() => {
    const send = chrome.tabs.sendMessage.bind(chrome.tabs);
    chrome.tabs.sendMessage = (async (tabId: number, message: { type?: string }, options?: chrome.tabs.MessageSendOptions) => {
      if (message.type === 'site-comments:phone-reload-failed') return;
      return send(tabId, message, options);
    }) as typeof chrome.tabs.sendMessage;
  });
  const stay = async (activate: () => Promise<void>) => {
    const handled = page.waitForEvent('dialog').then(async dialog => {
      expect(dialog.type()).toBe('beforeunload');
      await dialog.dismiss();
    });
    await Promise.all([handled, activate()]);
    await expect(page.getByText('Reload when you’re ready.', { exact: true })).toBeVisible({ timeout: 8_000 });
    await expect(page.locator('html')).toHaveAttribute('data-original', 'yes');
  };

  await stay(() => role('Phone view').click());
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, page.locator('#target'), { x: 155, y: 110 });
  await expect(page.getByRole('textbox', { name: 'Comment 1', exact: true })).toBeVisible();
  await tap(worker, tabId, role('Cancel'));

  await stay(() => tap(worker, tabId, role('Desktop view')));
  await expect(role('Phone view')).toBeEnabled();
  await expect.poll(() => extensionAttached(worker, tabId)).toBe(false);
  await page.locator('#target').click({ position: { x: 155, y: 110 } });
  await expect(page.getByRole('textbox', { name: 'Comment 1', exact: true })).toBeVisible();
});

test('Done closes the overlay and detaches before the reload watchdog expires', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await page.evaluate(() => {
    window.addEventListener('beforeunload', event => {
      event.preventDefault();
      event.returnValue = '';
    });
  });
  page.on('dialog', dialog => void dialog.dismiss());
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeDisabled();
  await tap(worker, tabId, role('Done'));
  await expect(page.getByRole('toolbar', { name: 'Site Comments' })).toBeHidden();
  await expect.poll(() => extensionAttached(worker, tabId)).toBe(false);
});

test('leaving after a slow Chrome prompt restores the desktop overlay', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await page.evaluate(() => window.addEventListener('beforeunload', event => {
    event.preventDefault();
    event.returnValue = '';
  }));
  const accept = page.waitForEvent('dialog').then(async dialog => {
    expect(dialog.type()).toBe('beforeunload');
    await new Promise(resolve => setTimeout(resolve, 4_200));
    await dialog.accept();
  });
  await Promise.all([tap(worker, tabId, role('Desktop view')), accept]);
  await expect(page.getByRole('heading', { name: 'Desktop page from server' })).toBeVisible();
  await expect(role('Phone view')).toBeEnabled();
  await expect.poll(() => extensionAttached(worker, tabId)).toBe(false);
});

test('the Chrome action cannot detach a phone tab while its screenshot is queued', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, page.locator('#target'), { x: 155, y: 110 });
  await page.getByRole('textbox', { name: 'Comment 1', exact: true }).fill('Keep the phone frame');
  await worker.evaluate(() => (globalThis as typeof globalThis & {
    holdCaptureQueueForTest: () => Promise<void>;
  }).holdCaptureQueueForTest());
  try {
    await tap(worker, tabId, role('Save'));
    await expect(page.getByRole('toolbar', { name: 'Site Comments' })).toBeHidden();
    await clickChromeAction(page.context(), worker, page);
    expect(await extensionAttached(worker, tabId)).toBe(true);
  } finally {
    await worker.evaluate(() => (globalThis as typeof globalThis & {
      releaseCaptureQueueForTest: () => void;
    }).releaseCaptureQueueForTest());
  }
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, role('Comment 1'));
  const shot = await page.getByRole('img', { name: 'Screenshot for comment 1' }).getAttribute('src');
  expect(await inspectShot(page, shot!)).toMatchObject({ width: 1074, height: 642 });
});

test('keeps the editor controls above the bottom phone toolbar', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, role('Move toolbar to bottom'));
  await page.locator('#target').evaluate((target: HTMLElement) => { target.style.top = '600px'; });
  await tap(worker, tabId, page.locator('#target'), { x: 155, y: 10 });
  const toolbar = await page.getByRole('toolbar', { name: 'Site Comments' }).boundingBox();
  for (const name of ['Save', 'Cancel']) {
    const control = await role(name).boundingBox();
    expect(control!.y + control!.height).toBeLessThan(toolbar!.y);
  }
  await tap(worker, tabId, role('Cancel'));
  await expect(page.getByRole('textbox', { name: 'Comment 1', exact: true })).toBeHidden();
});

test('captures a pin near the bottom of the emulated viewport in a short Chrome window', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await worker.evaluate(async id => {
    const { windowId } = await chrome.tabs.get(id);
    await chrome.windows.update(windowId, { width: 950, height: 620 });
  }, tabId);
  await expect(page.getByText('Enlarge the Chrome window to see the full phone view.')).toBeVisible();
  await page.locator('#target').evaluate((target: HTMLElement) => {
    target.style.top = '740px';
    target.style.height = '84px';
  });
  await tap(worker, tabId, page.locator('#target'));
  await page.getByRole('textbox', { name: 'Comment 1', exact: true }).fill('Near the bottom');
  await tap(worker, tabId, role('Save'));
  await expect(page.getByRole('textbox', { name: 'Comment 1', exact: true })).toBeHidden();
  const shot = await worker.evaluate(async () => {
    const key = (await chrome.storage.local.getKeys()).find(key => key.startsWith('site-comments:shot:'));
    return key ? (await chrome.storage.local.get(key))[key] as string : '';
  });
  const pixels = await inspectShot(page, shot);
  expect(pixels).toMatchObject({ width: 1074, height: 600 });
  expect(pixels.green).toBeGreaterThan(190_000);
});

test('Done after staying on Desktop view does not reopen the overlay on reload', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await page.evaluate(() => {
    window.onbeforeunload = event => {
      event.preventDefault();
      event.returnValue = '';
    };
  });
  const stay = page.waitForEvent('dialog', { timeout: 8_000 }).then(async dialog => {
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
  });
  await Promise.all([stay, tap(worker, tabId, role('Desktop view'))]);
  await page.evaluate(() => { window.onbeforeunload = null; });
  await expect(role('Phone view')).toBeEnabled();
  await role('Done').click();
  await expect(page.getByRole('toolbar', { name: 'Site Comments' })).toBeHidden();
  const pending = await worker.evaluate(async id => (await chrome.storage.session.getKeys()).includes(
    'site-comments:desktop-restore:' + id,
  ), tabId);
  expect(pending).toBe(false);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Desktop page from server' })).toBeVisible();
  await expect(page.getByRole('toolbar', { name: 'Site Comments' })).toBeHidden();
});

test('keeps the old editor locked past five seconds after Leave during a slow server reload', async ({ setupPhone }) => {
  const { page, worker, tabId } = await setupPhone();
  const role = (name: string) => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('textbox', { name: 'Comment 1', exact: true });
  await role('Phone view').click();
  await expect(role('Desktop view')).toBeEnabled();
  await tap(worker, tabId, page.locator('#target'), { x: 155, y: 110 });
  await editor.fill('Saved before the slow reload');
  await tap(worker, tabId, role('Save'));
  await expect(editor).toBeHidden();
  await tap(worker, tabId, role('Comment 1'));
  await page.context().addCookies([{ name: 'slow-phone-reload', value: '1', url: page.url() }]);
  await page.evaluate(() => {
    window.addEventListener('beforeunload', event => {
      event.preventDefault();
      event.returnValue = '';
      setTimeout(() => {
        const root = document.querySelector('[data-site-comments]')?.shadowRoot;
        const text = root?.querySelector('textarea');
        console.info('slow-reload editor ' + JSON.stringify({ readOnly: text?.readOnly, value: text?.value }));
      }, 5_800);
    });
  });

  const observation = page.waitForEvent('console', {
    predicate: message => message.text().startsWith('slow-reload editor '),
    timeout: 9_000,
  });
  const leave = page.waitForEvent('dialog', { timeout: 8_000 }).then(async dialog => {
    expect(dialog.type()).toBe('beforeunload');
    await dialog.accept();
  });
  const [report] = await Promise.all([observation, leave, tap(worker, tabId, role('Desktop view'))]);
  expect(JSON.parse(report.text().replace('slow-reload editor ', ''))).toEqual({
    readOnly: true, value: 'Saved before the slow reload',
  });
  await expect(page.getByRole('heading', { name: 'Desktop page from server' })).toBeVisible();
  await expect(role('Phone view')).toBeEnabled();
});
