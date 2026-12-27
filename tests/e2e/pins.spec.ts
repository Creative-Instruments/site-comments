import { chromium, expect, test as base } from '@playwright/test';
import type { BrowserContext, Locator, Page, Worker } from '@playwright/test';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

interface Extension {
  context: BrowserContext;
  worker: Worker;
  url: string;
  otherUrl: string;
}

const test = base.extend<{ extension: Extension }, { testFiles: Pick<Extension, 'url' | 'otherUrl'> & { folder: string } }>({
  testFiles: [async ({}, use) => {
    const folder = await mkdtemp(join(tmpdir(), 'site-comments-'));
    const serveFixture = (request: IncomingMessage, response: ServerResponse) => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      const pdf = path === '/inline';
      const page = pdf ? 'review.pdf' : path === '/another.html' || path === '/view-switch.html'
        ? path.slice(1)
        : 'review.html';
      const contentType = pdf ? 'application/pdf' : 'text/html; charset=utf-8';
      void readFile(new URL(`../pages/${page}`, import.meta.url)).then(
        (body) => response.writeHead(200, { 'Content-Type': contentType }).end(body),
        () => response.writeHead(500).end(),
      );
    };
    const servers = [createServer(serveFixture), createServer(serveFixture)];
    try {
      const stdio = await promisify(execFile)(process.execPath, ['scripts/build.mjs', '--test', join(folder, 'dist')]);
      if (stdio.stderr) process.stderr.write(stdio.stderr);
      const [url, otherUrl] = await Promise.all(servers.map(async (server) => {
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', resolve);
        });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Could not start the local test server.');
        return `http://127.0.0.1:${address.port}`;
      }));
      await use({ folder, url, otherUrl });
    } finally {
      for (const server of servers) server.close();
      await rm(folder, { recursive: true, force: true });
    }
  }, { scope: 'worker' }],

  extension: async ({ testFiles }, use, testInfo) => {
    const profile = await mkdtemp(join(testFiles.folder, 'profile-'));
    const dist = join(testFiles.folder, 'dist');
    const context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      headless: true,
      viewport: { width: 1100, height: 750 },
      args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    });
    try {
      const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      await use({ context, worker, url: testFiles.url, otherUrl: testFiles.otherUrl });
      if (testInfo.status !== testInfo.expectedStatus) {
        await testInfo.attach('extension-worker', { body: worker.url(), contentType: 'text/plain' });
      }
    } finally {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    }
  },
});

async function toggle(extension: Extension, page: Page): Promise<void> {
  await page.bringToFront();
  await extension.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const testGlobal = globalThis as typeof globalThis & {
      toggleCommentModeForTest: (tabId: number) => Promise<void>;
    };
    await testGlobal.toggleCommentModeForTest(tab.id!);
  });
}

const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Site Comments' });
const pins = (page: Page) => page.locator('[data-site-comments] .pin:not(.draft)');
const pin = (page: Page, number: number) => page.getByRole('button', { name: `Comment ${number}`, exact: true });
const textbox = (page: Page) => page.locator('[data-site-comments] textarea');

async function start(extension: Extension, path = '/review.html', origin = extension.url): Promise<Page> {
  const page = await extension.context.newPage();
  await page.goto(origin + path);
  await toggle(extension, page);
  await expect(toolbar(page)).toBeVisible();
  return page;
}

async function draft(page: Page, target: string, text: string): Promise<void> {
  await page.locator(target).click({ position: { x: 32, y: 22 } });
  await textbox(page).fill(text);
}

async function save(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(textbox(page)).toBeHidden();
}

async function center(control: Locator): Promise<{ x: number; y: number }> {
  const box = await control.boundingBox();
  if (!box) throw new Error('Expected a visible pin.');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('numbers pins across pages, prevents link navigation and restores locations after reload', async ({ extension }) => {
  const first = await start(extension);
  await draft(first, '#heading', 'Change heading');
  await expect(first.getByRole('textbox', { name: 'Comment 1' })).toBeFocused();
  await save(first);
  await draft(first, '#second', 'Check link');
  await save(first);
  await expect(first).toHaveURL(extension.url + '/review.html');
  await expect(pins(first)).toHaveText(['2', '1']);
  const firstPoint = await center(pin(first, 1));
  const secondPoint = await center(pin(first, 2));

  const another = await start(extension, '/another.html');
  await draft(another, '#heading', 'Change this heading as well');
  await save(another);
  await expect(pin(another, 3)).toBeVisible();

  await first.reload();
  await expect(toolbar(first)).toHaveCount(0);
  await toggle(extension, first);
  await expect(pin(first, 1)).toBeVisible();
  await expect(pin(first, 2)).toBeVisible();
  expect(await center(pin(first, 1))).toEqual(firstPoint);
  expect(await center(pin(first, 2))).toEqual(secondPoint);
});

test('cancels drafts, edits and deletes a pin, and opens the list', async ({ extension }) => {
  const page = await start(extension);
  await draft(page, '#heading', 'Discard with Escape');
  await page.keyboard.press('Escape');
  await expect(textbox(page)).toBeHidden();
  await expect(page.locator('.pin.draft')).toBeHidden();

  await draft(page, '#heading', 'Discard with Cancel');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(pins(page)).toHaveCount(0);

  await draft(page, '#heading', 'Original');
  await save(page);
  await pin(page, 1).click();
  await expect(textbox(page)).toHaveValue('Original');
  await textbox(page).fill('Revised');
  await save(page);

  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(toolbar(page)).toHaveCount(0);
  await toggle(extension, page);
  await pin(page, 1).click();
  await expect(textbox(page)).toHaveValue('Revised');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(pins(page)).toHaveCount(0);

  await draft(page, '#heading', 'Keep next number');
  await save(page);
  await expect(pin(page, 2)).toBeVisible();
  const [list] = await Promise.all([
    extension.context.waitForEvent('page'),
    page.getByRole('button', { name: 'Open list' }).click(),
  ]);
  await expect(list.getByRole('heading', { name: new URL(extension.url).host, exact: true })).toBeVisible();
  await expect(list.getByRole('heading', { name: '#2' })).toBeVisible();
  await expect(list.getByText('Keep next number')).toBeVisible();
  await toggle(extension, page);
  await expect(toolbar(page)).toHaveCount(0);
});

test('hides and restores a pin with its tab, follows scrolling and resizing, and hides when removed', async ({ extension }) => {
  const page = await start(extension);
  await draft(page, '#inside', 'Inside tab');
  await save(page);
  const savedPin = pin(page, 1);
  const original = await center(savedPin);

  await page.evaluate(() => { document.getElementById('hide-tab')!.click(); });
  // Site click handlers are suppressed in comment mode.
  await expect(savedPin).toBeVisible();
  await page.evaluate(() => { document.getElementById('part')!.hidden = true; });
  await expect(savedPin).toBeHidden();
  await page.evaluate(() => { document.getElementById('part')!.hidden = false; });
  await expect(savedPin).toBeVisible();
  expect(await center(savedPin)).toEqual(original);

  await page.evaluate(() => window.scrollTo(0, 100));
  await expect.poll(async () => (await center(savedPin)).y).toBe(original.y - 100);
  await page.setViewportSize({ width: 800, height: 650 });
  await expect.poll(async () => (await center(savedPin)).x).toBeLessThan(original.x);
  await page.evaluate(() => document.getElementById('inside')!.remove());
  await expect(savedPin).toBeHidden();
});

test('assigns distinct saved numbers when two tabs submit concurrently', async ({ extension }) => {
  const first = await start(extension);
  const second = await start(extension, '/another.html');
  await draft(first, '#heading', 'One');
  await draft(second, '#heading', 'Two');
  await Promise.all([
    first.getByRole('button', { name: 'Save', exact: true }).click(),
    second.getByRole('button', { name: 'Save', exact: true }).click(),
  ]);
  await expect(pins(first)).toHaveCount(1);
  await expect(pins(second)).toHaveCount(1);
  const numbers = await Promise.all([pins(first).textContent(), pins(second).textContent()]);
  expect(numbers.sort()).toEqual(['1', '2']);
});

test('raises an active pin above another pin at the same point', async ({ extension }) => {
  const first = await start(extension);
  const second = await start(extension);
  await draft(first, '#heading', 'First note at this point');
  await draft(second, '#heading', 'Second note at this point');
  await first.bringToFront();
  await save(first);
  await second.bringToFront();
  await save(second);

  const activePin = pin(second, 2);
  await expect(activePin).toBeVisible();
  expect(await center(activePin)).toEqual(await center(pin(second, 1)));
  await activePin.press('Enter');
  await expect(textbox(second)).toHaveValue('Second note at this point');
  await expect(activePin).toHaveAttribute('aria-current', 'true');
  const topPin = await activePin.evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    const shadow = element.getRootNode() as ShadowRoot;
    return shadow.elementFromPoint(x + width / 2, y + height / 2)?.getAttribute('aria-label');
  });
  expect(topPin).toBe('Comment 2');
});

test('reattaches a pin when a new element matches the saved selector', async ({ extension }) => {
  const page = await start(extension);
  await draft(page, '#heading', 'On the heading');
  await save(page);
  const savedPin = pin(page, 1);
  await expect(savedPin).toBeVisible();
  const original = await center(savedPin);

  await page.locator('#heading').evaluate((element) => {
    const replacement = element.cloneNode(true) as HTMLElement;
    replacement.style.marginLeft = '120px';
    element.replaceWith(replacement);
  });

  await expect.poll(() => center(savedPin)).toEqual({ x: original.x + 120, y: original.y });
});

test('hides a pin when a removed list item leaves a different sibling at its selector', async ({ extension }) => {
  const page = await start(extension);
  await page.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `
      <ol id="siblings">
        <li style="height: 44px">First</li>
        <li style="height: 44px">Target</li>
        <li style="height: 44px; margin-left: 100px">Third</li>
      </ol>`);
  });
  await draft(page, '#siblings > li:nth-of-type(2)', 'On the second list item');
  await save(page);
  const savedPin = pin(page, 1);
  await expect(savedPin).toBeVisible();
  await page.locator('#siblings > li:nth-of-type(2)').evaluate((element) => element.remove());
  await expect(page.locator('#siblings > li:nth-of-type(2)')).toHaveText('Third');
  await expect(savedPin).toBeHidden();
});

test('keeps tracking the same element as its text changes and checks its identity on reopening', async ({ extension }) => {
  const page = await start(extension);
  await draft(page, '#heading', 'Pinned on the first visit');
  await save(page);
  const savedPin = pin(page, 1);
  await expect(savedPin).toBeVisible();
  const original = await center(savedPin);

  await page.locator('#heading').evaluate((element: HTMLElement) => {
    element.textContent = 'Updated heading';
    element.style.marginLeft = '120px';
  });
  await expect.poll(() => center(savedPin)).toEqual({ x: original.x + 120, y: original.y });

  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await toggle(extension, page);
  await expect(pins(page)).toHaveCount(1);
  await expect(savedPin).toBeHidden();
});

for (const { label, params } of [
  { label: 'removes its selector', params: 'variant=replace' },
  { label: 'reuses its selector', params: 'variant=replace&reuse-selector' },
]) {
  test(`hides a pin when an in-page tab ${label} and restores it on return`, async ({ extension }) => {
    const page = await start(extension, `/view-switch.html?${params}`);
    await draft(page, '#view-a-target', 'Review view A');
    await save(page);
    const savedPin = pin(page, 1);
    const original = await center(savedPin);

    await page.getByRole('button', { name: 'Use the page', exact: true }).click();
    await page.getByRole('button', { name: 'Show view B', exact: true }).click();
    await expect(page.getByText('View B content', { exact: true })).toBeVisible();
    await expect(savedPin).toBeHidden();

    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await toggle(extension, page);
    await expect(pins(page)).toHaveCount(1);
    await expect(savedPin).toBeHidden();

    await page.getByRole('button', { name: 'Use the page', exact: true }).click();
    await page.getByRole('button', { name: 'Show view A', exact: true }).click();
    await expect(savedPin).toBeVisible();
    expect(await center(savedPin)).toEqual(original);
  });
}

test('shows only the current hash view’s pins for identical controls, including after a reload', async ({ extension }) => {
  const page = await start(extension, '/view-switch.html?variant=hash&identical-control#tab1');
  await draft(page, '#repeat-target', 'Review view A');
  await save(page);
  await page.getByRole('button', { name: 'Use the page', exact: true }).click();
  await page.getByRole('button', { name: 'Show view B', exact: true }).click();
  await expect(page).toHaveURL(/#tab2$/);
  await expect(pin(page, 1)).toBeHidden();

  await page.getByRole('button', { name: 'Back to commenting', exact: true }).click();
  await draft(page, '#repeat-target', 'Review view B');
  await save(page);
  await expect(pin(page, 2)).toBeVisible();
  await expect(pin(page, 1)).toBeHidden();

  await page.reload();
  await toggle(extension, page);
  await expect(pin(page, 2)).toBeVisible();
  await expect(pin(page, 1)).toBeHidden();

  await page.getByRole('button', { name: 'Use the page', exact: true }).click();
  await page.getByRole('button', { name: 'Show view A', exact: true }).click();
  await expect(page).toHaveURL(/#tab1$/);
  await expect(pin(page, 1)).toBeVisible();
  await expect(pin(page, 2)).toBeHidden();
});

test('rechecks a pin on the container when its children are replaced', async ({ extension }) => {
  const page = await start(extension, '/view-switch.html?variant=replace');
  await page.locator('#views').click({ position: { x: 32, y: 190 } });
  await textbox(page).fill('Review the panel container');
  await save(page);
  await expect(pin(page, 1)).toBeVisible();
  const original = await center(pin(page, 1));

  await page.getByRole('button', { name: 'Use the page', exact: true }).click();
  await page.getByRole('button', { name: 'Show view B', exact: true }).click();
  await expect(page.getByText('View B content', { exact: true })).toBeVisible();
  await expect(pin(page, 1)).toBeHidden();

  await page.getByRole('button', { name: 'Show view A', exact: true }).click();
  await expect(pin(page, 1)).toBeVisible();
  expect(await center(pin(page, 1))).toEqual(original);
});

test('keeps a pin on a list container when the page prepends an item', async ({ extension }) => {
  const page = await start(extension);
  await page.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', '<ul id="feed" style="padding-top: 32px"><li>Original item</li></ul>');
  });
  await draft(page, '#feed', 'Review this list');
  await save(page);
  await expect(pin(page, 1)).toBeVisible();
  const original = await center(pin(page, 1));

  await page.locator('#feed').evaluate((list) => {
    list.insertAdjacentHTML('afterbegin', '<li>New item</li>');
  });
  await expect(page.locator('#feed > li').first()).toHaveText('New item');
  await expect.poll(async () => (await center(pin(page, 1))).y).toBeGreaterThan(original.y);
});

for (const { label, startUrl } of [
  { label: 'hash', startUrl: '/view-switch.html?variant=hash#tab1' },
  { label: 'path', startUrl: '/view-switch.html?variant=push' },
]) {
  test(`keeps a draft visible and redirects placement clicks back to it after a ${label} change`, async ({ extension }) => {
    const page = await start(extension, startUrl);
    const note = page.getByText('This spot isn’t visible in this view.', { exact: false });
    await draft(page, '#view-a-target', 'Keep this unfinished comment');
    await page.getByRole('button', { name: 'Use the page', exact: true }).click();
    await page.getByRole('button', { name: 'Show view B', exact: true }).click();
    await expect(note).toBeVisible();
    await expect(textbox(page)).toBeVisible();
    await expect(textbox(page)).toHaveValue('Keep this unfinished comment');
    await expect(page.locator('.pin.draft')).toBeHidden();

    await page.getByRole('button', { name: 'Back to commenting', exact: true }).click();
    await page.locator('#view-b-target').click({ position: { x: 400, y: 30 } });
    await expect(textbox(page)).toBeFocused();
    await expect(textbox(page)).toHaveValue('Keep this unfinished comment');
    await page.getByRole('button', { name: 'Show view A', exact: true }).click({ modifiers: ['Alt'] });
    await expect(note).toBeHidden();
    await expect(page.locator('.pin.draft')).toBeVisible();
    await save(page);
    await expect(pin(page, 1)).toBeVisible();
  });
}

test('keeps unsaved edits available when the commented view changes', async ({ extension }) => {
  const page = await start(extension, '/view-switch.html?variant=hash#tab1');
  await draft(page, '#view-a-target', 'Saved comment');
  await save(page);
  await pin(page, 1).click();
  await textbox(page).fill('Unsaved update');
  await page.getByRole('button', { name: 'Use the page', exact: true }).click();
  await page.getByRole('button', { name: 'Show view B', exact: true }).click();
  await expect(page.getByText('This spot isn’t visible in this view.', { exact: false })).toBeVisible();
  await expect(textbox(page)).toHaveValue('Unsaved update');
  await save(page);

  await page.getByRole('button', { name: 'Show view A', exact: true }).click();
  await pin(page, 1).click();
  await expect(textbox(page)).toHaveValue('Unsaved update');
});

test('saves a draft to its original page after a same-document path change', async ({ extension }) => {
  const page = await start(extension, '/view-switch.html?variant=push');
  await draft(page, '#view-a-target', 'Save this on view A');
  await page.getByRole('button', { name: 'Use the page', exact: true }).click();
  await page.getByRole('button', { name: 'Show view B', exact: true }).click();
  await expect(page).toHaveURL(extension.url + '/another.html');
  await save(page);
  await expect(pins(page)).toHaveCount(0);
  const status = 'Saved. Go back to the original page to retake the screenshot.';
  await expect(toolbar(page).getByRole('status')).toHaveText(status);

  await page.getByRole('button', { name: 'Show view A', exact: true }).click();
  await expect(toolbar(page).getByText(status, { exact: true })).toBeHidden();
  await pin(page, 1).click();
  await expect(textbox(page)).toHaveValue('Save this on view A');
});

test('hides a pin when Option-click switches views while commenting', async ({ extension }) => {
  const page = await start(extension, '/view-switch.html?variant=replace');
  await draft(page, '#view-a-target', 'Review view A');
  await save(page);
  await page.getByRole('button', { name: 'Show view B', exact: true }).click({ modifiers: ['Alt'] });
  await expect(page.getByText('View B content', { exact: true })).toBeVisible();
  await expect(pin(page, 1)).toBeHidden();
  await expect(toolbar(page).getByRole('button', { name: 'Use the page', exact: true })).toBeVisible();
});

test('keeps typed keys from triggering a later page capture shortcut', async ({ extension }) => {
  const page = await start(extension);
  await page.evaluate(() => {
    for (const type of ['keydown', 'keypress', 'keyup']) {
      window.addEventListener(type, (event) => {
        if ((event as KeyboardEvent).key === '/') document.body.dataset.shortcutFired = 'true';
      }, { capture: true });
    }
  });
  await page.locator('#heading').click({ position: { x: 32, y: 22 } });
  await textbox(page).pressSequentially('/notes');
  await expect(textbox(page)).toHaveValue('/notes');
  expect(await page.locator('body').getAttribute('data-shortcut-fired')).toBeNull();

  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.keyboard.press('/');
  await expect(page.locator('body')).toHaveAttribute('data-shortcut-fired', 'true');
});

test('uses the page with pins in place and restores pin placement in this tab', async ({ extension }) => {
  const page = await start(extension);
  await draft(page, '#inside', 'Keep this pin visible');
  await save(page);
  const savedPin = pin(page, 1);
  const original = await center(savedPin);

  await expect(page.locator('#second')).toHaveCSS('cursor', 'crosshair');
  const usePage = toolbar(page).getByRole('button', { name: 'Use the page', exact: true, pressed: false });
  const backToCommenting = toolbar(page).getByRole('button', { name: 'Back to commenting', exact: true, pressed: true });
  await usePage.click();
  await expect(backToCommenting).toBeVisible();
  await expect(toolbar(page).getByText('Using the page', { exact: true })).toBeVisible();
  expect(await center(savedPin)).toEqual(original);
  await expect(page.locator('#second')).toHaveCSS('cursor', 'pointer');

  await page.locator('#hide-tab').hover();
  await expect(page.locator('#hide-tab:hover')).toBeVisible();
  await page.locator('#hide-tab').click();
  await expect(savedPin).toBeHidden();
  await expect(textbox(page)).toBeHidden();
  await page.locator('#show-tab').click();
  await expect(savedPin).toBeVisible();
  await page.mouse.move(800, 500);
  await page.mouse.wheel(0, 80);
  await expect.poll(async () => (await center(savedPin)).y).toBe(original.y - 80);
  await expect(pins(page)).toHaveCount(1);

  await savedPin.click();
  await expect(textbox(page)).toHaveValue('Keep this pin visible');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  const another = await start(extension, '/another.html');
  await expect(toolbar(another).getByRole('button', { name: 'Use the page', exact: true })).toBeVisible();
  await expect(toolbar(page).getByRole('button', { name: 'Back to commenting', exact: true })).toBeVisible();
  await page.bringToFront();

  await toolbar(page).getByRole('button', { name: 'Back to commenting', exact: true }).click();
  await expect(page.locator('#second')).toHaveCSS('cursor', 'crosshair');
  await page.locator('#second').click({ position: { x: 32, y: 22 } });
  await expect(textbox(page)).toBeVisible();
  await expect(page).toHaveURL(extension.url + '/review.html');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await toolbar(page).getByRole('button', { name: 'Use the page', exact: true }).click();
  await toggle(extension, page);
  await toggle(extension, page);
  await expect(toolbar(page).getByRole('button', { name: 'Use the page', exact: true })).toBeVisible();
  await toolbar(page).getByRole('button', { name: 'Use the page', exact: true }).click();
  await page.locator('#second').click({ position: { x: 32, y: 22 } });
  await expect(page).toHaveURL(extension.url + '/another.html');
});

async function addPageControls(page: Page): Promise<void> {
  await page.locator('body').evaluate((body) => {
    body.insertAdjacentHTML('beforeend', `
      <form aria-label="Page form" onsubmit="event.preventDefault(); this.dataset.submitted = 'true'">
        <label>Page text <input name="page-text"></label>
        <button type="submit">Submit page form</button>
      </form>
      <iframe title="Embedded page" srcdoc="<button onclick=&quot;this.textContent = 'Activated'&quot;>Activate</button>"></iframe>
    `);
  });
}

test('keeps unsaved text across the toggle while page and embedded controls work', async ({ extension }) => {
  const page = await start(extension);
  await addPageControls(page);
  await draft(page, '#heading', 'Keep my unfinished note');
  await expect(page.locator('iframe')).toHaveCSS('pointer-events', 'none');
  await toolbar(page).getByRole('button', { name: 'Use the page', exact: true }).click();
  await expect(page.locator('iframe')).toHaveCSS('pointer-events', 'auto');
  await expect(textbox(page)).toHaveValue('Keep my unfinished note');
  const input = page.getByRole('textbox', { name: 'Page text', exact: true });
  await input.click();
  await input.pressSequentially('Page input');
  await input.press('Escape');
  await expect(input).toHaveValue('Page input');
  await expect(textbox(page)).toHaveValue('Keep my unfinished note');
  await page.getByRole('button', { name: 'Submit page form' }).click();
  await expect(page.getByRole('form', { name: 'Page form' })).toHaveAttribute('data-submitted', 'true');
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: 'Activate', exact: true }).click();
  await expect(frame.getByRole('button', { name: 'Activated', exact: true })).toBeVisible();
  await toolbar(page).getByRole('button', { name: 'Back to commenting', exact: true }).click();
  await expect(textbox(page)).toBeVisible();
  await expect(textbox(page)).toHaveValue('Keep my unfinished note');
  await expect(pins(page)).toHaveCount(0);
});

test('passes an Option-click through without leaving comment mode', async ({ extension }) => {
  const page = await start(extension);
  await addPageControls(page);
  await page.getByRole('button', { name: 'Submit page form' }).click({ modifiers: ['Alt'] });
  await expect(page.getByRole('form', { name: 'Page form' })).toHaveAttribute('data-submitted', 'true');
  await expect(textbox(page)).toBeHidden();
  await expect(toolbar(page).getByRole('button', { name: 'Use the page', exact: true })).toBeVisible();
  const hideTab = page.locator('#hide-tab');
  await hideTab.evaluate((element) => {
    element.addEventListener('contextmenu', () => element.setAttribute('data-context-menu', 'opened'));
  });
  await hideTab.dispatchEvent('contextmenu', { button: 0, altKey: true, ctrlKey: true });
  await expect(hideTab).not.toHaveAttribute('data-context-menu', 'opened');
  await page.locator('#hide-tab').click();
  await expect(page.locator('#part')).toBeVisible();
  await expect(textbox(page)).toBeVisible();
  await expect(pins(page)).toHaveCount(0);
});

test('follows Option-clicked links in their intended tabs without downloading', async ({ extension }) => {
  const page = await start(extension);
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.url()));
  const link = page.getByRole('link', { name: 'Review this link' });
  await link.evaluate((element) => {
    element.setAttribute('target', '_blank');
    element.innerHTML = '<span>Review this link</span>';
  });
  const [opened] = await Promise.all([
    extension.context.waitForEvent('page'),
    link.getByText('Review this link').click({ modifiers: ['Alt'] }),
  ]);
  await expect(opened).toHaveURL(extension.url + '/another.html');
  await expect(page).toHaveURL(extension.url + '/review.html');
  await expect(textbox(page)).toBeHidden();

  await page.bringToFront();
  await link.evaluate((element) => element.removeAttribute('target'));
  await link.getByText('Review this link').click({ modifiers: ['Alt'] });
  await expect(page).toHaveURL(extension.url + '/another.html');
  expect(downloads).toEqual([]);
});

test('removes the old overlay and restores page clicks after an extension reload', async ({ extension }) => {
  const page = await start(extension);
  await draft(page, '#heading', 'Open when the extension reloads');
  await extension.worker.evaluate(() => chrome.runtime.reload()).catch((error: Error) => {
    if (!/Execution context was destroyed|Target page, context or browser has been closed/.test(error.message)) throw error;
  });

  await expect(page.locator('[data-site-comments]')).toHaveCount(0);
  await page.locator('#second').click();
  await expect(page).toHaveURL(extension.url + '/another.html');
});

test('opens the comment list when the toolbar cannot run on a Chrome page', async ({ extension }) => {
  const restricted = await extension.context.newPage();
  await restricted.goto('chrome://version');
  const [list] = await Promise.all([extension.context.waitForEvent('page'), toggle(extension, restricted)]);
  await expect(list.getByRole('heading', { name: 'All sites' })).toBeVisible();
  await expect(list.getByText('0 comments')).toBeVisible();
  await list.goto(`${list.url()}?site=`);
  await expect(list.getByRole('heading', { name: 'All sites' })).toBeVisible();
});

test('opens the site list for an inline PDF served at an ordinary web address', async ({ extension }) => {
  const pdf = await extension.context.newPage();
  await pdf.goto(extension.url + '/inline');
  const [list] = await Promise.all([extension.context.waitForEvent('page'), toggle(extension, pdf)]);
  await expect(list.getByRole('heading', { level: 1 })).toHaveText(new URL(extension.url).host);
});

test('updates the grouped list live and edits, filters and deletes comments', async ({ extension }) => {
  const first = await start(extension);
  await draft(first, '#heading', 'Original heading note');
  await save(first);
  const second = await start(extension, '/another.html');
  await draft(second, '#heading', 'Second page note');
  await save(second);

  const [list] = await Promise.all([
    extension.context.waitForEvent('page'),
    first.getByRole('button', { name: 'Open list' }).click(),
  ]);
  const groups = list.locator('.page-group');
  await expect(groups.locator('h2')).toHaveText([await first.title(), await second.title()]);
  await expect(groups.locator('a')).toHaveText([first.url(), second.url()]);
  await expect(list.locator('h3')).toHaveText(['#1', '#2']);

  await list.getByRole('button', { name: 'Edit comment 1' }).click();
  const edit = list.getByRole('textbox', { name: 'Comment text' });
  await edit.fill('Revised heading note');
  await first.bringToFront();
  await draft(first, '#second', 'Live addition');
  await save(first);
  await expect(list.locator('h3')).toHaveText(['#1', '#3', '#2']);
  await expect(edit).toHaveValue('Revised heading note');
  await list.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(list.getByText('Revised heading note')).toBeVisible();
  await pin(first, 1).click();
  await expect(textbox(first)).toHaveValue('Revised heading note');
  await first.getByRole('button', { name: 'Cancel' }).click();

  await list.getByRole('checkbox', { name: 'Done for comment 1' }).check();
  await expect(list.getByRole('checkbox', { name: 'Done for comment 1' })).toBeChecked();
  await list.getByRole('checkbox', { name: 'Hide done' }).check();
  await expect(list.getByText('2 of 3 shown')).toBeVisible();
  await expect(list.locator('h3')).toHaveText(['#3', '#2']);
  await list.getByRole('button', { name: 'Delete comment 3' }).click();
  await expect(list.getByText('1 of 2 shown')).toBeVisible();
  await expect(pin(first, 3)).toHaveCount(0);

  await expect(list.getByText('Second page note')).toBeVisible();
  await list.getByRole('button', { name: 'Edit comment 2' }).click();
  await edit.fill('Draft on a deleted comment');
  await pin(second, 2).click();
  await second.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(list.getByRole('status')).toHaveText('This comment was deleted in another tab.');
  await expect(edit).toHaveCount(0);
});

test('starts at 1 on each site and updates All sites while clearing one site or all sites', async ({ extension }, testInfo) => {
  const siteA = new URL(extension.url).host;
  const siteB = new URL(extension.otherUrl).host;
  const first = await start(extension);
  await draft(first, '#heading', 'First site note');
  await save(first);
  await expect(pin(first, 1)).toBeVisible();
  const second = await start(extension, '/review.html', extension.otherUrl);
  await draft(second, '#heading', 'Second site note');
  await save(second);
  await expect(pin(second, 1)).toBeVisible();

  const openList = async (page: Page) => {
    const [list] = await Promise.all([
      extension.context.waitForEvent('page'),
      page.getByRole('button', { name: 'Open list', exact: true }).click(),
    ]);
    return list;
  };
  const allSites = await openList(second);
  await expect(allSites.getByRole('heading', { level: 1 })).toHaveText(siteB);
  await expect(allSites.getByText('Second site note')).toBeVisible();
  await expect(allSites.getByText('First site note')).toHaveCount(0);
  await allSites.getByRole('link', { name: 'All sites' }).click();
  await expect(allSites.getByRole('heading', { level: 1 })).toHaveText('All sites');
  await expect(allSites.getByRole('heading', { level: 2 })).toHaveText([siteB, siteA]);
  await expect(allSites.getByText('2 sites · 2 comments')).toBeVisible();
  await expect(allSites.locator('.site-row time[datetime]')).toHaveCount(2);
  const firstRow = allSites.getByRole('link').filter({ has: allSites.getByRole('heading', { name: siteA, exact: true }) });
  await expect(firstRow).toContainText('1 comment · 1 not done');

  const firstList = await openList(first);
  await expect(firstList.getByRole('heading', { level: 1 })).toHaveText(siteA);
  await firstList.getByRole('checkbox', { name: 'Done for comment 1' }).check();
  await expect(firstRow).toContainText('1 comment · 0 not done');
  await allSites.setViewportSize({ width: 375, height: 812 });
  expect(await allSites.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await allSites.screenshot({ path: testInfo.outputPath('all-sites-375px.png') });
  await firstList.getByRole('checkbox', { name: 'Hide done' }).check();
  async function confirm(page: Page, button: string, message: string, accept: boolean) {
    const handled = page.waitForEvent('dialog').then(async (dialog) => {
      const actual = dialog.message();
      await (accept ? dialog.accept() : dialog.dismiss());
      expect(actual).toBe(message);
    });
    await Promise.all([handled, page.getByRole('button', { name: button, exact: true }).click()]);
  }

  const sitePrompt = `Delete 1 comment for ${siteA}, including hidden done comments? To keep a copy, choose Save as HTML file first. This cannot be undone.`;
  await confirm(firstList, 'Clear this site', sitePrompt, false);
  await expect(firstRow).toBeVisible();
  await confirm(firstList, 'Clear this site', sitePrompt, true);
  await expect(firstRow).toHaveCount(0);
  await expect(allSites.getByText('1 site · 1 comment')).toBeVisible();
  await expect(pin(first, 1)).toHaveCount(0);
  await expect(pin(second, 1)).toBeVisible();

  await first.bringToFront();
  await draft(first, '#heading', 'First site restarted');
  await save(first);
  await expect(pin(first, 1)).toBeVisible();
  await expect(allSites.getByRole('heading', { level: 2 })).toHaveText([siteA, siteB]);

  const allPrompt = 'Delete 2 comments across all sites? This cannot be undone.';
  await confirm(allSites, 'Clear all', allPrompt, false);
  await expect(allSites.getByText('2 sites · 2 comments')).toBeVisible();
  await confirm(allSites, 'Clear all', allPrompt, true);
  await expect(allSites.getByText('0 sites · 0 comments')).toBeVisible();
  await expect(pin(second, 1)).toHaveCount(0);
  await second.bringToFront();
  await draft(second, '#heading', 'Second site restarted');
  await save(second);
  await expect(pin(second, 1)).toBeVisible();

  const secondList = await openList(second);
  await secondList.getByRole('button', { name: 'Delete comment 1', exact: true }).click();
  await expect(secondList.getByText('0 comments')).toBeVisible();
  await confirm(secondList, 'Clear this site', `Restart numbering for ${siteB}?`, true);
  await expect(secondList.getByRole('status')).toHaveText(`Numbering restarted for ${siteB}.`);
  await second.bringToFront();
  await draft(second, '#heading', 'Second site numbered from one');
  await save(second);
  await expect(pin(second, 1)).toBeVisible();
});

test('copies both clipboard formats and downloads viewable HTML for the comments shown on one site', async ({ extension }, testInfo) => {
  const first = await start(extension);
  await draft(first, '#heading', 'Cut the heading to one line');
  await save(first);
  await draft(first, '#second', 'Already reviewed');
  await save(first);
  const second = await start(extension, '/another.html');
  await draft(second, '#heading', 'Check contrast on the second page');
  await save(second);

  // Seed through the screenshot store so this also runs without screenshot capture.
  const screenshot = await first.locator('#heading').screenshot();
  const screenshotUrl = 'data:image/png;base64,' + screenshot.toString('base64');
  const seedScreenshot = (number: number, dataUrl: string) => extension.worker.evaluate(async ({ number, dataUrl }) => {
    const testGlobal = globalThis as typeof globalThis & {
      setScreenshotForTest: (number: number, dataUrl: string) => Promise<void>;
    };
    await testGlobal.setScreenshotForTest(number, dataUrl);
  }, { number, dataUrl });
  await seedScreenshot(1, screenshotUrl);

  const [list] = await Promise.all([
    extension.context.waitForEvent('page'),
    first.getByRole('button', { name: 'Open list' }).click(),
  ]);
  const preview = list.getByRole('img', { name: 'Screenshot for comment 1' });
  await expect(preview).toHaveAttribute('src', screenshotUrl);
  await first.locator('#heading').evaluate((element: HTMLElement) => { element.style.backgroundColor = '#efe6d8'; });
  const retake = 'data:image/png;base64,' + (await first.locator('#heading').screenshot()).toString('base64');
  await seedScreenshot(1, retake);
  await expect(preview).toHaveAttribute('src', retake);
  const other = await start(extension, '/review.html', extension.otherUrl);
  await draft(other, '#heading', 'Private to the other site');
  await save(other);
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await list.getByRole('checkbox', { name: 'Done for comment 2' }).check();
  await list.screenshot({ path: testInfo.outputPath('list-desktop.png'), fullPage: true });
  await list.setViewportSize({ width: 375, height: 740 });
  expect(await list.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await list.screenshot({ path: testInfo.outputPath('list-375px.png'), fullPage: true });

  await list.bringToFront();
  // Read the actual clipboard from the local web tab, as a receiving app would.
  await extension.context.grantPermissions(['clipboard-read'], { origin: extension.url });
  const readClipboard = async () => {
    await first.bringToFront();
    try {
      return await first.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        const data = await Promise.all(item.types.map(async (type) => [type, await (await item.getType(type)).text()]));
        return Object.fromEntries(data);
      });
    } finally {
      await list.bringToFront();
    }
  };
  await list.getByRole('button', { name: 'Copy with screenshots' }).click();
  await expect(list.getByRole('status')).toHaveText('Copied with screenshots.');
  const rich = await readClipboard();
  const host = new URL(extension.url).host;
  const markdownHost = host.replaceAll('.', '\\.').replaceAll(':', '\\:');
  expect(rich['text/html']).toContain(`Site Comments for ${host}`);
  expect(rich['text/html']).not.toContain('Private to the other site');
  expect(rich['text/plain']).toContain(`# Site Comments for ${markdownHost}`);
  expect(rich['text/plain']).not.toContain('Private to the other site');
  expect(rich['text/html']).toContain(retake);
  expect(rich['text/html']).toContain('<h2');
  expect(rich['text/html']).toContain('#2</strong> (Done)');
  expect(rich['text/plain']).toContain('- **#2** (Done) Already reviewed');

  await list.getByRole('checkbox', { name: 'Hide done' }).check();
  await list.getByRole('button', { name: 'Copy as Markdown' }).click();
  await expect(list.getByRole('status')).toHaveText('Markdown copied.');
  const plain = await readClipboard();
  expect(Object.keys(plain)).toEqual(['text/plain']);
  expect(plain['text/plain']).toContain('- **#1** Cut the heading to one line');
  expect(plain['text/plain']).toContain('- **#3** Check contrast on the second page');
  expect(plain['text/plain']).not.toContain('Already reviewed');
  expect(plain['text/plain']).not.toContain('Private to the other site');
  await seedScreenshot(3, 'not an image');
  await expect(list.getByText('Screenshot unavailable.')).toBeVisible();
  await list.getByRole('button', { name: 'Copy with screenshots' }).click();
  await expect(list.getByRole('status')).toHaveText('Copied with screenshots. 1 screenshot could not be included.');
  expect((await readClipboard())['text/html']).not.toContain('Already reviewed');

  const [download] = await Promise.all([
    list.waitForEvent('download'),
    list.getByRole('button', { name: 'Save as HTML file' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^site-comments-127\.0\.0\.1-\d+-\d{4}-\d{2}-\d{2}\.html$/);
  expect(download.suggestedFilename()).toContain(host.replace(':', '-'));
  await expect(list.getByRole('status')).toHaveText('HTML file prepared. 1 screenshot could not be included.');
  const file = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(file);
  const exported = await extension.context.newPage();
  await exported.goto(pathToFileURL(file).href);
  await expect(exported).toHaveTitle(`Site Comments for ${host}`);
  await expect(exported.getByRole('heading', { level: 2 })).toHaveText([await first.title(), await second.title()]);
  await expect.poll(() => exported.getByRole('img', { name: 'Screenshot for comment 1' })
    .evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(exported.getByText('Already reviewed')).toHaveCount(0);
  await expect(exported.getByText('Private to the other site')).toHaveCount(0);
});

test('collects numbered comments across sites, exports them together, labels site lists, and deletes the collection', async ({ extension }, testInfo) => {
  const siteA = new URL(extension.url).host;
  const siteB = new URL(extension.otherUrl).host;

  // Create a collection from the comment-mode toolbar on site A.
  const first = await start(extension, '/review.html', extension.url);
  const pickerA = toolbar(first).getByRole('combobox', { name: 'Collection', exact: true });
  await expect(pickerA).toHaveValue('');
  await pickerA.selectOption({ label: 'New collection…' });
  await toolbar(first).getByRole('textbox', { name: 'New collection name', exact: true }).fill('Design inspo');
  await toolbar(first).getByRole('button', { name: 'Create', exact: true }).click();
  await expect(pickerA).toBeVisible();
  await expect(pickerA).toBeFocused();
  await expect(pickerA.locator('option:checked')).toHaveText('Design inspo');

  // Pin #1 on site A: editor heading, pin aria-label, and pin title include the collection name.
  await draft(first, '#heading', 'Strong serif heading on site A');
  await expect(first.getByRole('textbox', { name: 'Comment 1 · Design inspo', exact: true })).toBeVisible();
  await save(first);
  const colPin1 = first.getByRole('button', { name: 'Comment 1 · Design inspo', exact: true });
  await expect(colPin1).toBeVisible();
  await expect(colPin1).toHaveAttribute('title', 'Comment 1 · Design inspo');

  // Open site B: the active collection applies globally across tabs, and numbering continues at #2.
  const second = await start(extension, '/review.html', extension.otherUrl);
  const pickerB = toolbar(second).getByRole('combobox', { name: 'Collection', exact: true });
  await expect(pickerB.locator('option:checked')).toHaveText('Design inspo');
  await draft(second, '#heading', 'Clean hero spacing on site B');
  await expect(second.getByRole('textbox', { name: 'Comment 2 · Design inspo', exact: true })).toBeVisible();
  await save(second);
  await expect(second.getByRole('button', { name: 'Comment 2 · Design inspo', exact: true })).toBeVisible();

  // Pin #3 on a second page of site A.
  const firstAnother = await start(extension, '/another.html', extension.url);
  await draft(firstAnother, '#heading', 'Secondary heading on site A');
  await save(firstAnother);
  await expect(firstAnother.getByRole('button', { name: 'Comment 3 · Design inspo', exact: true })).toBeVisible();

  // Open list while a collection is active opens that collection's list.
  const [collectionList] = await Promise.all([
    extension.context.waitForEvent('page'),
    second.getByRole('button', { name: 'Open list', exact: true }).click(),
  ]);
  await expect(collectionList).toHaveURL(/\/list\.html\?collection=/);
  await expect(collectionList.getByRole('heading', { level: 1 })).toHaveText('Design inspo');
  await expect(collectionList.getByText('3 comments')).toBeVisible();
  await expect(collectionList.locator('.site-group-heading')).toHaveText([siteA, siteB]);
  await expect(collectionList.locator('.comment-number')).toHaveText(['#1', '#3', '#2']);
  await expect(collectionList.getByRole('img', { name: 'Screenshot for comment 1' })).toBeVisible();
  await collectionList.getByRole('heading', { name: '#2', exact: true }).scrollIntoViewIfNeeded();
  await expect(collectionList.getByRole('img', { name: 'Screenshot for comment 2' })).toBeVisible();

  // Check phone-width layout on the collection list.
  await collectionList.setViewportSize({ width: 375, height: 812 });
  expect(await collectionList.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await collectionList.setViewportSize({ width: 1100, height: 750 });

  // Edit and mark done on the collection list, and verify exports include both sites and page links.
  await collectionList.getByRole('checkbox', { name: 'Done for comment 3', exact: true }).check();
  await collectionList.getByRole('checkbox', { name: 'Hide done', exact: true }).check();
  await expect(collectionList.getByText('2 of 3 shown')).toBeVisible();

  await extension.context.grantPermissions(['clipboard-read'], { origin: extension.url });
  const readClipboard = async (returnTo: Page) => {
    await first.bringToFront();
    try {
      return await first.evaluate(async () => {
        const [item] = await navigator.clipboard.read();
        const data = await Promise.all(item.types.map(async (type) => [type, await (await item.getType(type)).text()]));
        return Object.fromEntries(data);
      });
    } finally {
      await returnTo.bringToFront();
    }
  };

  await collectionList.getByRole('button', { name: 'Copy as Markdown', exact: true }).click();
  await expect(collectionList.getByRole('status')).toHaveText('Markdown copied.');
  const markdown = (await readClipboard(collectionList))['text/plain'];
  expect(markdown).toContain('# Site Comments: Design inspo');
  expect(markdown).toContain(siteA.replaceAll('.', '\\.').replaceAll(':', '\\:'));
  expect(markdown).toContain(siteB.replaceAll('.', '\\.').replaceAll(':', '\\:'));
  expect(markdown).toContain(`${extension.url}/review.html`);
  expect(markdown).toContain(`${extension.otherUrl}/review.html`);
  expect(markdown).toContain('- **#1** Strong serif heading on site A');
  expect(markdown).toContain('- **#2** Clean hero spacing on site B');
  expect(markdown).not.toContain('Secondary heading on site A');

  await collectionList.getByRole('button', { name: 'Copy with screenshots', exact: true }).click();
  await expect(collectionList.getByRole('status')).toHaveText('Copied with screenshots.');
  const rich = await readClipboard(collectionList);
  expect(rich['text/html']).toContain('<h1>Site Comments: Design inspo</h1>');
  expect(rich['text/html']).toContain(`<h2>${siteA}</h2>`);
  expect(rich['text/html']).toContain(`<h2>${siteB}</h2>`);
  expect(rich['text/html']).toContain('data:image/');

  const [download] = await Promise.all([
    collectionList.waitForEvent('download'),
    collectionList.getByRole('button', { name: 'Save as HTML file', exact: true }).click(),
  ]);
  const exportedFile = testInfo.outputPath(download.suggestedFilename());
  await download.saveAs(exportedFile);
  const exported = await extension.context.newPage();
  await exported.goto(pathToFileURL(exportedFile).href);
  await expect(exported).toHaveTitle('Site Comments: Design inspo');
  await expect(exported.getByRole('heading', { level: 2 })).toHaveText([siteA, siteB]);
  await expect(exported.getByText('Strong serif heading on site A')).toBeVisible();
  await expect(exported.getByText('Clean hero spacing on site B')).toBeVisible();
  await exported.close();

  // Switch back to No collection: focus stays on the picker, new pin on site A uses site A's counter (#1).
  await first.bringToFront();
  await pickerA.selectOption('');
  await expect(pickerA).toBeFocused();
  await expect(pickerB).toHaveValue('');
  await draft(first, '#second', 'Standalone site A note');
  await expect(first.getByRole('textbox', { name: 'Comment 1', exact: true })).toBeVisible();
  await save(first);
  await expect(pin(first, 1)).toBeVisible();
  await expect(colPin1).toBeVisible();

  const [siteAList] = await Promise.all([
    extension.context.waitForEvent('page'),
    first.getByRole('button', { name: 'Open list', exact: true }).click(),
  ]);
  await expect(siteAList).toHaveURL(new RegExp(`/list\\.html\\?site=${encodeURIComponent(siteA)}$`));
  await expect(siteAList.getByRole('heading', { level: 1 })).toHaveText(siteA);
  await expect(siteAList.getByText('Strong serif heading on site A')).toBeVisible();
  await expect(siteAList.getByText('Standalone site A note')).toBeVisible();
  await expect(siteAList.locator('.collection-label')).toHaveText(['Design inspo', 'Design inspo']);
  await expect(siteAList.getByRole('checkbox', { name: 'Done for comment 1 · Design inspo', exact: true })).toBeVisible();
  await expect(siteAList.getByRole('button', { name: 'Copy screenshot for comment 1 · Design inspo', exact: true })).toBeVisible();
  await expect(siteAList.getByRole('button', { name: 'Edit comment 1 · Design inspo', exact: true })).toBeVisible();
  await expect(siteAList.getByRole('button', { name: 'Delete comment 1 · Design inspo', exact: true })).toBeVisible();
  await expect(siteAList.getByRole('button', { name: 'Delete comment 1', exact: true })).toBeVisible();

  // Site Markdown export distinguishes collection #1 from site #1.
  await siteAList.getByRole('button', { name: 'Copy as Markdown', exact: true }).click();
  await expect(siteAList.getByRole('status')).toHaveText('Markdown copied.');
  const siteMd = (await readClipboard(siteAList))['text/plain'];
  expect(siteMd).toContain('- **#1 · Design inspo** Strong serif heading on site A');
  expect(siteMd).toContain('- **#1** Standalone site A note');

  // Clear this site deletes only standalone comments on site A and explicitly says collection comments stay.
  const clearSitePrompt = `Delete 1 comment for ${siteA}? 2 comments in collections stay. To keep a copy, choose Save as HTML file first. This cannot be undone.`;
  const clearSiteDialog = siteAList.waitForEvent('dialog').then(async (dialog) => {
    expect(dialog.message()).toBe(clearSitePrompt);
    await dialog.accept();
  });
  await Promise.all([clearSiteDialog, siteAList.getByRole('button', { name: 'Clear this site', exact: true }).click()]);
  await expect(siteAList.getByText('Standalone site A note')).toHaveCount(0);
  await expect(siteAList.getByText('Strong serif heading on site A')).toBeVisible();
  await expect(siteAList.getByRole('button', { name: 'Clear this site', exact: true })).toBeDisabled();

  // Add a fresh standalone comment on site A (restarted at #1) to confirm collection delete leaves it intact.
  await first.bringToFront();
  await draft(first, '#second', 'Keep after collection delete');
  await save(first);
  await expect(pin(first, 1)).toBeVisible();

  // Visit All sites: Collections section appears above Sites; rename updates pins and collection list live.
  await siteAList.bringToFront();
  await siteAList.getByRole('link', { name: 'All sites', exact: true }).click();
  await expect(siteAList.getByRole('heading', { name: 'Collections', exact: true })).toBeVisible();
  await expect(siteAList.getByRole('heading', { name: 'Sites', exact: true })).toBeVisible();
  const collectionRow = siteAList.locator('.collection-row').first();
  await expect(collectionRow).toContainText('Design inspo');
  await expect(collectionRow).toContainText('3 comments · 2 not done');

  await siteAList.getByRole('button', { name: 'Rename Design inspo', exact: true }).click();
  await collectionRow.getByRole('textbox', { name: 'Collection name', exact: true }).fill('UI inspiration');
  await collectionRow.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(collectionRow).toContainText('UI inspiration');
  await expect(collectionList.getByRole('heading', { level: 1 })).toHaveText('UI inspiration');
  await expect(first.getByRole('button', { name: 'Comment 1 · UI inspiration', exact: true })).toBeVisible();

  // Check 375px layout on All sites with Collections section visible.
  await siteAList.setViewportSize({ width: 375, height: 812 });
  expect(await siteAList.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await siteAList.setViewportSize({ width: 1100, height: 750 });

  // Open an unsaved edit on the collection list, then delete the collection from All sites:
  // unsaved text stays visible with a clear status so it can be copied.
  await collectionList.bringToFront();
  await collectionList.getByRole('button', { name: 'Edit comment 1', exact: true }).click();
  const unsavedBox = collectionList.getByRole('textbox', { name: 'Comment text', exact: true });
  await unsavedBox.fill('Unsaved edit to rescue');

  await siteAList.bringToFront();
  const expectedPrompt = 'Delete the collection and its 3 comments? This cannot be undone.';
  const dismissDialog = siteAList.waitForEvent('dialog').then(async (dialog) => {
    expect(dialog.message()).toBe(expectedPrompt);
    await dialog.dismiss();
  });
  await Promise.all([dismissDialog, siteAList.getByRole('button', { name: 'Delete UI inspiration', exact: true }).click()]);
  await expect(collectionRow).toBeVisible();

  const acceptDialog = siteAList.waitForEvent('dialog').then(async (dialog) => {
    expect(dialog.message()).toBe(expectedPrompt);
    await dialog.accept();
  });
  await Promise.all([acceptDialog, siteAList.getByRole('button', { name: 'Delete UI inspiration', exact: true }).click()]);
  await expect(siteAList.locator('.collection-row')).toHaveCount(0);
  await expect(siteAList.getByText('1 site · 1 comment')).toBeVisible();

  await collectionList.bringToFront();
  await expect(collectionList.getByRole('status')).toHaveText('This collection was deleted in another tab.');
  await expect(unsavedBox).toBeVisible();
  await expect(unsavedBox).toHaveValue('Unsaved edit to rescue');
  await expect(collectionList.getByRole('checkbox', { name: 'Done for comment 1', exact: true })).toBeDisabled();
  await expect(collectionList.locator('.comment .copy-screenshot')).toBeDisabled();

  // Standalone site A comment and its screenshot remain, while all 3 collection comments & screenshots are gone.
  const remaining = await extension.worker.evaluate(() => chrome.storage.local.get(null));
  const commentKeys = Object.keys(remaining).filter((key) => key.startsWith('site-comments:comment:'));
  const shotKeys = Object.keys(remaining).filter((key) => key.startsWith('site-comments:shot:'));
  expect(commentKeys).toHaveLength(1);
  expect(shotKeys).toHaveLength(1);
  expect((remaining[commentKeys[0]] as { text: string }).text).toBe('Keep after collection delete');

  // Clear all deletes both collections and standalone comments.
  await first.bringToFront();
  await pickerA.selectOption({ label: 'New collection…' });
  await toolbar(first).getByRole('textbox', { name: 'New collection name', exact: true }).fill('Clear all test');
  await toolbar(first).getByRole('button', { name: 'Create', exact: true }).click();
  await draft(first, '#heading', 'In collection before clear all');
  await save(first);
  await siteAList.bringToFront();
  const clearAllDialog = siteAList.waitForEvent('dialog').then(async (dialog) => {
    expect(dialog.message()).toBe('Delete 2 comments and 1 collection across all sites? This cannot be undone.');
    await dialog.accept();
  });
  await Promise.all([clearAllDialog, siteAList.getByRole('button', { name: 'Clear all', exact: true }).click()]);
  await expect(siteAList.getByText('0 sites · 0 comments')).toBeVisible();
  const afterClearAll = await extension.worker.evaluate(() => chrome.storage.local.get(null));
  expect(Object.keys(afterClearAll)).toEqual([]);
});
