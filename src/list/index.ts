import { viewportLabel } from '../screen';
import {
  clearAll,
  clearSite,
  deleteCollection,
  deleteComment,
  getCollectionList,
  getList,
  getScreenshot,
  listCollections,
  renameCollection,
  siteKey,
  siteName,
  subscribe,
  update,
  type Collection,
  type Comment,
} from '../store';
import { prepareClipboardScreenshots, screenshotDataUrlToPngBlob } from './clipboard-images';
import {
  groupComments,
  groupCommentsBySite,
  isScreenshot,
  pageLink,
  toClipboardHtml,
  toCollectionClipboardHtml,
  toCollectionHtmlFile,
  toCollectionMarkdown,
  toHtmlFile,
  toMarkdown,
  type PageGroup,
  type SiteGroup,
} from './export';
import './list.css';

const titleHeading = document.querySelector<HTMLHeadingElement>('#title')!;
const count = document.querySelector<HTMLParagraphElement>('#count')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;
const empty = document.querySelector<HTMLParagraphElement>('#empty')!;
const groupList = document.querySelector<HTMLDivElement>('#groups')!;
const collectionsSection = document.querySelector<HTMLElement>('#collections-section')!;
const collectionList = document.querySelector<HTMLUListElement>('#collections')!;
const sitesSection = document.querySelector<HTMLElement>('#sites-section')!;
const sitesHeading = document.querySelector<HTMLHeadingElement>('#sites-heading')!;
const siteList = document.querySelector<HTMLUListElement>('#sites')!;
const collectionTemplate = document.querySelector<HTMLTemplateElement>('#collection-row')!;
const siteTemplate = document.querySelector<HTMLTemplateElement>('#site-row')!;
const siteGroupTemplate = document.querySelector<HTMLTemplateElement>('#site-group')!;
const groupTemplate = document.querySelector<HTMLTemplateElement>('#page-group')!;
const collectionGroupTemplate = document.querySelector<HTMLTemplateElement>('#collection-page-group')!;
const commentTemplate = document.querySelector<HTMLTemplateElement>('#comment')!;
const hideDone = document.querySelector<HTMLInputElement>('#hide-done')!;
const clear = document.querySelector<HTMLButtonElement>('#clear')!;
const copyRich = document.querySelector<HTMLButtonElement>('#copy-rich')!;
const copyMarkdown = document.querySelector<HTMLButtonElement>('#copy-markdown')!;
const saveHtml = document.querySelector<HTMLButtonElement>('#save-html')!;
const allSitesLink = document.querySelector<HTMLAnchorElement>('#all-sites')!;
const exportsBar = document.querySelector<HTMLElement>('#exports')!;
const siteFilter = document.querySelector<HTMLElement>('#site-filter')!;
const formatTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const searchParams = new URL(location.href).searchParams;
const collectionId = searchParams.get('collection') || undefined;
const site = collectionId === undefined ? (searchParams.get('site') || undefined) : undefined;
const mode: 'all' | 'site' | 'collection' = collectionId !== undefined ? 'collection' : site !== undefined ? 'site' : 'all';

let currentCollection: Collection | undefined;
let collections: Collection[] = [];
let collectionsById = new Map<string, Collection>();
let hasLoaded = false;
let pageTitle = mode === 'all' ? 'All sites' : mode === 'site' ? siteName(site!) : 'Collection';

function updateHeader(): void {
  if (mode === 'all') {
    pageTitle = 'All sites';
    allSitesLink.hidden = true;
    exportsBar.hidden = true;
    siteFilter.hidden = true;
    clear.hidden = false;
    clear.textContent = 'Clear all';
  } else if (mode === 'site') {
    pageTitle = siteName(site!);
    allSitesLink.hidden = false;
    exportsBar.hidden = false;
    siteFilter.hidden = false;
    clear.hidden = false;
    clear.textContent = 'Clear this site';
  } else {
    pageTitle = currentCollection ? currentCollection.name : hasLoaded ? 'Collection not found' : 'Collection';
    allSitesLink.hidden = false;
    exportsBar.hidden = !currentCollection;
    siteFilter.hidden = !currentCollection;
    clear.hidden = !currentCollection;
    clear.textContent = 'Delete collection';
  }
  document.title = `${pageTitle} | Site Comments`;
  titleHeading.textContent = pageTitle;
}

updateHeader();

const collectionRows = new Map<string, HTMLElement>();
const siteRows = new Map<string, HTMLElement>();
const siteSections = new Map<string, HTMLElement>();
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
let shownSiteGroups: SiteGroup[] = [];
let refreshVersion = 0;
let canClear = false;
const deletedWhileEditing = 'This comment was deleted in another tab.';
const collectionDeletedWhileEditing = 'This collection was deleted in another tab.';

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
  const header = card.querySelector('.comment-header')!;
  const numberHeading = header.querySelector('.comment-number')!;
  const time = header.querySelector('time')!;
  time.dateTime = comment.createdAt;
  time.textContent = formatTime.format(new Date(comment.createdAt));
  numberHeading.textContent = `#${comment.number}`;
  const widthLabel = header.querySelector<HTMLElement>('.viewport-label')!;
  widthLabel.textContent = viewportLabel(comment.viewportWidth, comment.phonePreset) ?? '';
  widthLabel.hidden = !widthLabel.textContent;
  const existingLabel = header.querySelector<HTMLAnchorElement>('.collection-label');
  const collection = mode === 'site' && comment.collectionId ? collectionsById.get(comment.collectionId) : undefined;
  if (collection) {
    const label = existingLabel ?? document.createElement('a');
    label.className = 'collection-label';
    label.textContent = collection.name;
    label.href = `list.html?${new URLSearchParams({ collection: collection.id })}`;
    if (!existingLabel) numberHeading.after(label);
  } else if (existingLabel) {
    existingLabel.remove();
  }
  const commentLabel = collection ? `comment ${comment.number} · ${collection.name}` : `comment ${comment.number}`;
  const done = card.querySelector<HTMLInputElement>('input')!;
  const copyScreenshot = card.querySelector<HTMLButtonElement>('.copy-screenshot')!;
  done.checked = comment.done;
  done.setAttribute('aria-label', `Done for ${commentLabel}`);
  copyScreenshot.hidden = !comment.hasScreenshot;
  copyScreenshot.setAttribute('aria-label', `Copy screenshot for ${commentLabel}`);
  card.querySelector<HTMLButtonElement>('.edit')!.setAttribute('aria-label', `Edit ${commentLabel}`);
  card.querySelector<HTMLButtonElement>('.delete')!.setAttribute('aria-label', `Delete ${commentLabel}`);
  card.querySelector('.comment-text')!.textContent = comment.text;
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
  if (mode === 'collection') {
    const existingHeading = card.querySelector('.comment-number')!;
    const heading = document.createElement('h4');
    heading.className = 'comment-number';
    existingHeading.replaceWith(heading);
  }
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
  cancel.addEventListener('click', () => {
    setEditing(false);
    if (mode === 'collection' && !currentCollection) renderComments();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(save, async () => {
      const updated = await update(id, { text: textarea.value });
      if (!updated) {
        throw new Error(mode === 'collection' && !currentCollection ? collectionDeletedWhileEditing : deletedWhileEditing);
      }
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

function deleteCollectionPrompt(commentCount: number): string {
  if (commentCount === 0) return 'Delete the collection? This cannot be undone.';
  return `Delete the collection and its ${quantity(commentCount, 'comment')}? This cannot be undone.`;
}

function createCollectionRow(collectionIdValue: string): HTMLElement {
  const row = collectionTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
  const link = row.querySelector<HTMLAnchorElement>('.collection-link')!;
  const actions = row.querySelector<HTMLDivElement>('.collection-actions')!;
  const rename = actions.querySelector<HTMLButtonElement>('.rename')!;
  const remove = actions.querySelector<HTMLButtonElement>('.delete')!;
  const form = row.querySelector<HTMLFormElement>('.rename-form')!;
  const input = form.querySelector<HTMLInputElement>('input')!;
  const save = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const cancel = form.querySelector<HTMLButtonElement>('.cancel')!;

  link.href = `list.html?${new URLSearchParams({ collection: collectionIdValue })}`;

  function setRenaming(open: boolean): void {
    form.hidden = !open;
    actions.hidden = open;
    if (open) {
      const current = collectionsById.get(collectionIdValue);
      input.value = current?.name ?? '';
      input.focus();
      input.select();
    } else {
      rename.focus();
    }
  }

  rename.addEventListener('click', () => setRenaming(true));
  cancel.addEventListener('click', () => setRenaming(false));
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(save, async () => {
      const updated = await renameCollection(collectionIdValue, input.value);
      if (!updated) throw new Error(collectionDeletedWhileEditing);
      setRenaming(false);
    });
  });
  remove.addEventListener('click', () => {
    const total = comments.filter((comment) => comment.collectionId === collectionIdValue).length;
    if (!window.confirm(deleteCollectionPrompt(total))) return;
    void run(remove, async () => {
      await deleteCollection(collectionIdValue);
      status.textContent = 'Collection deleted.';
    });
  });
  return row;
}

function renderAllIndex(): void {
  const countsByCollection = new Map<string, { total: number; open: number }>();
  for (const comment of comments) {
    if (!comment.collectionId) continue;
    let summary = countsByCollection.get(comment.collectionId);
    if (!summary) {
      summary = { total: 0, open: 0 };
      countsByCollection.set(comment.collectionId, summary);
    }
    summary.total++;
    if (!comment.done) summary.open++;
  }

  const existingCollectionIds = new Set(collections.map(({ id }) => id));
  for (const [id, row] of collectionRows) {
    if (existingCollectionIds.has(id)) continue;
    if (!row.querySelector<HTMLFormElement>('.rename-form')!.hidden) {
      status.textContent = collectionDeletedWhileEditing;
    }
    collectionRows.delete(id);
  }

  const colRows = collections.map((collection) => {
    let row = collectionRows.get(collection.id);
    if (!row) {
      row = createCollectionRow(collection.id);
      collectionRows.set(collection.id, row);
    }
    const summary = countsByCollection.get(collection.id) ?? { total: 0, open: 0 };
    row.querySelector('h3')!.textContent = collection.name;
    row.querySelector('.collection-count')!.textContent = summary.total > 0
      ? `${quantity(summary.total, 'comment')} · ${summary.open} not done`
      : '0 comments';
    row.querySelector<HTMLButtonElement>('.rename')!.setAttribute('aria-label', `Rename ${collection.name}`);
    row.querySelector<HTMLButtonElement>('.delete')!.setAttribute('aria-label', `Delete ${collection.name}`);
    return row;
  });
  placeChildren(collectionList, colRows);
  collectionsSection.hidden = colRows.length === 0;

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
  sitesSection.hidden = rows.length === 0;
  sitesHeading.hidden = colRows.length === 0 || rows.length === 0;

  count.textContent = colRows.length > 0
    ? `${quantity(colRows.length, 'collection')} · ${quantity(rows.length, 'site')} · ${quantity(comments.length, 'comment')}`
    : `${quantity(rows.length, 'site')} · ${quantity(comments.length, 'comment')}`;
  empty.hidden = rows.length > 0 || colRows.length > 0;
  empty.textContent = 'Sites with pinned comments will appear here.';
  updateControls();
}

function buildPageSection(group: PageGroup, sectionKey: string, useCollectionTemplate: boolean): HTMLElement {
  let section = sections.get(sectionKey);
  if (!section) {
    const template = useCollectionTemplate ? collectionGroupTemplate : groupTemplate;
    section = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    sections.set(sectionKey, section);
  }
  section.querySelector(useCollectionTemplate ? 'h3' : 'h2')!.textContent = group.title;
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
}

function renderComments(): void {
  collectionsSection.hidden = true;
  sitesSection.hidden = true;

  if (mode === 'collection' && !currentCollection) {
    shownGroups = [];
    shownSiteGroups = [];
    const editingCards = [...cards.entries()].filter(([, card]) => !card.querySelector('form')!.hidden);
    const editingIds = new Set(editingCards.map(([id]) => id));
    for (const [id, card] of cards) {
      if (editingIds.has(id)) continue;
      stopObserving(card.querySelector('.screenshot')!);
      cards.delete(id);
    }
    sections.clear();
    siteSections.clear();
    count.textContent = '0 comments';
    if (editingCards.length > 0) {
      status.textContent = collectionDeletedWhileEditing;
      for (const [, card] of editingCards) {
        card.querySelector<HTMLInputElement>('input')!.disabled = true;
        card.querySelector<HTMLButtonElement>('.copy-screenshot')!.disabled = true;
      }
      placeChildren(groupList, editingCards.map(([, card]) => card));
      empty.hidden = true;
    } else {
      placeChildren(groupList, []);
      empty.hidden = false;
      empty.textContent = 'This collection no longer exists.';
    }
    updateControls();
    return;
  }

  if (mode === 'collection') {
    shownSiteGroups = groupCommentsBySite(comments)
      .map((siteGroup) => ({
        ...siteGroup,
        pages: siteGroup.pages
          .map((page) => ({ ...page, comments: page.comments.filter((comment) => !hideDone.checked || !comment.done) }))
          .filter((page) => page.comments.length > 0),
      }))
      .filter((siteGroup) => siteGroup.pages.length > 0);
    shownGroups = shownSiteGroups.flatMap((siteGroup) => siteGroup.pages);
  } else {
    shownSiteGroups = [];
    shownGroups = groupComments(comments)
      .map((group) => ({ ...group, comments: group.comments.filter((comment) => !hideDone.checked || !comment.done) }))
      .filter((group) => group.comments.length > 0);
  }

  const shown = shownGroups.flatMap((group) => group.comments);
  const shownIds = new Set(shown.map(({ id }) => id));
  const shownSectionKeys = new Set(
    mode === 'collection'
      ? shownSiteGroups.flatMap((siteGroup) => siteGroup.pages.map((page) => `${siteGroup.site}\0${page.url}`))
      : shownGroups.map(({ url }) => url),
  );
  const shownSites = new Set(shownSiteGroups.map((siteGroup) => siteGroup.site));
  const existingIds = new Set(comments.map(({ id }) => id));

  for (const [id, card] of cards) {
    if (shownIds.has(id)) continue;
    if (!existingIds.has(id) && !card.querySelector('form')!.hidden) status.textContent = deletedWhileEditing;
    stopObserving(card.querySelector('.screenshot')!);
    cards.delete(id);
  }
  for (const key of sections.keys()) {
    if (!shownSectionKeys.has(key)) sections.delete(key);
  }
  for (const key of siteSections.keys()) {
    if (!shownSites.has(key)) siteSections.delete(key);
  }

  if (mode === 'collection') {
    const renderedSites = shownSiteGroups.map((siteGroup) => {
      let siteSection = siteSections.get(siteGroup.site);
      if (!siteSection) {
        siteSection = siteGroupTemplate.content.firstElementChild!.cloneNode(true) as HTMLElement;
        siteSections.set(siteGroup.site, siteSection);
      }
      siteSection.querySelector('.site-group-heading')!.textContent = siteGroup.name;
      const pages = siteGroup.pages.map((page) =>
        buildPageSection(page, `${siteGroup.site}\0${page.url}`, true));
      placeChildren(siteSection.querySelector<HTMLDivElement>('.site-pages')!, pages);
      return siteSection;
    });
    placeChildren(groupList, renderedSites);
  } else {
    const groups = shownGroups.map((group) => buildPageSection(group, group.url, false));
    placeChildren(groupList, groups);
  }

  count.textContent = hideDone.checked
    ? `${shown.length} of ${comments.length} shown`
    : quantity(comments.length, 'comment');
  updateControls();
  empty.hidden = shown.length > 0;
  empty.textContent = comments.length
    ? 'All comments are done.'
    : mode === 'collection'
      ? 'Comments you pin while this collection is active will appear here.'
      : 'Comments you pin on a page will appear here.';
}

async function refresh(): Promise<void> {
  const version = ++refreshVersion;
  try {
    if (mode === 'collection') {
      const latest = await getCollectionList(collectionId!);
      if (version !== refreshVersion) return;
      currentCollection = latest.collection;
      comments = latest.comments;
      canClear = latest.canClear;
      hasLoaded = true;
      updateHeader();
      renderComments();
    } else {
      const [latest, latestCollections] = await Promise.all([
        getList(site),
        listCollections(),
      ]);
      if (version !== refreshVersion) return;
      comments = latest.comments;
      canClear = latest.canClear;
      collections = latestCollections;
      collectionsById = new Map(latestCollections.map((collection) => [collection.id, collection]));
      hasLoaded = true;
      updateHeader();
      if (mode === 'all') renderAllIndex();
      else renderComments();
    }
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
  const fallbackSlug = mode === 'collection' ? 'collection' : 'site';
  const fileSite = pageTitle.replace(/[^a-z0-9.-]+/gi, '-').replace(/^-+|-+$/g, '') || fallbackSlug;
  link.download = `site-comments-${fileSite}-${localDate}.html`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

hideDone.addEventListener('change', renderComments);
clear.addEventListener('click', () => {
  if (!canClear) return;
  if (mode === 'collection') {
    if (!currentCollection) return;
    if (!window.confirm(deleteCollectionPrompt(comments.length))) return;
    void run(clear, async () => {
      await deleteCollection(collectionId!);
      location.assign('list.html');
    });
    return;
  }
  const standalone = mode === 'site' ? comments.filter((comment) => !comment.collectionId) : comments;
  const inCollections = mode === 'site' ? comments.length - standalone.length : 0;
  const hiddenDone = hideDone.checked && standalone.some(({ done }) => done) ? ', including hidden done comments' : '';
  const total = quantity(standalone.length, 'comment');
  const resetOnly = mode === 'site' && standalone.length === 0;
  const collectionsNote = inCollections > 0
    ? ` ${quantity(inCollections, 'comment')} in collections ${inCollections === 1 ? 'stays' : 'stay'}.`
    : '';
  let prompt: string;
  if (mode === 'all') {
    prompt = collections.length > 0
      ? comments.length > 0
        ? `Delete ${total} and ${quantity(collections.length, 'collection')} across all sites? This cannot be undone.`
        : `Delete ${quantity(collections.length, 'collection')}? This cannot be undone.`
      : `Delete ${total} across all sites? This cannot be undone.`;
  } else {
    prompt = resetOnly
      ? `Restart numbering for ${pageTitle}?${collectionsNote}`
      : `Delete ${total} for ${pageTitle}${hiddenDone}?${collectionsNote} To keep a copy, choose Save as HTML file first. This cannot be undone.`;
  }
  if (!window.confirm(prompt)) return;
  void run(clear, async () => {
    if (mode === 'all') {
      await clearAll();
      status.textContent = 'All comments cleared.';
    } else {
      await clearSite(site!);
      status.textContent = resetOnly ? `Numbering restarted for ${pageTitle}.` : `Comments cleared for ${pageTitle}.`;
    }
  });
});
function collectionNameMap(): Map<string, string> {
  return new Map(collections.map((collection) => [collection.id, collection.name]));
}
copyMarkdown.addEventListener('click', () => {
  const groups = shownGroups;
  const siteGroups = shownSiteGroups;
  const label = pageTitle;
  const names = collectionNameMap();
  void run(copyMarkdown, async () => {
    const markdown = mode === 'collection'
      ? toCollectionMarkdown(siteGroups, label)
      : toMarkdown(groups, label, names);
    await navigator.clipboard.writeText(markdown);
    status.textContent = 'Markdown copied.';
  });
});
copyRich.addEventListener('click', () => {
  const groups = shownGroups;
  const siteGroups = shownSiteGroups;
  const label = pageTitle;
  const names = collectionNameMap();
  void run(copyRich, async () => {
    // Start the write in the click handler before reading and converting screenshots.
    const screenshots = prepareClipboardScreenshots(groups, getScreenshot);
    void screenshots.catch(() => undefined);
    const html = screenshots.then(({ images }) => new Blob([
      mode === 'collection'
        ? toCollectionClipboardHtml(siteGroups, images, label)
        : toClipboardHtml(groups, images, label, names),
    ], { type: 'text/html' }));
    void html.catch(() => undefined);
    const markdownText = mode === 'collection'
      ? toCollectionMarkdown(siteGroups, label)
      : toMarkdown(groups, label, names);
    const markdown = new Blob([markdownText], { type: 'text/plain' });
    await navigator.clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': markdown })]);
    const { images, missing } = await screenshots;
    status.textContent = exportStatus(images.size > 0 ? 'Copied with screenshots.' : 'Comments copied.', missing);
  });
});
saveHtml.addEventListener('click', () => {
  const groups = shownGroups;
  const siteGroups = shownSiteGroups;
  const label = pageTitle;
  const names = collectionNameMap();
  void run(saveHtml, async () => {
    const { images, missing } = await loadScreenshots(groups);
    const html = mode === 'collection'
      ? toCollectionHtmlFile(siteGroups, images, label)
      : toHtmlFile(groups, images, label, names);
    download(html);
    status.textContent = exportStatus('HTML file prepared.', missing);
  });
});

subscribe((ids) => {
  for (const id of ids) changedScreenshots.add(id);
  void refresh();
});
void refresh();
