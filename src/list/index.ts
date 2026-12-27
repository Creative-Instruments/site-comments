import { clearAll, clearSite, deleteComment, getList, getScreenshot, siteKey, siteName, subscribe, update, type Comment } from '../store';
import { prepareClipboardScreenshots, screenshotDataUrlToPngBlob } from './clipboard-images';
import { groupComments, isScreenshot, pageLink, toClipboardHtml, toHtmlFile, toMarkdown, type PageGroup } from './export';
import './list.css';

const count = document.querySelector<HTMLParagraphElement>('#count')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const empty = document.querySelector<HTMLParagraphElement>('#empty')!;
const groupList = document.querySelector<HTMLDivElement>('#groups')!;
const siteList = document.querySelector<HTMLUListElement>('#sites')!;
const siteTemplate = document.querySelector<HTMLTemplateElement>('#site-row')!;
const groupTemplate = document.querySelector<HTMLTemplateElement>('#page-group')!;
const commentTemplate = document.querySelector<HTMLTemplateElement>('#comment')!;
const hideDone = document.querySelector<HTMLInputElement>('#hide-done')!;
const clear = document.querySelector<HTMLButtonElement>('#clear')!;
const copyRich = document.querySelector<HTMLButtonElement>('#copy-rich')!;
const copyMarkdown = document.querySelector<HTMLButtonElement>('#copy-markdown')!;
const saveHtml = document.querySelector<HTMLButtonElement>('#save-html')!;
const formatTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const site = new URL(location.href).searchParams.get('site') || undefined;
const name = site === undefined ? 'All sites' : siteName(site);

document.title = `${name} | Site Comments`;
document.querySelector('#title')!.textContent = name;
for (const id of ['all-sites', 'exports', 'site-filter']) {
  document.querySelector<HTMLElement>(`#${id}`)!.hidden = site === undefined;
}
siteList.hidden = site !== undefined;
if (site !== undefined) clear.textContent = 'Clear this site';

const siteRows = new Map<string, HTMLElement>();
const sections = new Map<string, HTMLElement>();
const cards = new Map<string, HTMLElement>();
const busy = new WeakSet<HTMLButtonElement | HTMLInputElement>();
const changedScreenshots = new Set<string>();
const pendingScreenshots = new Map<Element, Comment>();
const screenshotObserver = new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    const comment = pendingScreenshots.get(target);
    if (!isIntersecting || !comment) continue;
    screenshotObserver.unobserve(target);
    void renderScreenshot(target, comment);
  }
}, { rootMargin: '200px' });

let comments: Comment[] = [];
let shownGroups: PageGroup[] = [];
let refreshVersion = 0;
let hasLoaded = false;
let canClear = false;
const deletedWhileEditing = 'This comment was deleted in another tab.';

function stopObserving(target: Element): void {
  pendingScreenshots.delete(target);
  screenshotObserver.unobserve(target);
}

async function renderScreenshot(target: Element, comment: Comment): Promise<void> {
  try {
    const data = await getScreenshot(comment.id);
    if (pendingScreenshots.get(target) !== comment) return;
    if (!isScreenshot(data)) throw new Error();
    const image = document.createElement('img');
    image.alt = `Screenshot for comment ${comment.number}`;
    image.addEventListener('error', () => {
      if (image.parentElement === target) target.textContent = 'Screenshot unavailable.';
    }, { once: true });
    image.src = data;
    target.replaceChildren(image);
  } catch {
    if (pendingScreenshots.get(target) === comment) target.textContent = 'Screenshot unavailable.';
  } finally {
    if (pendingScreenshots.get(target) === comment) pendingScreenshots.delete(target);
  }
}

function reportError(error: unknown): void {
  status.textContent = error instanceof Error ? error.message : 'Something went wrong. Try again.';
}

async function run(control: HTMLButtonElement | HTMLInputElement, action: () => Promise<void>): Promise<void> {
  busy.add(control);
  control.disabled = true;
  status.textContent = '';
  try {
    await action();
  } catch (error) {
    reportError(error);
  } finally {
    busy.delete(control);
    control.disabled = false;
    updateControls();
  }
}

function populateCard(card: HTMLElement, comment: Comment, screenshotChanged: boolean): void {
  const time = card.querySelector('time')!;
  time.dateTime = comment.createdAt;
  time.textContent = formatTime.format(new Date(comment.createdAt));
  card.querySelector('h3')!.textContent = `#${comment.number}`;
  card.querySelector('.comment-text')!.textContent = comment.text;
  card.querySelector<HTMLInputElement>('input')!.checked = comment.done;
  card.querySelector<HTMLButtonElement>('.copy-screenshot')!.hidden = !comment.hasScreenshot;
  const screenshot = card.querySelector<HTMLDivElement>('.screenshot')!;
  if (comment.hasScreenshot && (screenshot.hidden || screenshotChanged)) {
    screenshot.hidden = false;
    pendingScreenshots.set(screenshot, comment);
    screenshotObserver.observe(screenshot);
  } else if (!comment.hasScreenshot && !screenshot.hidden) {
    screenshot.hidden = true;
    screenshot.replaceChildren();
    stopObserving(screenshot);
  }
}

function createCard({ id, number }: Comment): HTMLElement {
  const card = commentTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
  const done = card.querySelector<HTMLInputElement>('input')!;
  const copyScreenshot = card.querySelector<HTMLButtonElement>('.copy-screenshot')!;
  const edit = card.querySelector<HTMLButtonElement>('.edit')!;
  const remove = card.querySelector<HTMLButtonElement>('.delete')!;
  const cancel = card.querySelector<HTMLButtonElement>('.cancel')!;
  const form = card.querySelector('form')!;
  const text = card.querySelector<HTMLParagraphElement>('.comment-text')!;
  const textarea = form.querySelector('textarea')!;
  const save = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const actions = card.querySelector<HTMLDivElement>('.comment-actions')!;

  done.setAttribute('aria-label', `Done for comment ${number}`);
  copyScreenshot.setAttribute('aria-label', `Copy screenshot for comment ${number}`);
  edit.setAttribute('aria-label', `Edit comment ${number}`);
  remove.setAttribute('aria-label', `Delete comment ${number}`);
  copyScreenshot.addEventListener('click', () => {
    void run(copyScreenshot, async () => {
      // Start the clipboard write inside the click handler before reading and converting the screenshot.
      let imageError: Error | undefined;
      const png = getScreenshot(id).then((data) => screenshotDataUrlToPngBlob(data));
      void png.catch((error: unknown) => {
        imageError = error instanceof Error ? error : new Error('Could not copy the screenshot.');
      });
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      } catch {
        await png.catch(() => undefined);
        throw imageError ?? new Error('Could not copy the screenshot. Try again.');
      }
      status.textContent = `Screenshot for comment #${number} copied.`;
    });
  });
  done.addEventListener('change', () => {
    const checked = done.checked;
    void run(done, async () => {
      try {
        await update(id, { done: checked });
      } catch (error) {
        const current = comments.find((comment) => comment.id === id);
        if (current) done.checked = current.done;
        throw error;
      }
    });
  });
  remove.addEventListener('click', () => { void run(remove, () => deleteComment(id)); });

  function setEditing(open: boolean): void {
    form.hidden = !open;
    actions.hidden = open;
    text.hidden = open;
    if (open) {
      textarea.value = text.textContent ?? '';
      textarea.focus();
    } else {
      edit.focus();
    }
  }

  edit.addEventListener('click', () => setEditing(true));
  cancel.addEventListener('click', () => setEditing(false));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(save, async () => {
      const updated = await update(id, { text: textarea.value });
      if (!updated) throw new Error(deletedWhileEditing);
      text.textContent = updated.text;
      setEditing(false);
    });
  });
  return card;
}

function placeChildren(parent: HTMLElement, children: HTMLElement[]): void {
  const kept = new Set(children);
  for (const child of Array.from(parent.children)) {
    if (!kept.has(child as HTMLElement)) child.remove();
  }
  for (const [index, child] of children.entries()) {
    const atIndex = parent.children[index] ?? null;
    if (atIndex !== child) parent.insertBefore(child, atIndex);
  }
}

function updateControls(): void {
  clear.disabled = busy.has(clear) || !canClear;
  for (const button of [copyRich, copyMarkdown, saveHtml]) {
    button.disabled = busy.has(button) || shownGroups.length === 0;
  }
}

function quantity(total: number, noun: string): string {
  return `${total} ${noun}${total === 1 ? '' : 's'}`;
}

function renderSites(): void {
  const sites = new Map<string, { total: number; open: number; lastComment: string }>();
  for (const comment of comments) {
    const key = siteKey(comment.pageUrl);
    let summary = sites.get(key);
    if (!summary) {
      summary = { total: 0, open: 0, lastComment: comment.createdAt };
      sites.set(key, summary);
    }
    summary.total++;
    if (!comment.done) summary.open++;
    if (comment.createdAt > summary.lastComment) summary.lastComment = comment.createdAt;
  }

  for (const key of siteRows.keys()) {
    if (!sites.has(key)) siteRows.delete(key);
  }
  const ordered = [...sites].sort(([keyA, a], [keyB, b]) =>
    b.lastComment.localeCompare(a.lastComment) || siteName(keyA).localeCompare(siteName(keyB)));
  const rows = ordered.map(([key, summary]) => {
    let row = siteRows.get(key);
    if (!row) {
      row = siteTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
      row.querySelector('a')!.href = `list.html?${new URLSearchParams({ site: key })}`;
      row.querySelector('h2')!.textContent = siteName(key);
      siteRows.set(key, row);
    }
    row.querySelector('.site-count')!.textContent = `${quantity(summary.total, 'comment')} · ${summary.open} not done`;
    const time = row.querySelector('time')!;
    time.dateTime = summary.lastComment;
    time.textContent = formatTime.format(new Date(summary.lastComment));
    return row;
  });
  placeChildren(siteList, rows);
  count.textContent = `${quantity(rows.length, 'site')} · ${quantity(comments.length, 'comment')}`;
  empty.hidden = rows.length > 0;
  empty.textContent = 'Sites with pinned comments will appear here.';
  updateControls();
}

function renderComments(): void {
  shownGroups = groupComments(comments)
    .map((group) => ({ ...group, comments: group.comments.filter((comment) => !hideDone.checked || !comment.done) }))
    .filter((group) => group.comments.length > 0);
  const shown = shownGroups.flatMap((group) => group.comments);
  const shownIds = new Set(shown.map(({ id }) => id));
  const shownUrls = new Set(shownGroups.map(({ url }) => url));
  const existingIds = new Set(comments.map(({ id }) => id));

  for (const [id, card] of cards) {
    if (shownIds.has(id)) continue;
    if (!existingIds.has(id) && !card.querySelector('form')!.hidden) status.textContent = deletedWhileEditing;
    stopObserving(card.querySelector('.screenshot')!);
    cards.delete(id);
  }
  for (const url of sections.keys()) {
    if (!shownUrls.has(url)) sections.delete(url);
  }

  const groups = shownGroups.map((group) => {
    let section = sections.get(group.url);
    if (!section) {
      section = groupTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
      sections.set(group.url, section);
    }
    section.querySelector('h2')!.textContent = group.title;
    const address = section.querySelector('a')!;
    address.textContent = group.url;
    const href = pageLink(group.url);
    if (href) address.href = href;
    else address.removeAttribute('href');

    const rows = group.comments.map((comment) => {
      let card = cards.get(comment.id);
      if (!card) {
        card = createCard(comment);
        cards.set(comment.id, card);
      }
      populateCard(card, comment, changedScreenshots.has(comment.id));
      return card;
    });
    placeChildren(section.querySelector<HTMLDivElement>('.comments')!, rows);
    return section;
  });
  placeChildren(groupList, groups);

  count.textContent = hideDone.checked
    ? `${shown.length} of ${comments.length} shown`
    : quantity(comments.length, 'comment');
  updateControls();
  empty.hidden = shown.length > 0;
  empty.textContent = comments.length ? 'All comments are done.' : 'Comments you pin on a page will appear here.';
}

async function refresh(): Promise<void> {
  const version = ++refreshVersion;
  try {
    const latest = await getList(site);
    if (version !== refreshVersion) return;
    comments = latest.comments;
    canClear = latest.canClear;
    if (site === undefined) renderSites();
    else renderComments();
    hasLoaded = true;
    changedScreenshots.clear();
  } catch (error) {
    if (version !== refreshVersion) return;
    if (!hasLoaded) count.textContent = 'Comments unavailable';
    reportError(error);
  }
}

async function loadScreenshots(groups: PageGroup[]): Promise<{ images: Map<string, string>; missing: number }> {
  const withScreenshots = groups.flatMap(({ comments }) => comments.filter(({ hasScreenshot }) => hasScreenshot));
  const entries = await Promise.all(withScreenshots.map(async ({ id }) =>
    [id, await getScreenshot(id).catch(() => undefined)] as const));
  const images = new Map(entries.filter((entry): entry is readonly [string, string] => isScreenshot(entry[1])));
  return { images, missing: withScreenshots.length - images.size };
}

function exportStatus(message: string, missing: number): string {
  return missing === 0 ? message : `${message} ${missing} screenshot${missing === 1 ? '' : 's'} could not be included.`;
}

function download(html: string): void {
  const now = new Date();
  const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  const fileSite = name.replace(/[^a-z0-9.-]+/gi, '-').replace(/^-+|-+$/g, '') || 'site';
  link.download = `site-comments-${fileSite}-${localDate}.html`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

hideDone.addEventListener('change', renderComments);
clear.addEventListener('click', () => {
  const hiddenDone = hideDone.checked && comments.some(({ done }) => done) ? ', including hidden done comments' : '';
  const total = quantity(comments.length, 'comment');
  const resetOnly = site !== undefined && comments.length === 0;
  let prompt = site === undefined
    ? `Delete ${total} across all sites? This cannot be undone.`
    : `Delete ${total} for ${name}${hiddenDone}? To keep a copy, choose Save as HTML file first. This cannot be undone.`;
  if (resetOnly) prompt = `Restart numbering for ${name}?`;
  if (!canClear || !window.confirm(prompt)) return;
  void run(clear, async () => {
    if (site === undefined) {
      await clearAll();
      status.textContent = 'All comments cleared.';
    } else {
      await clearSite(site);
      status.textContent = resetOnly ? `Numbering restarted for ${name}.` : `Comments cleared for ${name}.`;
    }
  });
});
copyMarkdown.addEventListener('click', () => {
  void run(copyMarkdown, async () => {
    await navigator.clipboard.writeText(toMarkdown(shownGroups, name));
    status.textContent = 'Markdown copied.';
  });
});
copyRich.addEventListener('click', () => {
  const groups = shownGroups;
  void run(copyRich, async () => {
    // Start the write in the click handler before reading and converting screenshots.
    const screenshots = prepareClipboardScreenshots(groups, getScreenshot);
    void screenshots.catch(() => undefined);
    const html = screenshots.then(({ images }) => new Blob([toClipboardHtml(groups, images, name)], { type: 'text/html' }));
    void html.catch(() => undefined);
    const markdown = new Blob([toMarkdown(groups, name)], { type: 'text/plain' });
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': markdown })]);
    const { images, missing } = await screenshots;
    status.textContent = exportStatus(images.size > 0 ? 'Copied with screenshots.' : 'Comments copied.', missing);
  });
});
saveHtml.addEventListener('click', () => {
  const groups = shownGroups;
  void run(saveHtml, async () => {
    const { images, missing } = await loadScreenshots(groups);
    download(toHtmlFile(groups, images, name));
    status.textContent = exportStatus('HTML file prepared.', missing);
  });
});

subscribe((ids) => {
  for (const id of ids) changedScreenshots.add(id);
  void refresh();
});
void refresh();
