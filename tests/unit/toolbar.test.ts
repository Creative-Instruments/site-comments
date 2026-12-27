import { describe, expect, it, vi } from 'vitest';
import { isRestrictedInjectionError, isRestrictedPage } from '../../src/toolbar';

describe('toolbar page restrictions', () => {
  it.each([
    undefined,
    '',
    'chrome://version',
    'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html',
    'edge://settings',
    'about:blank',
    'view-source:https://example.test',
    'devtools://devtools/bundled/inspector.html',
    'https://chromewebstore.google.com/detail/site-comments',
    'https://chrome.google.com/webstore',
    'https://chrome.google.com/webstore/detail/site-comments',
  ])('opens the list for %s', (url) => {
    expect(isRestrictedPage(url)).toBe(true);
  });

  it.each([
    'http://127.0.0.1:8000/',
    'https://example.test/?next=chrome://version',
    'https://chrome.google.com/webstore-help',
    'https://chromewebstore.google.com.example.test/',
    'file:///tmp/review.html',
  ])('allows injection on %s', (url) => {
    expect(isRestrictedPage(url)).toBe(false);
  });
});

describe('toolbar injection failures', () => {
  it.each([
    'Cannot access a chrome:// URL',
    'Cannot access a chrome-extension:// URL of different extension',
    'The extensions gallery cannot be scripted.',
    'This page cannot be scripted due to an ExtensionsSettings policy.',
    'Cannot access contents of the page. Extension manifest must request permission to access the respective host.',
    'Cannot access contents of url "file:///tmp/review.html". Extension manifest must request permission to access this host.',
  ])('recognizes a Chrome access denial (%s)', (message) => {
    expect(isRestrictedInjectionError(new Error(message))).toBe(true);
  });

  it('opens All sites for denied injection and stays on a tab after a transient error', async () => {
    const create = vi.fn();
    const executeScript = vi.fn()
      .mockRejectedValueOnce(new Error('Cannot access a chrome:// URL'))
      .mockResolvedValueOnce([{ result: false, documentId: 'previous-document' }])
      .mockRejectedValueOnce(new Error('No document with ID previous-document was found.'));
    vi.stubGlobal('chrome', {
      action: { onClicked: { addListener: vi.fn() } },
      runtime: {
        getURL: (path: string) => `chrome-extension://extension/${path}`,
        onMessage: { addListener: vi.fn() },
      },
      scripting: { executeScript },
      tabs: {
        create, sendMessage: vi.fn().mockResolvedValue(false),
        onUpdated: { addListener: vi.fn() }, onRemoved: { addListener: vi.fn() }, onAttached: { addListener: vi.fn() },
      },
      windows: { onBoundsChanged: { addListener: vi.fn() } },
      storage: { session: { getKeys: vi.fn().mockResolvedValue([]) } },
      debugger: { getTargets: vi.fn().mockResolvedValue([]), onDetach: { addListener: vi.fn() } },
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { activateToolbar } = await import('../../src/background');
      await activateToolbar({ id: 1, status: 'loading' });
      expect(create).not.toHaveBeenCalled();
      expect(executeScript).not.toHaveBeenCalled();

      const tab = { id: 1, url: 'https://example.test/review', status: 'complete' } as const;
      await activateToolbar(tab);
      expect(create).toHaveBeenCalledExactlyOnceWith({ url: 'chrome-extension://extension/list.html' });

      await activateToolbar(tab);
      expect(create).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
