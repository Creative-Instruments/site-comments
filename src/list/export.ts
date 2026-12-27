import { viewportLabel } from '../screen';
import { normalizePageUrl, siteKey, siteName, type Comment } from '../store';

export interface PageGroup {
  url: string;
  title: string;
  comments: Comment[];
}

export interface SiteGroup {
  site: string;
  name: string;
  pages: PageGroup[];
}

export interface ClipboardImage {
  dataUrl: string;
  width?: number;
  height?: number;
}

function compareComments(a: Comment, b: Comment): number {
  return a.number - b.number || a.createdAt.localeCompare(b.createdAt);
}

export function groupComments(comments: readonly Comment[]): PageGroup[] {
  const groups = new Map<string, PageGroup>();
  for (const comment of [...comments].sort(compareComments)) {
    const url = normalizePageUrl(comment.pageUrl);
    let group = groups.get(url);
    if (!group) {
      group = { url, title: comment.pageTitle.trim() || url, comments: [] };
      groups.set(url, group);
    }
    group.comments.push(comment);
  }
  return [...groups.values()];
}

export function groupCommentsBySite(comments: readonly Comment[]): SiteGroup[] {
  const bySite = new Map<string, Comment[]>();
  for (const comment of [...comments].sort(compareComments)) {
    const key = siteKey(comment.pageUrl);
    let bucket = bySite.get(key);
    if (!bucket) {
      bucket = [];
      bySite.set(key, bucket);
    }
    bucket.push(comment);
  }
  return [...bySite.entries()].map(([site, items]) => ({
    site,
    name: siteName(site),
    pages: groupComments(items),
  }));
}

export function pageLink(address: string): string | undefined {
  const url = URL.parse(address);
  if (url && ['https:', 'http:', 'file:'].includes(url.protocol)) return url.href;
}

export function isScreenshot(data: string | undefined): data is string {
  return data !== undefined && /^data:image\/(?:png|jpeg|webp);base64,[a-z\d+/]+=*$/i.test(data);
}

export function isClipboardScreenshot(data: string | undefined): data is string {
  return data !== undefined && /^data:image\/(?:png|jpeg);base64,[a-z\d+/]+=*$/i.test(data);
}

function escapeMarkdown(value: string): string {
  return value.replace(/[!-/:-@\[-`{-~]/g, '\\$&');
}

function renderMarkdownPage(
  group: PageGroup,
  headingPrefix: string,
  collectionNames?: ReadonlyMap<string, string>,
): string {
  const label = escapeMarkdown(group.title.replace(/\s+/g, ' '));
  const href = pageLink(group.url)?.replace(/[<>\\]/g, (character) => encodeURIComponent(character));
  const heading = href ? `[${label}](<${href}>)` : label;
  const notes = group.comments.map(({ number, done, text, collectionId, viewportWidth, phonePreset }) => {
    const lines = text.split(/\r\n?|\n/).map(escapeMarkdown);
    const colName = collectionId && collectionNames?.get(collectionId);
    const badge = colName ? `#${number} · ${escapeMarkdown(colName.replace(/\s+/g, ' '))}` : `#${number}`;
    const device = viewportLabel(viewportWidth, phonePreset);
    if (device) lines.push(escapeMarkdown(device));
    return `- **${badge}** ${done ? '(Done) ' : ''}${lines.join('  \n  ')}`;
  });
  return [`${headingPrefix} ${heading}`, '', ...notes].join('\n');
}

export function toMarkdown(
  groups: readonly PageGroup[],
  site: string,
  collectionNames?: ReadonlyMap<string, string>,
): string {
  const pages = groups.map((group) => renderMarkdownPage(group, '##', collectionNames));
  return [`# Site Comments for ${escapeMarkdown(site)}`, ...pages].join('\n\n');
}

export function toCollectionMarkdown(sites: readonly SiteGroup[], collectionName: string): string {
  const sections = sites.map(({ name, pages }) => {
    const renderedPages = pages.map((page) => renderMarkdownPage(page, '###'));
    return [`## ${escapeMarkdown(name)}`, ...renderedPages].join('\n\n');
  });
  return [`# Site Comments: ${escapeMarkdown(collectionName)}`, ...sections].join('\n\n');
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function formatSizeAttributes(width?: number, height?: number): string {
  if (
    typeof width !== 'number' || typeof height !== 'number' ||
    !Number.isFinite(width) || !Number.isFinite(height) ||
    width <= 0 || height <= 0
  ) {
    return '';
  }
  return ` width="${Math.round(width)}" height="${Math.round(height)}"`;
}

function renderHtmlPage(
  group: PageGroup,
  screenshots: ReadonlyMap<string, string | ClipboardImage>,
  allowScreenshot: (data: string | undefined) => data is string,
  headingTag: 'h2' | 'h3',
  collectionNames?: ReadonlyMap<string, string>,
): string {
  const address = escapeHtml(group.url);
  const href = pageLink(group.url);
  const link = href ? `<a href="${escapeHtml(href)}">${address}</a>` : address;
  const notes = group.comments.map(({ id, number, done, text, collectionId, viewportWidth, phonePreset }) => {
    const entry = screenshots.get(id);
    const screenshot = typeof entry === 'string' ? entry : entry?.dataUrl;
    const sizeAttributes = typeof entry === 'string' || !entry ? '' : formatSizeAttributes(entry.width, entry.height);
    const image = allowScreenshot(screenshot)
      ? `\n<p><img src="${screenshot}" alt="Screenshot for comment ${number}"${sizeAttributes} style="max-width:100%;height:auto"></p>`
      : '';
    const colName = collectionId && collectionNames?.get(collectionId);
    const badge = colName ? `#${number} · ${escapeHtml(colName)}` : `#${number}`;
    const device = viewportLabel(viewportWidth, phonePreset);
    return `<p><strong>${badge}</strong>${done ? ' (Done)' : ''} ${escapeHtml(text).replace(/\r\n?|\n/g, '<br>')}${device ? `<br><small>${escapeHtml(device)}</small>` : ''}</p>${image}`;
  });
  return [`<${headingTag}>${escapeHtml(group.title)}</${headingTag}>`, `<p>${link}</p>`, ...notes].join('\n');
}

function renderHtml(
  groups: readonly PageGroup[],
  screenshots: ReadonlyMap<string, string | ClipboardImage>,
  site: string,
  allowScreenshot: (data: string | undefined) => data is string,
  collectionNames?: ReadonlyMap<string, string>,
): string {
  const pages = groups.map((group) => renderHtmlPage(group, screenshots, allowScreenshot, 'h2', collectionNames));
  return [`<h1>Site Comments for ${escapeHtml(site)}</h1>`, ...pages].join('\n\n');
}

function renderCollectionHtml(
  sites: readonly SiteGroup[],
  screenshots: ReadonlyMap<string, string | ClipboardImage>,
  collectionName: string,
  allowScreenshot: (data: string | undefined) => data is string,
): string {
  const sections = sites.map(({ name, pages }) => {
    const renderedPages = pages.map((page) => renderHtmlPage(page, screenshots, allowScreenshot, 'h3'));
    return [`<h2>${escapeHtml(name)}</h2>`, ...renderedPages].join('\n\n');
  });
  return [`<h1>Site Comments: ${escapeHtml(collectionName)}</h1>`, ...sections].join('\n\n');
}

export function toHtml(
  groups: readonly PageGroup[],
  screenshots: ReadonlyMap<string, string>,
  site: string,
  collectionNames?: ReadonlyMap<string, string>,
): string {
  return renderHtml(groups, screenshots, site, isScreenshot, collectionNames);
}

export function toClipboardHtml(
  groups: readonly PageGroup[],
  screenshots: ReadonlyMap<string, string | ClipboardImage>,
  site: string,
  collectionNames?: ReadonlyMap<string, string>,
): string {
  return renderHtml(groups, screenshots, site, isClipboardScreenshot, collectionNames);
}

export function toCollectionHtml(
  sites: readonly SiteGroup[],
  screenshots: ReadonlyMap<string, string>,
  collectionName: string,
): string {
  return renderCollectionHtml(sites, screenshots, collectionName, isScreenshot);
}

export function toCollectionClipboardHtml(
  sites: readonly SiteGroup[],
  screenshots: ReadonlyMap<string, string | ClipboardImage>,
  collectionName: string,
): string {
  return renderCollectionHtml(sites, screenshots, collectionName, isClipboardScreenshot);
}

function wrapHtmlDocument(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    color-scheme: light;
    background: #fff9e9;
    color: #140b2e;
    font: 1rem/1.55 ui-sans-serif, system-ui, sans-serif;
  }
  body { max-width: 52rem; margin: 2rem auto; padding: 0 1rem; overflow-wrap: anywhere; }
  h1 { border-top: 8px solid #f000c8; padding-top: .5rem; color: #240d68; letter-spacing: -.04em; line-height: 1.15; }
  h2 { margin-top: 2rem; line-height: 1.25; }
  h3 { margin-top: 1.25rem; line-height: 1.25; }
  a { color: #240d68; text-underline-offset: .18em; }
  a:hover { text-decoration-thickness: 2px; }
  a:focus-visible { outline: 2px solid #140b2e; outline-offset: 3px; box-shadow: 0 0 0 7px #adf12a; }
  img { box-sizing: border-box; max-width: 100%; height: auto; border: 1px solid #714f7c; }
</style>
</head>
<body>
${body}
</body>
</html>
`;
}

export function toHtmlFile(
  groups: readonly PageGroup[],
  screenshots: ReadonlyMap<string, string>,
  site: string,
  collectionNames?: ReadonlyMap<string, string>,
): string {
  return wrapHtmlDocument(`Site Comments for ${site}`, toHtml(groups, screenshots, site, collectionNames));
}

export function toCollectionHtmlFile(
  sites: readonly SiteGroup[],
  screenshots: ReadonlyMap<string, string>,
  collectionName: string,
): string {
  return wrapHtmlDocument(`Site Comments: ${collectionName}`, toCollectionHtml(sites, screenshots, collectionName));
}
