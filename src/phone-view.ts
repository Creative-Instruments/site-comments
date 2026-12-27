import { isPhonePreset, phones } from './screen';
import type { PhonePreset, PhoneViewResponse, PhoneViewState } from './screen';
import { computeCropRect, type CaptureGeometry } from './screenshot';

interface Session {
  preset: PhonePreset;
  chromeWidth: number;
  chromeHeight: number;
}

const preferenceKey = 'site-comments:phone-preset';
const sessionPrefix = 'site-comments:phone-tab:';
const transitions = new Map<number, Promise<PhoneViewState>>();
const detaching = new Set<number>();
const desktopRestorePrefix = 'site-comments:desktop-restore:';
const modeReloadPrefix = 'site-comments:mode-reload:';
const reloadWatch = new Map<number, ReturnType<typeof setTimeout>>();
const reloadStartTimeout = 3_000;

class AttachmentTimeout extends Error {}
let phoneViewReady = Promise.resolve();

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

async function readSession(tabId: number): Promise<Session | undefined> {
  const key = sessionPrefix + tabId;
  return (await chrome.storage.session.get(key))[key] as Session | undefined;
}

function forgetSession(tabId: number): Promise<void> {
  return chrome.storage.session.remove(sessionPrefix + tabId);
}

function noOwnedAttachment(error: unknown): boolean {
  return /not attached|no tab with id|no target with given id/i.test(String(error));
}

async function ownsAttachment(tabId: number): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    // The command succeeds only for this extension's own debugger client.
    await Promise.race([
      command(tabId, 'Page.getLayoutMetrics'),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new AttachmentTimeout('Checking the debugger attachment timed out.')), 2_000);
      }),
    ]);
    return true;
  } catch (error) {
    if (noOwnedAttachment(error)) return false;
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function currentSession(tabId: number): Promise<{ session?: Session; owned: boolean }> {
  const [session, owned] = await Promise.all([readSession(tabId), ownsAttachment(tabId)]);
  if (session && !owned) {
    await forgetSession(tabId);
    return { owned };
  }
  return { session, owned };
}

async function fitState(tabId: number, session: Session): Promise<PhoneViewState> {
  const state: PhoneViewState = { active: session.preset, preset: session.preset };
  try {
    const tab = await chrome.tabs.get(tabId);
    state.enlarge = needsLargerWindow(session, await chrome.windows.get(tab.windowId));
  } catch {
    // A tab can be between windows. Keep the exit control visible.
  }
  return state;
}

async function savedState(tabId: number, session?: Session): Promise<PhoneViewState> {
  if (session) return fitState(tabId, session);
  const stored = (await chrome.storage.local.get(preferenceKey))[preferenceKey];
  return { preset: isPhonePreset(stored) ? stored : 'iphone' };
}

async function viewState(tabId: number): Promise<PhoneViewState> {
  const { session, owned } = await currentSession(tabId);
  if (owned && !session) await stop(tabId, false);
  return savedState(tabId, session);
}

function clearReloadWatch(tabId: number): void {
  clearTimeout(reloadWatch.get(tabId));
  reloadWatch.delete(tabId);
}

async function reloadPage(tabId: number): Promise<void> {
  clearReloadWatch(tabId);
  await chrome.storage.session.set({ [modeReloadPrefix + tabId]: true });
  const release = () => {
    if (reloadWatch.get(tabId) !== watch) return;
    clearReloadWatch(tabId);
    void chrome.tabs.sendMessage(tabId, { type: 'site-comments:phone-reload-failed' }, { frameId: 0 }).catch(() => {});
  };
  // tabs.reload can succeed even if the user stays on a beforeunload prompt.
  const watch = setTimeout(release, reloadStartTimeout);
  reloadWatch.set(tabId, watch);
  void chrome.tabs.reload(tabId).catch(() => {
    release();
    void forgetReload(tabId).catch(() => {});
  });
}

function forgetReload(tabId: number): Promise<void> {
  clearReloadWatch(tabId);
  return chrome.storage.session.remove([desktopRestorePrefix + tabId, modeReloadPrefix + tabId]);
}

async function desktopPage(tabId: number, closeOverlay: boolean): Promise<void> {
  // The editor decides in the same document that receives the notice. It locks
  // new edits while a reload is pending. Without an overlay there is no draft.
  clearReloadWatch(tabId);
  const keepPage = await chrome.tabs.sendMessage(tabId, {
    type: 'site-comments:phone-ended', closeOverlay,
  }, { frameId: 0 }).catch(() => false);
  if (keepPage === true) return;

  if (closeOverlay) await chrome.storage.session.remove(desktopRestorePrefix + tabId);
  else await chrome.storage.session.set({ [desktopRestorePrefix + tabId]: true });
  await reloadPage(tabId);
}

async function detach(tabId: number): Promise<void> {
  detaching.add(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch (error) {
    if (!noOwnedAttachment(error)) throw error;
  } finally {
    detaching.delete(tabId);
  }
  await forgetSession(tabId);
}

async function stop(tabId: number, closeOverlay: boolean): Promise<void> {
  await detach(tabId);
  await desktopPage(tabId, closeOverlay);
}

async function start(
  tabId: number,
  preset: PhonePreset,
  viewport: { width: number; height: number },
): Promise<PhoneViewState> {
  const { session, owned } = await currentSession(tabId);
  const window = session ? undefined : await chrome.windows.get((await chrome.tabs.get(tabId)).windowId);
  const zoom = session ? 1 : await chrome.tabs.getZoom(tabId);
  const barAllowance = session || (await listSessions()).some(id => id !== tabId) ? 0 : 64;
  const next: Session = session ? { ...session, preset } : {
    preset,
    chromeWidth: Math.max(0, (window?.width ?? viewport.width) - viewport.width * zoom),
    // Keep room for Chrome's debugging bar, in addition to the existing browser controls.
    chromeHeight: Math.max(0, (window?.height ?? viewport.height) - viewport.height * zoom) + barAllowance,
  };
  if (!owned) await chrome.debugger.attach({ tabId }, '1.3');
  try {
    await applyPreset(tabId, preset);
    await chrome.storage.session.set({ [sessionPrefix + tabId]: next });
    await chrome.storage.local.set({ [preferenceKey]: preset });
    const state = await fitState(tabId, next);
    await reloadPage(tabId);
    return state;
  } catch (error) {
    await detach(tabId);
    throw error;
  }
}

async function listSessions(): Promise<number[]> {
  const keys = await chrome.storage.session.getKeys();
  return keys.filter(key => key.startsWith(sessionPrefix)).map(key => Number(key.slice(sessionPrefix.length)));
}

async function reconcileStartup(): Promise<void> {
  const [ids, targets] = await Promise.all([listSessions(), chrome.debugger.getTargets()]);
  const candidates = new Set(ids);
  for (const { attached, tabId } of targets) {
    if (attached && tabId !== undefined) candidates.add(tabId);
  }
  await Promise.allSettled([...candidates].map(async tabId => {
    const { session, owned } = await currentSession(tabId);
    if (owned && !session) await stop(tabId, false);
  }));
}

async function refreshFit(tabId: number, windowId: number): Promise<void> {
  const session = await readSession(tabId);
  if (!session || (await chrome.tabs.get(tabId)).windowId !== windowId) return;
  const window = await chrome.windows.get(windowId);
  await chrome.tabs.sendMessage(tabId, {
    type: 'site-comments:phone-fit', enlarge: needsLargerWindow(session, window),
  }, { frameId: 0 });
}

export function registerPhoneView(ensureOverlay: (tabId: number) => Promise<void>): void {
  const ready = phoneViewReady = reconcileStartup().catch(() => {});
  chrome.runtime.onMessage.addListener((message, sender, respond: (response: PhoneViewResponse | boolean) => void) => {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || sender.tab?.id === undefined) return;
    const tabId = sender.tab.id;
    if (message?.type === 'site-comments:overlay-closed') {
      void forgetReload(tabId).then(() => respond(true), () => respond(false));
      return true;
    }
    if (message?.type === 'site-comments:phone-reload-status') {
      void chrome.tabs.get(tabId).then(tab => respond(tab.status === 'loading'), () => respond(false));
      return true;
    }
    if (message?.type !== 'site-comments:phone-view') return;

    const run = async (): Promise<PhoneViewState> => {
      await ready;
      let pending = transitions.get(tabId);
      while (pending) {
        await pending.catch(() => {});
        pending = transitions.get(tabId);
      }
      if (message.action === 'state') return viewState(tabId);
      if (message.action === 'preset' && isPhonePreset(message.preset)) {
        await chrome.storage.local.set({ [preferenceKey]: message.preset });
        return viewState(tabId);
      }

      const change = async () => {
        if (message.action === 'desktop') {
          if ((await currentSession(tabId)).owned) {
            await stop(tabId, message.closeOverlay === true);
          } else if (message.closeOverlay === true) {
            await forgetReload(tabId);
            return { ...await savedState(tabId), closeOverlay: true };
          }
        } else if (
          message.action === 'phone' && isPhonePreset(message.preset) && /^https?:/.test(sender.url ?? '') &&
          Number.isFinite(message.viewport?.width) && message.viewport.width > 0 &&
          Number.isFinite(message.viewport?.height) && message.viewport.height > 0
        ) {
          return start(tabId, message.preset, message.viewport);
        }
        return viewState(tabId);
      };
      const next = change();
      transitions.set(tabId, next);
      try {
        return await next;
      } finally {
        if (transitions.get(tabId) === next) transitions.delete(tabId);
      }
    };
    void run().then(respond, async (error: unknown) => {
      const session = await readSession(tabId).catch(() => undefined);
      const state = await savedState(tabId, session).catch((): PhoneViewState => ({ preset: 'iphone' }));
      respond({
        ...state,
        error: error instanceof AttachmentTimeout
          ? 'Chrome is busy. Try again in a moment.'
          : 'Could not change Phone view. Check whether DevTools is open and try again.',
      });
    });
    return true;
  });

  chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
    if (tabId === undefined || detaching.has(tabId)) return;
    void (async () => {
      await forgetSession(tabId);
      if (reason === 'canceled_by_user') await desktopPage(tabId, false);
    })().catch(() => {});
  });

  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.status === 'loading') {
      clearReloadWatch(tabId);
      const key = modeReloadPrefix + tabId;
      void chrome.storage.session.get(key).then(items => {
        if (!items[key]) return;
        // A late Leave can start loading after the watchdog released the old overlay.
        return chrome.tabs.sendMessage(tabId, { type: 'site-comments:phone-reload-loading' }, { frameId: 0 });
      }).catch(() => {});
    }
    if (change.status !== 'complete') return;
    void (async () => {
      await ready;
      const desktopKey = desktopRestorePrefix + tabId;
      const modeKey = modeReloadPrefix + tabId;
      const items = await chrome.storage.session.get([desktopKey, modeKey]);
      const restore = items[desktopKey] === true;
      if (restore || items[modeKey]) await chrome.storage.session.remove([desktopKey, modeKey]);
      if (restore || await readSession(tabId)) {
        // activeTab still applies after same-origin navigation. A different
        // origin needs the user to click the extension action again.
        await ensureOverlay(tabId);
      }
    })().catch(() => {});
  });

  chrome.tabs.onRemoved.addListener(tabId => {
    void forgetSession(tabId).catch(() => {});
    void forgetReload(tabId).catch(() => {});
  });

  chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => {
    void refreshFit(tabId, newWindowId).catch(() => {});
  });

  chrome.windows.onBoundsChanged.addListener(({ id: windowId }) => {
    if (windowId === undefined) return;
    void chrome.tabs.query({ windowId }).then(tabs => Promise.allSettled(
      tabs.flatMap(tab => tab.id === undefined ? [] : [refreshFit(tab.id, windowId)]),
    )).catch(() => {});
  });
}

export async function capturePhoneView(tabId: number, geometry: CaptureGeometry): Promise<string | undefined> {
  if (!await readSession(tabId)) return;
  await phoneViewReady;
  if (!await readSession(tabId)) return;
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
    captureBeyondViewport: false,
    clip: { x: pageLeft + crop.x, y: pageTop + crop.y, width: crop.width, height: crop.height, scale },
  });
  return `data:image/png;base64,${data}`;
}
