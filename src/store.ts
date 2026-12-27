export interface Anchor {
  selector: string;
  hash?: string;
  elementCheck?: { tagName: string; text: string };
  xFraction: number;
  yFraction: number;
  pageX: number;
  pageY: number;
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
}

type StoredComment = Omit<Comment, 'hasScreenshot'>;

export type NewComment = Pick<Comment, 'pageUrl' | 'pageTitle' | 'text' | 'anchor'>;
export type CommentUpdate = Partial<Pick<Comment, 'text' | 'done'>>;

const prefix = 'site-comments:comment:';
const screenshotPrefix = 'site-comments:shot:';
const counterPrefix = 'site-comments:site-next:';
const legacyCounterKey = 'site-comments:next-number';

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

async function readComments(counter?: string) {
  const storage = chrome.storage.local;
  const keys = new Set(await storage.getKeys());
  const commentKeys = [...keys].filter((key) => key.startsWith(prefix));
  const items = await storage.get(counter ? [...commentKeys, counter] : commentKeys);
  const comments = commentKeys
    .map((key) => items[key] as StoredComment | undefined)
    .filter((comment) => comment !== undefined)
    .map((comment) => withScreenshotFlag(comment, keys))
    .sort((a, b) => a.number - b.number);
  return { comments, keys, nextNumber: counter ? items[counter] as number | undefined : undefined };
}

export async function listAll(): Promise<Comment[]> {
  return (await readComments()).comments;
}

function commentsForSite(comments: Comment[], site: string): Comment[] {
  return comments.filter((comment) => siteKey(comment.pageUrl) === site);
}

export async function getList(site?: string): Promise<{ comments: Comment[]; canClear: boolean }> {
  const { comments, keys } = await readComments();
  if (site === undefined) {
    return { comments, canClear: [...keys].some(isCommentKey) };
  }
  const scoped = commentsForSite(comments, site);
  return { comments: scoped, canClear: scoped.length > 0 || keys.has(counterPrefix + site) };
}

function nextAfter(comments: Comment[], site: string): number {
  // Metadata is sorted by number. Existing v1 comments supply the initial
  // per-site number, without consulting the old global counter.
  return (commentsForSite(comments, site).at(-1)?.number ?? 0) + 1;
}

export async function getPage(pageUrl: string): Promise<{ comments: Comment[]; nextNumber: number }> {
  const site = siteKey(pageUrl);
  const { comments, nextNumber } = await readComments(counterPrefix + site);
  const url = normalizePageUrl(pageUrl);
  return {
    comments: comments.filter((comment) => comment.pageUrl === url),
    nextNumber: nextNumber ?? nextAfter(comments, site),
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

function isCommentKey(key: string): boolean {
  return key === legacyCounterKey || key.startsWith(counterPrefix) ||
    key.startsWith(prefix) || key.startsWith(screenshotPrefix);
}

export function subscribe(listener: (changedScreenshotIds: string[]) => void): () => void {
  const onChanged: Parameters<typeof chrome.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local') return;
    const keys = Object.keys(changes);
    if (!keys.some(isCommentKey)) return;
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
  | { action: 'remove-screenshot'; id: string };

type WriteResponse =
  | { ok: true; result?: Comment }
  | { ok: false; error: string };

let workerWrite: ((write: Write) => Promise<Comment | undefined>) | undefined;

async function requestWrite(write: Write): Promise<Comment | undefined> {
  if (workerWrite) return workerWrite(write);
  const response: WriteResponse | undefined = await chrome.runtime.sendMessage({ type: writeMessage, write });
  if (!response) throw new Error('The comment store is unavailable.');
  if (!response.ok) throw new Error(response.error);
  return response.result;
}

export async function add(input: NewComment): Promise<Comment> {
  const comment = await requestWrite({ action: 'add', input });
  if (!comment) throw new Error('The comment was not saved.');
  return comment;
}

export function update(id: string, changes: CommentUpdate): Promise<Comment | undefined> {
  return requestWrite({ action: 'update', id, changes });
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

function cleanText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Enter a comment before saving.');
  return trimmed;
}

async function applyWrite(write: Write): Promise<Comment | undefined> {
  const storage = chrome.storage.local;
  switch (write.action) {
    case 'add': {
      const site = siteKey(write.input.pageUrl);
      const counterKey = counterPrefix + site;
      const items = await storage.get(counterKey);
      const number = (items[counterKey] as number | undefined) ?? nextAfter(await listAll(), site);
      const time = new Date().toISOString();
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
        const site = siteKey(existing.pageUrl);
        const counterKey = counterPrefix + site;
        const items = await storage.get(counterKey);
        // Seed the counter before deleting a legacy comment, which may be
        // the site's highest number or its last remaining comment.
        if (items[counterKey] === undefined) {
          await storage.set({ [counterKey]: nextAfter(await listAll(), site) });
        }
      }
      await storage.remove([prefix + write.id, screenshotPrefix + write.id]);
      return;
    }
    case 'clear-site': {
      const comments = commentsForSite(await listAll(), write.site);
      await storage.remove([
        counterPrefix + write.site,
        ...comments.flatMap(({ id }) => [prefix + id, screenshotPrefix + id]),
      ]);
      return;
    }
    case 'clear': {
      const keys = await storage.getKeys();
      await storage.remove(keys.filter(isCommentKey));
      return;
    }
    case 'set-screenshot':
      if (!(await getStoredComment(write.id))) throw new Error('This comment has been deleted.');
      await storage.set({ [screenshotPrefix + write.id]: write.dataUrl });
      return;
    case 'remove-screenshot':
      await storage.remove(screenshotPrefix + write.id);
      return;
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
      (result) => sendResponse(result ? { ok: true, result } : { ok: true }),
      (error: unknown) => sendResponse({
        ok: false,
        error: error instanceof Error ? error.message : 'The comment could not be saved.',
      }),
    );
    return true;
  });
}
