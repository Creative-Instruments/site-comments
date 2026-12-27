import { isPhonePreset, type PhonePreset } from './screen';

export interface Anchor {
  selector: string;
  hash?: string;
  elementCheck?: { tagName: string; text: string };
  xFraction: number;
  yFraction: number;
  pageX: number;
  pageY: number;
}

export interface Collection {
  id: string;
  name: string;
  createdAt: string;
}

export interface Comment {
  id: string;
  pageUrl: string;
  pageTitle: string;
  number: number;
  text: string;
  anchor: Anchor;
  hasScreenshot: boolean;
  createdAt: string;
  updatedAt: string;
  done: boolean;
  collectionId?: string;
  viewportWidth?: number;
  phonePreset?: PhonePreset;
}

type StoredComment = Omit<Comment, 'hasScreenshot'>;

export type NewComment = Pick<Comment, 'pageUrl' | 'pageTitle' | 'text' | 'anchor' | 'viewportWidth' | 'phonePreset'>;
export type CommentUpdate = Partial<Pick<Comment, 'text' | 'done'>>;

const prefix = 'site-comments:comment:';
const screenshotPrefix = 'site-comments:shot:';
const counterPrefix = 'site-comments:site-next:';
const legacyCounterKey = 'site-comments:next-number';
const collectionPrefix = 'site-comments:collection:';
const collectionCounterPrefix = 'site-comments:collection-next:';
const activeCollectionKey = 'site-comments:active-collection';

export function normalizePageUrl(url: string): string {
  return url.split('#', 1)[0];
}

export function siteKey(address: string): string {
  const url = URL.parse(address);
  if (!url) return 'unknown:';
  if (url.protocol === 'file:') return 'file:';
  return url.host || url.protocol;
}

export function siteName(site: string): string {
  if (site === 'file:') return 'Local files';
  if (site === 'unknown:') return 'Unknown site';
  return site;
}

function withScreenshotFlag(comment: StoredComment, keys: Set<string>): Comment {
  return { ...comment, hasScreenshot: keys.has(screenshotPrefix + comment.id) };
}

function compareComments(a: Comment, b: Comment): number {
  return a.number - b.number || a.createdAt.localeCompare(b.createdAt);
}

function compareCollections(a: Collection, b: Collection): number {
  return b.createdAt.localeCompare(a.createdAt) || a.name.localeCompare(b.name);
}

async function readComments(extraKeys: readonly string[] = []) {
  const storage = chrome.storage.local;
  const keys = new Set(await storage.getKeys());
  const commentKeys = [...keys].filter((key) => key.startsWith(prefix));
  const requested = extraKeys.length ? [...commentKeys, ...extraKeys] : commentKeys;
  const items = await storage.get(requested);
  const comments = commentKeys
    .map((key) => items[key] as StoredComment | undefined)
    .filter((comment) => comment !== undefined)
    .map((comment) => withScreenshotFlag(comment, keys))
    .sort(compareComments);
  return { comments, keys, items };
}

export async function listAll(): Promise<Comment[]> {
  return (await readComments()).comments;
}

export async function listCollections(): Promise<Collection[]> {
  const storage = chrome.storage.local;
  const keys = (await storage.getKeys()).filter((key) => key.startsWith(collectionPrefix));
  if (!keys.length) return [];
  const items = await storage.get(keys);
  return keys
    .map((key) => items[key] as Collection | undefined)
    .filter((collection): collection is Collection => collection !== undefined)
    .sort(compareCollections);
}

export async function getCollection(id: string): Promise<Collection | undefined> {
  const key = collectionPrefix + id;
  const items = await chrome.storage.local.get(key);
  return items[key] as Collection | undefined;
}

export async function getActiveCollectionId(): Promise<string | undefined> {
  const storage = chrome.storage.local;
  const items = await storage.get(activeCollectionKey);
  const activeId = typeof items[activeCollectionKey] === 'string'
    ? items[activeCollectionKey] as string
    : undefined;
  if (!activeId) return undefined;
  const existing = await getCollection(activeId);
  return existing ? activeId : undefined;
}

export async function getCollectionsState(): Promise<{
  collections: Collection[];
  activeCollectionId: string | undefined;
}> {
  const storage = chrome.storage.local;
  const keys = await storage.getKeys();
  const colKeys = keys.filter((key) => key.startsWith(collectionPrefix));
  const requested = keys.includes(activeCollectionKey) ? [...colKeys, activeCollectionKey] : colKeys;
  if (!requested.length) return { collections: [], activeCollectionId: undefined };
  const items = await storage.get(requested);
  const collections = colKeys
    .map((key) => items[key] as Collection | undefined)
    .filter((collection): collection is Collection => collection !== undefined)
    .sort(compareCollections);
  const rawActive = typeof items[activeCollectionKey] === 'string'
    ? items[activeCollectionKey] as string
    : undefined;
  const activeCollectionId = rawActive && collections.some((col) => col.id === rawActive)
    ? rawActive
    : undefined;
  return { collections, activeCollectionId };
}

function commentsForSite(comments: Comment[], site: string): Comment[] {
  return comments.filter((comment) => siteKey(comment.pageUrl) === site);
}

function commentsForSiteWithoutCollection(comments: Comment[], site: string): Comment[] {
  return comments.filter((comment) => !comment.collectionId && siteKey(comment.pageUrl) === site);
}

function commentsForCollection(comments: Comment[], collectionId: string): Comment[] {
  return comments.filter((comment) => comment.collectionId === collectionId);
}

export async function getList(site?: string): Promise<{ comments: Comment[]; canClear: boolean }> {
  const { comments, keys } = await readComments();
  if (site === undefined) {
    return { comments, canClear: [...keys].some(isStoreKey) };
  }
  const scoped = commentsForSite(comments, site);
  const clearable = commentsForSiteWithoutCollection(comments, site);
  return { comments: scoped, canClear: clearable.length > 0 || keys.has(counterPrefix + site) };
}

export async function getCollectionList(collectionId: string): Promise<{
  collection: Collection | undefined;
  comments: Comment[];
  canClear: boolean;
}> {
  const colKey = collectionPrefix + collectionId;
  const { comments, items } = await readComments([colKey]);
  const collection = items[colKey] as Collection | undefined;
  const scoped = commentsForCollection(comments, collectionId);
  return {
    collection,
    comments: scoped,
    canClear: Boolean(collection),
  };
}

function nextAfterSite(comments: Comment[], site: string): number {
  // Metadata is sorted by number. Existing v1 comments supply the initial
  // per-site number, without consulting the old global counter or collections.
  return (commentsForSiteWithoutCollection(comments, site).at(-1)?.number ?? 0) + 1;
}

function nextAfterCollection(comments: Comment[], collectionId: string): number {
  return (commentsForCollection(comments, collectionId).at(-1)?.number ?? 0) + 1;
}

export async function getPage(pageUrl: string): Promise<{ comments: Comment[]; nextNumber: number }> {
  const site = siteKey(pageUrl);
  const storage = chrome.storage.local;
  const keys = new Set(await storage.getKeys());
  const commentKeys = [...keys].filter((key) => key.startsWith(prefix));
  const extraKeys = [counterPrefix + site];
  if (keys.has(activeCollectionKey)) extraKeys.push(activeCollectionKey);
  const collectionCounterKeys = [...keys].filter((key) => key.startsWith(collectionCounterPrefix));
  const items = await storage.get([...commentKeys, ...extraKeys, ...collectionCounterKeys]);
  const comments = commentKeys
    .map((key) => items[key] as StoredComment | undefined)
    .filter((comment) => comment !== undefined)
    .map((comment) => withScreenshotFlag(comment, keys))
    .sort(compareComments);

  const rawActive = typeof items[activeCollectionKey] === 'string'
    ? items[activeCollectionKey] as string
    : undefined;
  const activeCollectionId = rawActive && keys.has(collectionPrefix + rawActive) ? rawActive : undefined;

  const nextNumber = activeCollectionId
    ? (items[collectionCounterPrefix + activeCollectionId] as number | undefined) ??
      nextAfterCollection(comments, activeCollectionId)
    : (items[counterPrefix + site] as number | undefined) ?? nextAfterSite(comments, site);

  const url = normalizePageUrl(pageUrl);
  return {
    comments: comments.filter((comment) => comment.pageUrl === url),
    nextNumber,
  };
}

export async function listByPage(pageUrl: string): Promise<Comment[]> {
  return (await getPage(pageUrl)).comments;
}

async function getStoredComment(id: string): Promise<StoredComment | undefined> {
  const key = prefix + id;
  const items = await chrome.storage.local.get(key);
  return items[key] as StoredComment | undefined;
}

export async function get(id: string): Promise<Comment | undefined> {
  const comment = await getStoredComment(id);
  if (!comment) return;
  return withScreenshotFlag(comment, new Set(await chrome.storage.local.getKeys()));
}

export async function getScreenshot(id: string): Promise<string | undefined> {
  const key = screenshotPrefix + id;
  const items = await chrome.storage.local.get(key);
  return items[key] as string | undefined;
}

function isStoreKey(key: string): boolean {
  return key === legacyCounterKey ||
    key === activeCollectionKey ||
    key.startsWith(counterPrefix) ||
    key.startsWith(collectionPrefix) ||
    key.startsWith(collectionCounterPrefix) ||
    key.startsWith(prefix) ||
    key.startsWith(screenshotPrefix);
}

export function subscribe(listener: (changedScreenshotIds: string[]) => void): () => void {
  const onChanged: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local') return;
    const keys = Object.keys(changes);
    if (!keys.some(isStoreKey)) return;
    listener(keys.filter((key) => key.startsWith(screenshotPrefix)).map((key) => key.slice(screenshotPrefix.length)));
  };
  chrome.storage.onChanged.addListener(onChanged);
  return () => chrome.storage.onChanged.removeListener(onChanged);
}

const writeMessage = 'site-comments:write';

type Write =
  | { action: 'add'; input: NewComment }
  | { action: 'update'; id: string; changes: CommentUpdate }
  | { action: 'delete'; id: string }
  | { action: 'clear-site'; site: string }
  | { action: 'clear' }
  | { action: 'set-screenshot'; id: string; dataUrl: string }
  | { action: 'remove-screenshot'; id: string }
  | { action: 'create-collection'; name: string; activate?: boolean }
  | { action: 'rename-collection'; id: string; name: string }
  | { action: 'delete-collection'; id: string }
  | { action: 'set-active-collection'; id: string | null };

type WriteResult = Comment | Collection | string | undefined;

type WriteResponse =
  | { ok: true; result?: WriteResult }
  | { ok: false; error: string };

let workerWrite: ((write: Write) => Promise<WriteResult>) | undefined;

async function requestWrite(write: Write): Promise<WriteResult> {
  if (workerWrite) return workerWrite(write);
  const response: WriteResponse | undefined = await chrome.runtime.sendMessage({ type: writeMessage, write });
  if (!response) throw new Error('The comment store is unavailable.');
  if (!response.ok) throw new Error(response.error);
  return response.result;
}

export async function add(input: NewComment): Promise<Comment> {
  const comment = await requestWrite({ action: 'add', input }) as Comment | undefined;
  if (!comment) throw new Error('The comment was not saved.');
  return comment;
}

export function update(id: string, changes: CommentUpdate): Promise<Comment | undefined> {
  return requestWrite({ action: 'update', id, changes }) as Promise<Comment | undefined>;
}

export async function deleteComment(id: string): Promise<void> {
  await requestWrite({ action: 'delete', id });
}

export async function clearAll(): Promise<void> {
  await requestWrite({ action: 'clear' });
}

export async function clearSite(site: string): Promise<void> {
  await requestWrite({ action: 'clear-site', site });
}

export async function setScreenshot(id: string, dataUrl: string): Promise<void> {
  await requestWrite({ action: 'set-screenshot', id, dataUrl });
}

export async function removeScreenshot(id: string): Promise<void> {
  await requestWrite({ action: 'remove-screenshot', id });
}

export async function createCollection(name: string, options?: { activate?: boolean }): Promise<Collection> {
  const collection = await requestWrite({
    action: 'create-collection',
    name,
    activate: options?.activate,
  }) as Collection | undefined;
  if (!collection) throw new Error('The collection could not be created.');
  return collection;
}

export function renameCollection(id: string, name: string): Promise<Collection | undefined> {
  return requestWrite({ action: 'rename-collection', id, name }) as Promise<Collection | undefined>;
}

export async function deleteCollection(id: string): Promise<void> {
  await requestWrite({ action: 'delete-collection', id });
}

export function setActiveCollection(id: string | null): Promise<string | undefined> {
  return requestWrite({ action: 'set-active-collection', id }) as Promise<string | undefined>;
}

function cleanText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Enter a comment before saving.');
  return trimmed;
}

function cleanCollectionName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Enter a collection name.');
  return trimmed;
}

async function hasDuplicateCollectionName(name: string, excludeId?: string): Promise<boolean> {
  const normalized = name.toLowerCase();
  const collections = await listCollections();
  return collections.some((col) => col.id !== excludeId && col.name.trim().toLowerCase() === normalized);
}

async function applyWrite(write: Write): Promise<WriteResult> {
  const storage = chrome.storage.local;
  switch (write.action) {
    case 'add': {
      const activeItems = await storage.get(activeCollectionKey);
      const rawActive = typeof activeItems[activeCollectionKey] === 'string'
        ? activeItems[activeCollectionKey] as string
        : undefined;
      let collectionId: string | undefined;
      if (rawActive) {
        const colItems = await storage.get(collectionPrefix + rawActive);
        if (colItems[collectionPrefix + rawActive]) {
          collectionId = rawActive;
        } else {
          await storage.remove(activeCollectionKey);
        }
      }

      let counterKey: string;
      let number: number;
      if (collectionId) {
        counterKey = collectionCounterPrefix + collectionId;
        const items = await storage.get(counterKey);
        number = (items[counterKey] as number | undefined) ?? nextAfterCollection(await listAll(), collectionId);
      } else {
        const site = siteKey(write.input.pageUrl);
        counterKey = counterPrefix + site;
        const items = await storage.get(counterKey);
        number = (items[counterKey] as number | undefined) ?? nextAfterSite(await listAll(), site);
      }

      const time = new Date().toISOString();
      const { viewportWidth, phonePreset } = write.input;
      const comment: StoredComment = {
        pageTitle: write.input.pageTitle,
        anchor: write.input.anchor,
        id: crypto.randomUUID(),
        text: cleanText(write.input.text),
        pageUrl: normalizePageUrl(write.input.pageUrl),
        number,
        createdAt: time,
        updatedAt: time,
        done: false,
        ...(collectionId ? { collectionId } : {}),
        ...(viewportWidth !== undefined && Number.isInteger(viewportWidth) && viewportWidth > 0 ? { viewportWidth } : {}),
        ...(isPhonePreset(phonePreset) ? { phonePreset } : {}),
      };
      // Persist the pin and next number in the same storage operation.
      await storage.set({ [prefix + comment.id]: comment, [counterKey]: number + 1 });
      return { ...comment, hasScreenshot: false };
    }
    case 'update': {
      const existing = await get(write.id);
      if (!existing) return;
      const { text, done } = write.changes;
      const { hasScreenshot, ...stored } = existing;
      const comment: StoredComment = {
        ...stored,
        text: text === undefined ? existing.text : cleanText(text),
        done: done ?? existing.done,
        updatedAt: new Date().toISOString(),
      };
      await storage.set({ [prefix + comment.id]: comment });
      return { ...comment, hasScreenshot };
    }
    case 'delete': {
      const existing = await getStoredComment(write.id);
      if (existing) {
        if (existing.collectionId) {
          const counterKey = collectionCounterPrefix + existing.collectionId;
          const items = await storage.get(counterKey);
          if (items[counterKey] === undefined) {
            await storage.set({ [counterKey]: nextAfterCollection(await listAll(), existing.collectionId) });
          }
        } else {
          const site = siteKey(existing.pageUrl);
          const counterKey = counterPrefix + site;
          const items = await storage.get(counterKey);
          // Seed the counter before deleting a legacy comment, which may be
          // the site's highest number or its last remaining comment.
          if (items[counterKey] === undefined) {
            await storage.set({ [counterKey]: nextAfterSite(await listAll(), site) });
          }
        }
      }
      await storage.remove([prefix + write.id, screenshotPrefix + write.id]);
      return;
    }
    case 'clear-site': {
      const comments = commentsForSiteWithoutCollection(await listAll(), write.site);
      await storage.remove([
        counterPrefix + write.site,
        ...comments.flatMap(({ id }) => [prefix + id, screenshotPrefix + id]),
      ]);
      return;
    }
    case 'clear': {
      const keys = await storage.getKeys();
      await storage.remove(keys.filter(isStoreKey));
      return;
    }
    case 'set-screenshot':
      if (!(await getStoredComment(write.id))) throw new Error('This comment has been deleted.');
      await storage.set({ [screenshotPrefix + write.id]: write.dataUrl });
      return;
    case 'remove-screenshot':
      await storage.remove(screenshotPrefix + write.id);
      return;
    case 'create-collection': {
      const name = cleanCollectionName(write.name);
      if (await hasDuplicateCollectionName(name)) {
        throw new Error('A collection with that name already exists.');
      }
      const collection: Collection = {
        id: crypto.randomUUID(),
        name,
        createdAt: new Date().toISOString(),
      };
      const updates: Record<string, unknown> = { [collectionPrefix + collection.id]: collection };
      if (write.activate) updates[activeCollectionKey] = collection.id;
      await storage.set(updates);
      return collection;
    }
    case 'rename-collection': {
      const existing = await getCollection(write.id);
      if (!existing) return;
      const name = cleanCollectionName(write.name);
      if (await hasDuplicateCollectionName(name, existing.id)) {
        throw new Error('A collection with that name already exists.');
      }
      const updated: Collection = { ...existing, name };
      await storage.set({ [collectionPrefix + updated.id]: updated });
      return updated;
    }
    case 'delete-collection': {
      const all = await listAll();
      const comments = commentsForCollection(all, write.id);
      const activeItems = await storage.get(activeCollectionKey);
      const keysToRemove = [
        collectionPrefix + write.id,
        collectionCounterPrefix + write.id,
        ...comments.flatMap(({ id }) => [prefix + id, screenshotPrefix + id]),
      ];
      if (activeItems[activeCollectionKey] === write.id) {
        keysToRemove.push(activeCollectionKey);
      }
      await storage.remove(keysToRemove);
      return;
    }
    case 'set-active-collection': {
      if (write.id === null) {
        await storage.remove(activeCollectionKey);
        return;
      }
      const existing = await getCollection(write.id);
      if (!existing) throw new Error('This collection no longer exists.');
      await storage.set({ [activeCollectionKey]: write.id });
      return write.id;
    }
  }
}

/** Register once in the service worker. All extension contexts send mutations here. */
export function registerStore(): void {
  let pending = Promise.resolve();

  const enqueue = (request: Write) => {
    const write = pending.then(() => applyWrite(request));
    pending = write.then(() => undefined, () => undefined);
    return write;
  };
  workerWrite = enqueue;

  chrome.runtime.onMessage.addListener((message, sender, sendResponse: (response: WriteResponse) => void) => {
    if (sender.id !== chrome.runtime.id || message?.type !== writeMessage) return;

    void enqueue(message.write as Write).then(
      (result) => sendResponse(result !== undefined ? { ok: true, result } : { ok: true }),
      (error: unknown) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'The comment could not be saved.',
      }),
    );
    return true;
  });
}
