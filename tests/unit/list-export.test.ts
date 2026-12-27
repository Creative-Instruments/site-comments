import { describe, expect, it } from 'vitest';
import {
  groupComments,
  groupCommentsBySite,
  toClipboardHtml,
  toCollectionClipboardHtml,
  toCollectionHtml,
  toCollectionHtmlFile,
  toCollectionMarkdown,
  toHtml,
  toHtmlFile,
  toMarkdown,
} from '../../src/list/export';
import type { Comment } from '../../src/store';

function comment(number: number, overrides: Partial<Comment> = {}): Comment {
  return {
    id: String(number),
    number,
    pageUrl: 'https://example.test/review',
    pageTitle: 'Review',
    text: 'Change the heading',
    anchor: { selector: 'h1', xFraction: 0, yFraction: 0, pageX: 0, pageY: 0 },
    createdAt: '2026-12-20T17:00:00Z',
    updatedAt: '2026-12-20T17:00:00Z',
    hasScreenshot: false,
    done: false,
    ...overrides,
  };
}

describe('comment list exports', () => {
  it('groups by normalized address and keeps the original order and comment numbers', () => {
    const other = 'https://example.test/review?preview=1';
    const groups = groupComments([
      comment(4, { pageUrl: other, pageTitle: 'New title' }),
      comment(3, { pageUrl: 'https://example.test/review#heading' }),
      comment(2, { pageUrl: other, pageTitle: 'Preview' }),
      comment(1),
    ]);
    expect(groups.map(({ title, url, comments }) => [title, url, comments.map(({ number }) => number)])).toEqual([
      ['Review', 'https://example.test/review', [1, 3]],
      ['Preview', other, [2, 4]],
    ]);
  });

  it('writes Markdown with linked headings, literal special characters, stable numbers and done status', () => {
    const groups = groupComments([
      comment(4, { pageTitle: 'R&D [draft]', text: '<b>value</b> & *literal*\nNext line', done: true, hasScreenshot: true }),
      comment(7),
    ]);
    expect(toMarkdown(groups, 'example.test')).toBe([
      '# Site Comments for example\\.test',
      '',
      '## [R\\&D \\[draft\\]](<https://example.test/review>)',
      '',
      '- **#4** (Done) \\<b\\>value\\<\\/b\\> \\& \\*literal\\*  ',
      '  Next line',
      '- **#7** Change the heading',
    ].join('\n'));
  });

  it('embeds available screenshots in escaped rich HTML and a standalone file', () => {
    const image = 'data:image/png;base64,AAAA';
    const groups = groupComments([
      comment(1, { pageTitle: 'R&D <Draft>', pageUrl: 'https://example.test/review?a=1&b=2',
        text: 'Change "<title>"\nSecond line', hasScreenshot: true, done: true }),
      comment(2, { pageUrl: 'javascript:alert(1)', pageTitle: '', text: "It's missing an image", hasScreenshot: true }),
      comment(3, { text: 'No screenshot' }),
    ]);
    const screenshots = new Map([['1', image], ['2', 'data:image/svg+xml;base64,AAAA']]);
    const html = toHtml(groups, screenshots, 'example.test');
    expect(html).toContain('<h1>Site Comments for example.test</h1>');
    expect(html).toContain('<h2>R&amp;D &lt;Draft&gt;</h2>');
    expect(html).toContain('href="https://example.test/review?a=1&amp;b=2"');
    expect(html).toContain('<strong>#1</strong> (Done) Change &quot;&lt;title&gt;&quot;<br>Second line');
    expect(html).toContain('It&#39;s missing an image');
    expect(html).toContain('<strong>#3</strong> No screenshot');
    expect(html).toContain(`<img src="${image}" alt="Screenshot for comment 1"`);
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html).not.toContain('href="javascript:');
    expect(toMarkdown(groups, 'example.test')).not.toContain('](<javascript:');
    const file = toHtmlFile(groups, screenshots, 'example.test');
    expect(file).toContain(`<body>\n${html}\n</body>`);
    expect(file).toContain('<title>Site Comments for example.test</title>');
    expect(file).toMatch(/^<!doctype html>/);
  });

  it('allows only PNG and JPEG data URLs in copied HTML, never WebP, and emits CSS size attributes when provided', () => {
    const png = 'data:image/png;base64,AAAA';
    const jpeg = 'data:image/jpeg;base64,BBBB';
    const webp = 'data:image/webp;base64,CCCC';
    const groups = groupComments([
      comment(1, { hasScreenshot: true }),
      comment(2, { hasScreenshot: true }),
      comment(3, { hasScreenshot: true }),
    ]);
    const screenshots = new Map([
      ['1', { dataUrl: png, width: 408, height: 228 }],
      ['2', { dataUrl: jpeg }],
      ['3', { dataUrl: webp, width: 408, height: 228 }],
    ]);
    const copied = toClipboardHtml(groups, screenshots, 'example.test');
    expect(copied).toContain(`<img src="${png}" alt="Screenshot for comment 1" width="408" height="228" style="max-width:100%;height:auto">`);
    expect(copied).toContain(`<img src="${jpeg}" alt="Screenshot for comment 2" style="max-width:100%;height:auto">`);
    expect(copied).not.toContain('data:image/webp');
    expect(copied.match(/<img /g)).toHaveLength(2);
    // Standalone HTML file export continues to embed WebP directly.
    expect(toHtmlFile(groups, new Map([['1', png], ['2', jpeg], ['3', webp]]), 'example.test')).toContain(`src="${webp}"`);
  });

  it('groups collection comments by site and page and includes site names and page links in all exports', () => {
    const png = 'data:image/png;base64,AAAA';
    const webp = 'data:image/webp;base64,CCCC';
    const siteGroups = groupCommentsBySite([
      comment(3, { pageUrl: 'https://alpha.test/about', pageTitle: 'About Alpha', text: 'Check team grid' }),
      comment(2, { pageUrl: 'https://beta.test/pricing', pageTitle: 'Beta Pricing', text: 'Tier cards', done: true, hasScreenshot: true }),
      comment(1, { pageUrl: 'https://alpha.test/home', pageTitle: 'Alpha Home', text: 'Hero layout', hasScreenshot: true }),
    ]);

    expect(siteGroups.map(({ site, pages }) => [site, pages.map(({ url, comments }) => [url, comments.map(({ number }) => number)])])).toEqual([
      ['alpha.test', [
        ['https://alpha.test/home', [1]],
        ['https://alpha.test/about', [3]],
      ]],
      ['beta.test', [
        ['https://beta.test/pricing', [2]],
      ]],
    ]);

    expect(toCollectionMarkdown(siteGroups, 'Design & Inspo')).toBe([
      '# Site Comments: Design \\& Inspo',
      '',
      '## alpha\\.test',
      '',
      '### [Alpha Home](<https://alpha.test/home>)',
      '',
      '- **#1** Hero layout',
      '',
      '### [About Alpha](<https://alpha.test/about>)',
      '',
      '- **#3** Check team grid',
      '',
      '## beta\\.test',
      '',
      '### [Beta Pricing](<https://beta.test/pricing>)',
      '',
      '- **#2** (Done) Tier cards',
    ].join('\n'));

    const html = toCollectionHtml(siteGroups, new Map([['1', png], ['2', webp]]), 'Design & Inspo');
    expect(html).toContain('<h1>Site Comments: Design &amp; Inspo</h1>');
    expect(html).toContain('<h2>alpha.test</h2>');
    expect(html).toContain('<h3>Alpha Home</h3>');
    expect(html).toContain('href="https://alpha.test/home"');
    expect(html).toContain('<h2>beta.test</h2>');
    expect(html).toContain('<h3>Beta Pricing</h3>');
    expect(html).toContain('href="https://beta.test/pricing"');
    expect(html).toContain(`src="${png}"`);
    expect(html).toContain(`src="${webp}"`);

    const clipboard = toCollectionClipboardHtml(
      siteGroups,
      new Map([['1', { dataUrl: png, width: 320, height: 180 }], ['2', { dataUrl: webp }]]),
      'Design & Inspo',
    );
    expect(clipboard).toContain(`src="${png}" alt="Screenshot for comment 1" width="320" height="180"`);
    expect(clipboard).not.toContain('data:image/webp');

    const file = toCollectionHtmlFile(siteGroups, new Map([['1', png]]), 'Design & Inspo');
    expect(file).toContain('<title>Site Comments: Design &amp; Inspo</title>');
    expect(file).toContain('<h2>alpha.test</h2>');
    expect(file).toContain('<h2>beta.test</h2>');
  });

  it('distinguishes a site #1 and a collection #1 in site Markdown and HTML exports', () => {
    const groups = groupComments([
      comment(1, { id: 'site-1', text: 'Site note', createdAt: '2026-12-20T17:00:00Z' }),
      comment(1, { id: 'col-1', text: 'Collection note', collectionId: 'c1', createdAt: '2026-12-20T17:01:00Z' }),
    ]);
    const names = new Map([['c1', 'Inspo & Refs']]);

    expect(toMarkdown(groups, 'example.test', names)).toBe([
      '# Site Comments for example\\.test',
      '',
      '## [Review](<https://example.test/review>)',
      '',
      '- **#1** Site note',
      '- **#1 · Inspo \\& Refs** Collection note',
    ].join('\n'));

    const html = toHtml(groups, new Map(), 'example.test', names);
    expect(html).toContain('<p><strong>#1</strong> Site note</p>');
    expect(html).toContain('<p><strong>#1 · Inspo &amp; Refs</strong> Collection note</p>');

    const clipboard = toClipboardHtml(groups, new Map(), 'example.test', names);
    expect(clipboard).toContain('<p><strong>#1</strong> Site note</p>');
    expect(clipboard).toContain('<p><strong>#1 · Inspo &amp; Refs</strong> Collection note</p>');
  });
});
