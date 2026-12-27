import { isPhonePreset, phones } from './screen';
import type { PhonePreset, PhoneViewResponse, PhoneViewState } from './screen';
import { computeCropRect, type CaptureGeometry } from './screenshot';

interface Session {
  preset: PhonePreset;
  windowId: number;
  chromeWidth: number;
  chromeHeight: number;
}

const preferenceKey = 'site-comments:phone-preset';
// An attached debugger keeps this MV3 worker alive in the supported Chrome versions.
const sessions = new Map<number, Session>();
const transitions = new Set<number>();
const restoreDesktop = new Set<number>();

function command<T>(tabId: number, method: string, params?: object): Promise<T> {
  return chrome.debugger.sendCommand({ tabId }, method, params) as Promise<T>;
}

async function applyPreset(tabId: number, preset: PhonePreset): Promise<void> {
  const { width, height, dpr } = phones[preset];
  await command(tabId, 'Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: dpr, mobile: true, screenWidth: width, screenHeight: height,
    screenOrientation: { type: 'portraitPrimary', angle: 0 },
  });
  const iphone = preset === 'iphone';
  const chromeVersion = /Chrome\/([\d.]+)/.exec(navigator.userAgent)?.[1] ?? '130.0.0.0';
  await command(tabId, 'Emulation.setUserAgentOverride', {
    userAgent: iphone
      ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
      : `Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Mobile Safari/537.36`,
    platform: iphone ? 'iPhone' : 'Linux armv81',
    userAgentMetadata: {
      platform: iphone ? 'iOS' : 'Android',
      platformVersion: iphone ? '18.5' : '14',
      architecture: '',
      model: iphone ? 'iPhone' : 'Pixel 9',
      mobile: true,
    },
  });
  await command(tabId, 'Emulation.setTouchEmulationEnabled', { enabled: true });
  await command(tabId, 'Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' });
}

function needsLargerWindow(session: Session, window: chrome.windows.Window): boolean {
  const { width, height } = phones[session.preset];
  return (window.width ?? Infinity) - session.chromeWidth < width ||
    (window.height ?? Infinity) - session.chromeHeight < height;
}

async function viewState(tabId: number): Promise<PhoneViewState> {
  const session = sessions.get(tabId);
  if (session) {
    const window = await chrome.windows.get(session.windowId);
    return { active: session.preset, preset: session.preset, enlarge: needsLargerWindow(session, window) };
  }
  const stored = (await chrome.storage.local.get(preferenceKey))[preferenceKey];
  return { preset: isPhonePreset(stored) ? stored : 'iphone' };
}

async function desktopPage(tabId: number, closeOverlay: boolean): Promise<void> {
  // The editor decides in the same document that receives the notice. It locks
  // new edits while a reload is pending. Without an overlay there is no draft.
  const keepPage = await chrome.tabs.sendMessage(tabId, {
    type: 'site-comments:phone-ended', closeOverlay,
  }, { frameId: 0 }).catch(() => false);
  if (keepPage === true) return;

  if (!closeOverlay) restoreDesktop.add(tabId);
  try {
    await chrome.tabs.reload(tabId);
  } catch {
    restoreDesktop.delete(tabId);
    await chrome.tabs.sendMessage(tabId, { type: 'site-comments:phone-reload-failed' }, { frameId: 0 }).catch(() => {});
  }
}

async function detach(tabId: number): Promise<boolean> {
  const session = sessions.get(tabId);
  if (!session) return false;
  sessions.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch (error) {
    if (!/not attached|no tab with id|no target with given id/i.test(String(error))) {
      sessions.set(tabId, session);
      throw error;
    }
  }
  return true;
}

async function start(
  tabId: number,
  windowId: number,
  preset: PhonePreset,
  viewport: { width: number; height: number },
): Promise<PhoneViewState> {
  let session = sessions.get(tabId);
  try {
    if (!session) {
      const [window, zoom] = await Promise.all([chrome.windows.get(windowId), chrome.tabs.getZoom(tabId)]);
      session = {
        preset,
        windowId,
        chromeWidth: Math.max(0, (window.width ?? viewport.width) - viewport.width * zoom),
        // Keep room for Chrome's debugging bar, in addition to the existing browser controls.
        chromeHeight: Math.max(0, (window.height ?? viewport.height) - viewport.height * zoom) + 64,
      };
      await chrome.debugger.attach({ tabId }, '1.3');
      sessions.set(tabId, session);
    }
    await applyPreset(tabId, preset);
    if (sessions.get(tabId) !== session) throw new Error('Phone view was canceled.');
    session.preset = preset;
    await chrome.storage.local.set({ [preferenceKey]: preset });
    const state = await viewState(tabId);
    await chrome.tabs.reload(tabId);
    return state;
  } catch (error) {
    if (session && sessions.get(tabId) === session) await detach(tabId);
    throw error;
  }
}

export function registerPhoneView(ensureOverlay: (tabId: number) => Promise<void>): void {
  chrome.runtime.onMessage.addListener((message, sender, respond: (response: PhoneViewResponse) => void) => {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || message?.type !== 'site-comments:phone-view') return;
    const { id: tabId, windowId } = sender.tab ?? {};
    if (tabId === undefined || windowId === undefined) return;
    const run = async (): Promise<PhoneViewState> => {
      if (message.action === 'state' || transitions.has(tabId)) return viewState(tabId);
      if (message.action === 'preset' && isPhonePreset(message.preset)) {
        await chrome.storage.local.set({ [preferenceKey]: message.preset });
        return viewState(tabId);
      }

      transitions.add(tabId);
      try {
        if (message.action === 'desktop') {
          if (await detach(tabId)) await desktopPage(tabId, message.closeOverlay === true);
        } else if (
          message.action === 'phone' && isPhonePreset(message.preset) && /^https?:/.test(sender.url ?? '') &&
          Number.isFinite(message.viewport?.width) && message.viewport.width > 0 &&
          Number.isFinite(message.viewport?.height) && message.viewport.height > 0
        ) {
          return await start(tabId, windowId, message.preset, message.viewport);
        }
        return await viewState(tabId);
      } finally {
        transitions.delete(tabId);
      }
    };
    void run().then(respond, async () => {
      const state = await viewState(tabId).catch((): PhoneViewState => ({ preset: 'iphone' }));
      respond({ ...state, error: 'Could not change Phone view. Check whether DevTools is open and try again.' });
    });
    return true;
  });

  chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
    if (tabId === undefined || !sessions.delete(tabId)) return;
    if (reason === 'canceled_by_user') void desktopPage(tabId, false);
  });

  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status !== 'complete') return;
    if (sessions.has(tabId) || restoreDesktop.delete(tabId)) {
      // activeTab allows this after a same-origin navigation. A different
      // origin needs the user to click the extension action again.
      void ensureOverlay(tabId).catch(() => {});
    }
  });

  chrome.tabs.onRemoved.addListener(tabId => {
    sessions.delete(tabId);
    restoreDesktop.delete(tabId);
  });

  chrome.windows.onBoundsChanged.addListener(window => {
    for (const [tabId, session] of sessions) {
      if (window.id !== session.windowId) continue;
      void chrome.tabs.sendMessage(tabId, {
        type: 'site-comments:phone-fit', enlarge: needsLargerWindow(session, window),
      }, { frameId: 0 }).catch(() => {});
    }
  });
}

export async function capturePhoneView(tabId: number, geometry: CaptureGeometry): Promise<string | undefined> {
  if (!sessions.has(tabId)) return;
  const viewport = geometry.visualViewport;
  if (!viewport) throw new Error('Could not measure the phone viewport.');
  const { left, top, pageLeft, pageTop, width, height, scale } = viewport;
  const crop = computeCropRect({
    elementRect: { ...geometry.elementRect, left: geometry.elementRect.left - left, top: geometry.elementRect.top - top },
    clickPoint: { x: geometry.clickPoint.x - left, y: geometry.clickPoint.y - top },
    viewport: { width, height },
    devicePixelRatio: 1,
  });
  const { data } = await command<{ data: string }>(tabId, 'Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: true,
    clip: { x: pageLeft + crop.x, y: pageTop + crop.y, width: crop.width, height: crop.height, scale },
  });
  return `data:image/png;base64,${data}`;
}
