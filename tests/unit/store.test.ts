import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  add,
  clearAll,
  clearSite,
  createCollection,
  deleteCollection,
  deleteComment,
  get,
  getActiveCollectionId,
  getCollection,
  getCollectionList,
  getCollectionsState,
  getList,
  getPage,
  getScreenshot,
  listAll,
  listByPage,
  listCollections,
  removeScreenshot,
  renameCollection,
  setActiveCollection,
  setScreenshot,
  siteKey,
  siteName,
  subscribe,
  update,
} from '../../src/store';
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

  it('persists the initial viewport and reads comments without a viewport', async () => {
    const current = await add({ ...input, viewportWidth: 393, phonePreset: 'iphone' });
    const older = await add(input);
    await update(current.id, { text: 'Keep the recorded viewport' });
    expect(await get(current.id)).toMatchObject({ viewportWidth: 393, phonePreset: 'iphone' });
    expect(await get(older.id)).not.toHaveProperty('viewportWidth');
    expect(await get(older.id)).not.toHaveProperty('phonePreset');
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

describe('collections', () => {
  it('creates, lists, renames, and validates collection names', async () => {
    await expect(createCollection('   ')).rejects.toThrow('Enter a collection name.');
    const created = await createCollection('  Design inspiration  ');
    expect(created).toMatchObject({
      id: expect.any(String),
      name: 'Design inspiration',
      createdAt: expect.any(String),
    });
    expect(await getCollection(created.id)).toEqual(created);
    expect(await listCollections()).toEqual([created]);
    expect(await getActiveCollectionId()).toBeUndefined();

    const activated = await createCollection('Checkout audit', { activate: true });
    expect(await getActiveCollectionId()).toBe(activated.id);

    const renamed = await renameCollection(created.id, '  Visual references  ');
    expect(renamed).toEqual({ ...created, name: 'Visual references' });
    expect(await getCollection(created.id)).toEqual(renamed);
    await expect(renameCollection(created.id, '  ')).rejects.toThrow('Enter a collection name.');
    expect(await renameCollection('missing', 'Ignored')).toBeUndefined();

    // Duplicate names are rejected ignoring case and outer spaces; same-collection casing changes are allowed.
    await expect(createCollection('  visual REFERENCES  ')).rejects.toThrow('A collection with that name already exists.');
    await expect(renameCollection(activated.id, '  VISUAL references ')).rejects.toThrow('A collection with that name already exists.');
    const recased = await renameCollection(created.id, 'Visual References');
    expect(recased?.name).toBe('Visual References');
  });

  it('numbers collection comments sequentially across sites independently of per-site counters', async () => {
    const siteA = 'https://alpha.test/home';
    const siteB = 'https://beta.test/pricing';

    // Existing non-collection comment on site A gets #1.
    const siteOnly = await add({ ...input, pageUrl: siteA, text: 'Site A note' });
    expect(siteOnly.number).toBe(1);
    expect(siteOnly.collectionId).toBeUndefined();

    const collection = await createCollection('Inspiration', { activate: true });
    expect((await getPage(siteA)).nextNumber).toBe(1);
    expect((await getPage(siteB)).nextNumber).toBe(1);

    const col1 = await add({ ...input, pageUrl: siteA, text: 'Alpha hero' });
    const col2 = await add({ ...input, pageUrl: siteB, text: 'Beta pricing' });
    const col3 = await add({ ...input, pageUrl: siteA + '?v=2', text: 'Alpha variant' });
    expect([col1.number, col2.number, col3.number]).toEqual([1, 2, 3]);
    expect([col1.collectionId, col2.collectionId, col3.collectionId]).toEqual([
      collection.id,
      collection.id,
      collection.id,
    ]);
    expect((await getPage(siteB)).nextNumber).toBe(4);

    // Deleting a collection comment preserves its counter and never reuses the number.
    await deleteComment(col2.id);
    const col4 = await add({ ...input, pageUrl: siteB, text: 'Beta footer' });
    expect(col4.number).toBe(4);

    // Restarting the worker keeps the durable collection counter.
    await startWorker();
    const col5 = await add({ ...input, pageUrl: siteA, text: 'After restart' });
    expect(col5.number).toBe(5);

    // Switching back to No collection resumes per-site numbering without interference.
    await setActiveCollection(null);
    expect(await getActiveCollectionId()).toBeUndefined();
    expect((await getPage(siteA)).nextNumber).toBe(2);
    expect((await getPage(siteB)).nextNumber).toBe(1);
    const siteA2 = await add({ ...input, pageUrl: siteA, text: 'Second site A note' });
    const siteB1 = await add({ ...input, pageUrl: siteB, text: 'First site B note' });
    expect(siteA2.number).toBe(2);
    expect(siteA2.collectionId).toBeUndefined();
    expect(siteB1.number).toBe(1);
    expect(siteB1.collectionId).toBeUndefined();

    // Site A's list includes both site-only and collection comments on site A.
    const siteAList = await getList(siteKey(siteA));
    expect(siteAList.comments.map(({ id }) => id)).toEqual(
      expect.arrayContaining([siteOnly.id, col1.id, col3.id, col5.id, siteA2.id]),
    );

    // Collection list includes only comments in that collection across all sites.
    const colList = await getCollectionList(collection.id);
    expect(colList.collection).toEqual(collection);
    expect(colList.comments.map(({ number }) => number)).toEqual([1, 3, 4, 5]);
  });

  it('assigns distinct collection numbers across simultaneous saves on different sites', async () => {
    const collection = await createCollection('Concurrent', { activate: true });
    const saved = await Promise.all(Array.from({ length: 10 }, (_, index) => add({
      ...input,
      pageUrl: `https://site-${index}.test/page`,
      text: `Note ${index}`,
    })));
    expect(saved.map(({ number }) => number)).toEqual(Array.from({ length: 10 }, (_, index) => index + 1));
    expect(saved.every(({ collectionId }) => collectionId === collection.id)).toBe(true);
  });

  it('keeps existing saved comments with no collectionId field working unchanged', async () => {
    const legacyComment = {
      ...input,
      id: 'legacy-1',
      number: 5,
      pageUrl: 'https://legacy.test/page',
      text: 'Old note',
      done: false,
      createdAt: '2026-12-20T18:00:00.000Z',
      updatedAt: '2026-12-20T18:00:00.000Z',
    };
    items = {
      'site-comments:comment:legacy-1': legacyComment,
      'site-comments:shot:legacy-1': 'data:image/png;base64,AA==',
    };
    await startWorker();

    const col = await createCollection('New group', { activate: true });
    const colComment = await add({ ...input, pageUrl: 'https://legacy.test/page', text: 'In collection' });
    expect(colComment.number).toBe(1);
    expect(colComment.collectionId).toBe(col.id);

    // Legacy comment was not rewritten and retains no collectionId field.
    expect(items['site-comments:comment:legacy-1']).toEqual(legacyComment);
    expect(await get('legacy-1')).toEqual({ ...legacyComment, hasScreenshot: true });

    // Switching back to no collection continues from legacy comment #5 -> #6.
    await setActiveCollection(null);
    const nextSiteComment = await add({ ...input, pageUrl: 'https://legacy.test/page', text: 'After legacy' });
    expect(nextSiteComment.number).toBe(6);
    expect(nextSiteComment.collectionId).toBeUndefined();
  });

  it('deletes a collection along with its comments, screenshots, counter, and active setting', async () => {
    const image = 'data:image/png;base64,AA==';
    const siteOnly = await add({ ...input, pageUrl: 'https://alpha.test/', text: 'Keep site comment' });
    await setScreenshot(siteOnly.id, image);

    const colA = await createCollection('Remove me', { activate: true });
    const colA1 = await add({ ...input, pageUrl: 'https://alpha.test/', text: 'A1' });
    const colA2 = await add({ ...input, pageUrl: 'https://beta.test/', text: 'A2' });
    await setScreenshot(colA1.id, image);
    await setScreenshot(colA2.id, image);

    const colB = await createCollection('Keep me', { activate: true });
    const colB1 = await add({ ...input, pageUrl: 'https://beta.test/', text: 'B1' });
    await setScreenshot(colB1.id, image);

    await setActiveCollection(colA.id);
    expect(await getActiveCollectionId()).toBe(colA.id);

    await deleteCollection(colA.id);

    expect(await getCollection(colA.id)).toBeUndefined();
    expect(await getActiveCollectionId()).toBeUndefined();
    expect(await get(colA1.id)).toBeUndefined();
    expect(await get(colA2.id)).toBeUndefined();
    expect(await getScreenshot(colA1.id)).toBeUndefined();
    expect(await getScreenshot(colA2.id)).toBeUndefined();
    expect(Object.keys(items)).not.toContain(`site-comments:collection-next:${colA.id}`);

    // Unrelated comments, collections, and screenshots remain intact.
    expect(await get(siteOnly.id)).toEqual({ ...siteOnly, hasScreenshot: true });
    expect(await getScreenshot(siteOnly.id)).toBe(image);
    expect(await get(colB1.id)).toEqual({ ...colB1, hasScreenshot: true });
    expect(await getScreenshot(colB1.id)).toBe(image);
    expect(await listCollections()).toEqual([colB]);
    expect(await getCollectionList(colA.id)).toEqual({ collection: undefined, comments: [], canClear: false });
  });

  it('ignores a dangling active collection id and clears collections on clearAll', async () => {
    items['unrelated'] = 'keep';
    items['site-comments:active-collection'] = 'deleted-id';
    await startWorker();

    expect(await getCollectionsState()).toEqual({ collections: [], activeCollectionId: undefined });
    const saved = await add(input);
    expect(saved.collectionId).toBeUndefined();
    expect(saved.number).toBe(1);
    expect(items['site-comments:active-collection']).toBeUndefined();

    const col = await createCollection('Temp', { activate: true });
    await expect(setActiveCollection('nonexistent')).rejects.toThrow('no longer exists');
    expect(await getActiveCollectionId()).toBe(col.id);

    await clearAll();
    expect(items).toEqual({ unrelated: 'keep' });
    expect(await listCollections()).toEqual([]);
    expect(await getActiveCollectionId()).toBeUndefined();
  });

  it('keeps collection comments when clearing one site, while clearAll still removes everything', async () => {
    const image = 'data:image/png;base64,AA==';
    const siteUrl = 'https://alpha.test/review';
    const site = siteKey(siteUrl);

    const col = await createCollection('Inspo', { activate: true });
    const colComment = await add({ ...input, pageUrl: siteUrl, text: 'Keep in collection' });
    await setScreenshot(colComment.id, image);

    // Site has only a collection comment and no site counter, so clear-site is not available yet.
    expect((await getList(site)).canClear).toBe(false);

    await setActiveCollection(null);
    const siteComment = await add({ ...input, pageUrl: siteUrl, text: 'Remove on clear site' });
    await setScreenshot(siteComment.id, image);
    expect((await getList(site)).canClear).toBe(true);

    await clearSite(site);

    expect(await get(siteComment.id)).toBeUndefined();
    expect(await getScreenshot(siteComment.id)).toBeUndefined();
    expect(await get(colComment.id)).toEqual({ ...colComment, hasScreenshot: true });
    expect(await getScreenshot(colComment.id)).toBe(image);
    expect((await getList(site)).canClear).toBe(false);
    // Standalone site numbering restarts at 1; collection numbering continues at 2.
    expect((await add({ ...input, pageUrl: siteUrl, text: 'Fresh site note' })).number).toBe(1);
    await setActiveCollection(col.id);
    expect((await add({ ...input, pageUrl: siteUrl, text: 'Second collection note' })).number).toBe(2);

    // Clear all still removes standalone comments, collection comments, collections, and screenshots.
    await clearAll();
    expect(await listAll()).toEqual([]);
    expect(await listCollections()).toEqual([]);
    expect(await getScreenshot(colComment.id)).toBeUndefined();
  });
});
