import { normalizePageUrl, type Comment } from '../store';

export interface PageGroup {
  url: string;
  title: string;
  comments: Comment[];
}

export interface ClipboardImage {
  dataUrl: string;
  width?: number;
  height?: number;
}

export function groupComments(comments: readonly Comment[]): PageGroup[] {
  const groups = new Map<string, PageGroup>();
  for (const comment of [...comments].sort((a, b) => a.number - b.number)) {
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

export function toMarkdown(groups: readonly PageGroup[], site: string): string {
  const pages = groups.map(({ title, url, comments }) => {
    const label = escapeMarkdown(title.replace(/\s+/g, ' '));
    const href = pageLink(url)?.replace(/[<>\\]/g, (character) => encodeURIComponent(character));
    const heading = href ? `[${label}](<${href}>)` : label;
    const notes = comments.map(({ number, done, text }) => {
      const lines = text.split(/\r\n?|\n/).map(escapeMarkdown);
      return `- **#${number}** ${done ? '(Done) ' : ''}${lines.join('  \n  ')}`;
    });
    return [`## ${heading}`, '', ...notes].join('\n');
  });
  return [`# Site Comments for ${escapeMarkdown(site)}`, ...pages].join('\n\n');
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

function renderHtml(
  groups: readonly PageGroup[],
  screenshots: ReadonlyMap<string, string | ClipboardImage>,
  site: string,
  allowScreenshot: (data: string | undefined) => data is string,
): string {
  const pages = groups.map(({ title, url, comments }) => {
    const address = escapeHtml(url);
    const href = pageLink(url);
    const link = href ? `<a href="${escapeHtml(href)}">${address}</a>` : address;
    const notes = comments.map(({ id, number, done, text }) => {
      const entry = screenshots.get(id);
      const screenshot = typeof entry === 'string' ? entry : entry?.dataUrl;
      const sizeAttributes = typeof entry === 'string' || !entry ? '' : formatSizeAttributes(entry.width, entry.height);
      const image = allowScreenshot(screenshot)
        ? `\n<p><img src="${screenshot}" alt="Screenshot for comment ${number}"${sizeAttributes} style="max-width:100%;height:auto"></p>`
        : '';
      return `<p><strong>#${number}</strong>${done ? ' (Done)' : ''} ${escapeHtml(text).replace(/\r\n?|\n/g, '<br>')}</p>${image}`;
    });
    return [`<h2>${escapeHtml(title)}</h2>`, `<p>${link}</p>`, ...notes].join('\n');
  });
  return [`<h1>Site Comments for ${escapeHtml(site)}</h1>`, ...pages].join('\n\n');
}

export function toHtml(groups: readonly PageGroup[], screenshots: ReadonlyMap<string, string>, site: string): string {
  return renderHtml(groups, screenshots, site, isScreenshot);
}

export function toClipboardHtml(
  groups: readonly PageGroup[],
  screenshots: ReadonlyMap<string, string | ClipboardImage>,
  site: string,
): string {
  return renderHtml(groups, screenshots, site, isClipboardScreenshot);
}

export function toHtmlFile(groups: readonly PageGroup[], screenshots: ReadonlyMap<string, string>, site: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Site Comments for ${escapeHtml(site)}</title>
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
  a { color: #240d68; text-underline-offset: .18em; }
  a:hover { text-decoration-thickness: 2px; }
  a:focus-visible { outline: 2px solid #140b2e; outline-offset: 3px; box-shadow: 0 0 0 7px #adf12a; }
  img { box-sizing: border-box; max-width: 100%; height: auto; border: 1px solid #714f7c; }
</style>
</head>
<body>
${toHtml(groups, screenshots, site)}
</body>
</html>
`;
}
