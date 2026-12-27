import { beforeEach, describe, expect, it, vi } from 'vitest';
import { add, clearAll, clearSite, deleteComment, get, getList, getPage, listAll, listByPage, getScreenshot, removeScreenshot, setScreenshot, siteKey, siteName, subscribe, update } from '../../src/store';
import type { NewComment } from '../../src/store';

const pageUrl = 'https://example.test/review?version=2';
const input: NewComment = {
  pageUrl,
  pageTitle: 'Review',
  text: ' Move this heading ',
  anchor: { selector: '#heading', xFraction: 0.5, yFraction: 0.2, pageX: 101, pageY: 200 },
};

type Listener = (message: unknown, sender: chrome.runtime.MessageSender, reply: (result: unknown) => void) => boolean;
let items: Record<string, unknown>;
let failNextSet: boolean;
let reads: (string | string[])[];

type StorageListener = Parameters<typeof chrome.storage.onChanged.addListener>[0];
let listeners: Set<StorageListener>;

async function startWorker(): Promise<typeof import('../../src/store')> {
  vi.resetModules();
  const workerStore = await import('../../src/store');
  workerStore.registerStore();
  return workerStore;
}

beforeEach(async () => {
  items = {};
  reads = [];
  listeners = new Set();
  failNextSet = false;
  let listener: Listener;

  vi.stubGlobal('chrome', {
    runtime: {
      id: 'test-extension',
      onMessage: { addListener: (callback: Listener) => { listener = callback; } },
      sendMessage: async (message: unknown) => new Promise((resolve, reject) => {
        const keepsChannelOpen = listener(message, { id: 'test-extension' }, resolve);
        if (!keepsChannelOpen) reject(new Error('Expected an asynchronous reply.'));
      }),
    },
    storage: {
      onChanged: {
        addListener: (listener: StorageListener) => listeners.add(listener),
        removeListener: (listener: StorageListener) => listeners.delete(listener),
      },
      local: {
        getKeys: async () => Object.keys(items),
        get: async (keys: string | string[]) => {
          reads.push(keys);
          return structuredClone(Object.fromEntries([keys].flat().map((key) => [key, items[key]])));
        },
        set: async (updates: Record<string, unknown>) => {
          if (failNextSet) {
            failNextSet = false;
            throw new Error('Write failed');
          }
          const changes = Object.fromEntries(Object.entries(updates).map(([key, value]) => [
            key, { oldValue: items[key], newValue: value },
          ]));
          Object.assign(items, structuredClone(updates));
          for (const listener of listeners) listener(changes, 'local');
        },
        remove: async (keys: string | string[]) => {
          const changes: Record<string, chrome.storage.StorageChange> = {};
          for (const key of [keys].flat()) {
            if (!(key in items)) continue;
            changes[key] = { oldValue: items[key] };
            delete items[key];
          }
          if (Object.keys(changes).length) for (const listener of listeners) listener(changes, 'local');
        },
      },
    },
  });
  await startWorker();
});

describe('site keys', () => {
  it.each([
    ['https://example.test/path?q=2#part', 'example.test'],
    ['http://EXAMPLE.test:80/other', 'example.test'],
    ['https://preview.example.test/', 'preview.example.test'],
    ['http://localhost:3000/', 'localhost:3000'],
    ['http://localhost:5173/', 'localhost:5173'],
    ['http://[::1]:5173/', '[::1]:5173'],
    ['file:///tmp/review.html', 'file:'],
    ['file://server/share/review.html', 'file:'],
    ['about:blank', 'about:'],
    ['data:text/html,hello', 'data:'],
    ['chrome://version', 'version'],
    ['bad url', 'unknown:'],
  ])('groups %s under %s', (url, expected) => {
    expect(siteKey(url)).toBe(expected);
  });

  it('labels local files together', () => {
    expect(siteName('file:')).toBe('Local files');
  });
});

describe('comment store', () => {
  it('adds, lists and gets a trimmed comment with metadata', async () => {
    const saved = await add(input);
    expect(saved).toMatchObject({
      id: expect.any(String),
      pageUrl,
      pageTitle: 'Review',
      number: 1,
      text: 'Move this heading',
      anchor: input.anchor,
      createdAt: expect.any(String),
      updatedAt: saved.createdAt,
      done: false,
      hasScreenshot: false,
    });
    expect(await get(saved.id)).toEqual(saved);
    expect(await listAll()).toEqual([saved]);
  });

  it('ignores fragments and keeps different page paths and query strings separate', async () => {
    const saved = await add({ ...input, pageUrl: pageUrl + '#first', anchor: { ...input.anchor, hash: '#first' } });
    await add({ ...input, pageUrl: 'https://example.test/review?version=3' });
    await add({ ...input, pageUrl: 'https://example.test/another' });
    expect(saved.pageUrl).toBe(pageUrl);
    expect(saved.anchor.hash).toBe('#first');
    expect(await listByPage(pageUrl + '#second')).toEqual([saved]);
    expect(await getPage(pageUrl)).toEqual({ comments: [saved], nextNumber: 4 });
  });

  it('updates text and done status without replacing anchor or number', async () => {
    const saved = await add(input);
    const changes = { text: 'Updated comment', done: true };
    const updated = await update(saved.id, changes);
    expect(updated).toEqual({ ...saved, ...changes, updatedAt: expect.any(String) });
    expect(await get(saved.id)).toEqual(updated);
    expect(await update('missing', { text: 'Skipped' })).toBeUndefined();
  });

  it('deletes a comment without renumbering or reusing its number', async () => {
    const first = await add(input);
    const second = await add(input);
    await setScreenshot(first.id, 'data:image/png;base64,AA==');
    await deleteComment(first.id);
    expect(await get(first.id)).toBeUndefined();
    expect(await getScreenshot(first.id)).toBeUndefined();
    await expect(setScreenshot(first.id, 'data:image/png;base64,AA==')).rejects.toThrow('deleted');
    expect(await listAll()).toEqual([second]);
    expect((await add(input)).number).toBe(3);
  });

  it('clears comments and resets numbering while preserving unrelated storage', async () => {
    items['unrelated'] = true;
    items['site-comments:next-number'] = 37;
    const saved = await add(input);
    await add({ ...input, pageUrl: 'https://example.test/another' });
    await setScreenshot(saved.id, 'data:image/png;base64,AA==');
    await clearAll();
    expect(await getScreenshot(saved.id)).toBeUndefined();
    expect(await listAll()).toEqual([]);
    expect(items).toEqual({ unrelated: true });
    expect((await add(input)).number).toBe(1);
  });

  it('continues from the highest saved v1 number per site and ignores the old global counter', async () => {
    const v1Comment = (id: string, number: number, url: string) => ({
      ...input, id, number, pageUrl: url, done: true,
      createdAt: '2026-12-20T18:00:00.000Z', updatedAt: '2026-12-20T18:00:00.000Z',
    });
    const other = 'https://staging.example.test/review';
    items = {
      'site-comments:next-number': 41,
      'site-comments:comment:first': v1Comment('first', 9, pageUrl),
      'site-comments:comment:second': v1Comment('second', 14, other),
      'site-comments:comment:third': v1Comment('third', 26, pageUrl),
      'site-comments:shot:first': 'data:image/png;base64,AA==',
    };
    await startWorker();
    expect((await listAll()).map(({ number }) => number)).toEqual([9, 14, 26]);
    expect(await get('first')).toEqual({ ...v1Comment('first', 9, pageUrl), hasScreenshot: true });
    expect((await getPage(pageUrl)).nextNumber).toBe(27);
    expect((await getPage(other)).nextNumber).toBe(15);
    await deleteComment('third');
    expect((await add(input)).number).toBe(27);
    expect((await add({ ...input, pageUrl: other })).number).toBe(15);
    expect((await add({ ...input, pageUrl: 'https://new.test/' })).number).toBe(1);
    expect(items['site-comments:next-number']).toBe(41);
  });

  it('clears only one site, including its screenshots and numbering', async () => {
    const other = 'http://example.test:5173/review';
    const [first, second, third] = await Promise.all([
      add(input),
      add({ ...input, pageUrl: other }),
      add({ ...input, pageUrl: pageUrl + '&preview=1' }),
    ]);
    expect([first.number, second.number, third.number]).toEqual([1, 1, 2]);
    const image = 'data:image/png;base64,AA==';
    await Promise.all([first, second, third].map(({ id }) => setScreenshot(id, image)));
    await clearSite(siteKey(pageUrl));
    expect(await listAll()).toEqual([{ ...second, hasScreenshot: true }]);
    expect(await getScreenshot(first.id)).toBeUndefined();
    expect(await getScreenshot(third.id)).toBeUndefined();
    expect(await getScreenshot(second.id)).toBe(image);
    await expect(setScreenshot(third.id, image)).rejects.toThrow('deleted');
    expect((await add(input)).number).toBe(1);
    expect((await add({ ...input, pageUrl: other })).number).toBe(2);
  });

  it('can reset a site after its last comment was deleted', async () => {
    const saved = await add(input);
    await deleteComment(saved.id);
    const site = siteKey(pageUrl);
    expect(await getList(site)).toEqual({ comments: [], canClear: true });
    expect(await getList()).toEqual({ comments: [], canClear: true });
    await clearSite(site);
    expect(await getList(site)).toEqual({ comments: [], canClear: false });
    expect((await add(input)).number).toBe(1);
  });

  it('assigns distinct numbers across simultaneous saves on different pages', async () => {
    const comments = await Promise.all(Array.from({ length: 20 }, (_, index) => add({
      ...input,
      pageUrl: `https://example.test/page/${index}`,
    })));
    expect(comments.map(({ number }) => number)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(await listAll()).toEqual(comments);
  });

  it('allows later writes after a storage error without leaving a gap', async () => {
    failNextSet = true;
    const first = add(input);
    const second = add(input);
    await expect(first).rejects.toThrow('Write failed');
    expect((await second).number).toBe(1);
    expect(await listAll()).toHaveLength(1);
  });

  it('keeps screenshots out of metadata and subscription reads', async () => {
    const saved = await add(input);
    const other = await add({ ...input, pageUrl: pageUrl + '&other=1' });
    const image = 'data:image/png;base64,AA==';
    await setScreenshot(other.id, image);

    reads.length = 0;
    let refreshed: ReturnType<typeof getPage> | undefined;
    const changedScreenshotIds: string[] = [];
    const unsubscribe = subscribe((ids) => {
      refreshed = getPage(pageUrl);
      changedScreenshotIds.push(...ids);
    });
    await setScreenshot(saved.id, image);
    expect(await refreshed).toEqual({
      comments: [{ ...saved, hasScreenshot: true }],
      nextNumber: 3,
    });
    expect(changedScreenshotIds).toEqual([saved.id]);
    expect(await listAll()).toEqual([
      { ...saved, hasScreenshot: true },
      { ...other, hasScreenshot: true },
    ]);
    expect(reads.flat().some((key) => key.startsWith('site-comments:shot:'))).toBe(false);
    expect(await getScreenshot(saved.id)).toBe(image);
    unsubscribe();
  });

  it('removes the screenshot key and keeps the comment', async () => {
    const saved = await add(input);
    const workerStore = await startWorker();
    await workerStore.setScreenshot(saved.id, 'data:image/png;base64,AA==');
    expect((await get(saved.id))?.hasScreenshot).toBe(true);

    await removeScreenshot(saved.id);

    expect(await getScreenshot(saved.id)).toBeUndefined();
    expect(await get(saved.id)).toEqual(saved);
    expect(Object.keys(items)).not.toContain('site-comments:shot:' + saved.id);
  });

  it('reads the durable counter after restarting the worker', async () => {
    await add(input);
    await startWorker();
    expect((await add(input)).number).toBe(2);
  });
});
