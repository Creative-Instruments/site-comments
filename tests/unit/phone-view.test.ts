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

  function request(message: object): Promise<PhoneViewResponse> {
    return new Promise(resolve => onMessage({ type: 'site-comments:phone-view', ...message }, sender, resolve));
  }

  beforeEach(async () => {
    vi.resetModules();
    reload = vi.fn().mockResolvedValue(undefined);
    send = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      debugger: {
        attach: vi.fn().mockResolvedValue(undefined),
        sendCommand: vi.fn().mockResolvedValue(undefined),
        onDetach: { addListener: (listener: typeof canceled) => { canceled = listener; } },
      },
      runtime: {
        id: sender.id,
        onMessage: { addListener: (listener: typeof onMessage) => { onMessage = listener; } },
      },
      storage: { local: { get: vi.fn().mockResolvedValue({}), set: vi.fn().mockResolvedValue(undefined) } },
      tabs: {
        getZoom: vi.fn().mockResolvedValue(1),
        reload,
        sendMessage: send,
        onUpdated: { addListener: vi.fn() },
        onRemoved: { addListener: vi.fn() },
      },
      windows: {
        get: vi.fn().mockResolvedValue({ id: 4, width: 800, height: 800 }),
        onBoundsChanged: { addListener: (listener: typeof resized) => { resized = listener; } },
      },
    });
    const { registerPhoneView } = await import('../../src/phone-view');
    registerPhoneView(vi.fn().mockResolvedValue(undefined));
    expect(await request({ action: 'phone', preset: 'iphone', viewport: { width: 800, height: 750 } }))
      .toEqual({ active: 'iphone', preset: 'iphone', enlarge: true });
    expect(reload).toHaveBeenCalledExactlyOnceWith(tabId);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('warns about a cropped window until it has room for the preview', () => {
    resized({ id: 4, width: 1000, height: 1040 });
    expect(send).toHaveBeenCalledExactlyOnceWith(tabId, {
      type: 'site-comments:phone-fit', enlarge: false,
    }, { frameId: 0 });
  });

  it('clears phone mode on Chrome cancel and keeps a page with a draft', async () => {
    send.mockResolvedValueOnce(true);
    canceled({ tabId }, 'canceled_by_user');
    expect(await request({ action: 'state' })).toEqual({ preset: 'iphone' });
    expect(send).toHaveBeenCalledExactlyOnceWith(tabId, {
      type: 'site-comments:phone-ended', closeOverlay: false,
    }, { frameId: 0 });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads the desktop page when Chrome cancels and there is no draft', async () => {
    send.mockResolvedValueOnce(false);
    canceled({ tabId }, 'canceled_by_user');
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(2));
    expect(await request({ action: 'state' })).toEqual({ preset: 'iphone' });
  });
});
