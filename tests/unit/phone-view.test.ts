import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PhoneViewResponse } from '../../src/screen';

const tabId = 7;
const sender = {
  id: 'site-comments-test',
  frameId: 0,
  tab: { id: tabId, windowId: 4 },
  url: 'https://example.test/review',
};

describe('phone debugger lifecycle', () => {
  let onMessage: (message: object, sender: object, reply: (response: PhoneViewResponse) => void) => void;
  let canceled: (source: { tabId: number }, reason: string) => void;
  let resized: (window: { id: number; width: number; height: number }) => void;
  let reload: ReturnType<typeof vi.fn>;
  let send: ReturnType<typeof vi.fn>;
  let owned: boolean;
  let records: Record<string, unknown>;
  let detach: ReturnType<typeof vi.fn>;
  let getWindow: ReturnType<typeof vi.fn>;

  function request(message: object): Promise<PhoneViewResponse> {
    return new Promise(resolve => onMessage({ type: 'site-comments:phone-view', ...message }, sender, resolve));
  }

  beforeEach(async () => {
    vi.resetModules();
    reload = vi.fn().mockResolvedValue(undefined);
    send = vi.fn().mockResolvedValue(undefined);
    owned = false;
    records = {};
    detach = vi.fn(async () => { owned = false; });
    getWindow = vi.fn().mockResolvedValue({ id: 4, width: 800, height: 800 });
    vi.stubGlobal('chrome', {
      debugger: {
        attach: vi.fn(async () => { owned = true; }),
        detach,
        getTargets: vi.fn().mockResolvedValue([{ tabId, attached: true }]),
        async sendCommand() {
          if (!owned) throw new Error('Debugger is not attached to the tab.');
        },
        onDetach: { addListener: (listener: typeof canceled) => { canceled = listener; } },
      },
      runtime: {
        id: sender.id,
        onMessage: { addListener: (listener: typeof onMessage) => { onMessage = listener; } },
      },
      storage: {
        local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) },
        session: {
          getKeys: async () => Object.keys(records),
          get: async (key: string) => ({ [key]: records[key] }),
          set: async (changes: Record<string, unknown>) => Object.assign(records, changes),
          remove: async (key: string) => { delete records[key]; },
        },
      },
      tabs: {
        get: vi.fn().mockResolvedValue(sender.tab),
        query: vi.fn().mockResolvedValue([sender.tab]),
        getZoom: vi.fn().mockResolvedValue(1),
        reload,
        sendMessage: send,
        onUpdated: { addListener: vi.fn() },
        onRemoved: { addListener: vi.fn() },
        onAttached: { addListener: vi.fn() },
      },
      windows: {
        get: getWindow,
        onBoundsChanged: { addListener: (listener: typeof resized) => { resized = listener; } },
      },
    });
    const { registerPhoneView } = await import('../../src/phone-view');
    registerPhoneView(vi.fn().mockResolvedValue(undefined));
    expect(await request({ action: 'phone', preset: 'iphone', viewport: { width: 800, height: 750 } }))
      .toEqual({ active: 'iphone', preset: 'iphone', enlarge: true });
    expect(reload).toHaveBeenCalledExactlyOnceWith(tabId);
    expect(detach).not.toHaveBeenCalled();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('warns about a cropped window until it has room for the preview', async () => {
    getWindow.mockResolvedValue({ id: 4, width: 1000, height: 1040, focused: true, incognito: false, alwaysOnTop: false });
    resized({ id: 4, width: 1000, height: 1040 });
    await vi.waitFor(() => expect(send).toHaveBeenCalledExactlyOnceWith(tabId, {
      type: 'site-comments:phone-fit', enlarge: false,
    }, { frameId: 0 }));
  });

  it('clears phone mode on Chrome cancel and keeps a page with a draft', async () => {
    send.mockResolvedValueOnce(true);
    owned = false;
    canceled({ tabId }, 'canceled_by_user');
    expect(await request({ action: 'state' })).toEqual({ preset: 'iphone' });
    expect(send).toHaveBeenCalledExactlyOnceWith(tabId, {
      type: 'site-comments:phone-ended', closeOverlay: false,
    }, { frameId: 0 });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads the desktop page when Chrome cancels and there is no draft', async () => {
    send.mockResolvedValueOnce(false);
    owned = false;
    canceled({ tabId }, 'canceled_by_user');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect(await request({ action: 'state' })).toEqual({ preset: 'iphone' });
  });
  it('recovers an owned session in a new worker and detaches it on request', async () => {
    vi.resetModules();
    const { registerPhoneView } = await import('../../src/phone-view');
    registerPhoneView(vi.fn().mockResolvedValue(undefined));
    expect(await request({ action: 'state' })).toMatchObject({ active: 'iphone' });
    expect(detach).not.toHaveBeenCalled();
    await request({ action: 'desktop' });
    expect(detach).toHaveBeenCalledExactlyOnceWith({ tabId });
    expect(records).toEqual({});
  });

  it('detaches an owned session even when its session record disappeared', async () => {
    records = {};
    await request({ action: 'desktop' });
    expect(detach).toHaveBeenCalledExactlyOnceWith({ tabId });
  });

  it('keeps the active control when window measurement fails during a tab move', async () => {
    getWindow.mockRejectedValueOnce(new Error('Window closed.'));
    expect(await request({ action: 'state' })).toEqual({ active: 'iphone', preset: 'iphone' });
  });
});
