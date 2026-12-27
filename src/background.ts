import {
  CAPTURE_SCREENSHOT_MESSAGE,
  CaptureError,
  MEASURE_CAPTURE_MESSAGE,
  createCaptureQueue,
  cropImageDataUrl,
  screenshotFailureMessage,
} from './screenshot';
import type {
  CaptureScreenshotMessage,
  CaptureScreenshotResponse,
  MeasureCaptureMessage,
  MeasureCaptureResponse,
} from './screenshot';
import { capturePhoneView, registerPhoneView } from './phone-view';
import { getActiveCollectionId, registerStore, setScreenshot, siteKey } from './store';
import { isRestrictedInjectionError, isRestrictedPage } from './toolbar';

registerStore();

export type TabCapturer = (windowId: number) => Promise<string>;

const defaultTabCapturer: TabCapturer = (windowId) =>
  chrome.tabs.captureVisibleTab(windowId, { format: 'png' });

let captureTab: TabCapturer = defaultTabCapturer;
const captureQueue = createCaptureQueue();

export function setTabCapturer(capturer?: TabCapturer): void {
  captureTab = capturer ?? defaultTabCapturer;
}

export function runInCaptureQueue<T>(task: () => Promise<T>): Promise<T> {
  return captureQueue(task);
}

async function injectOverlay(tabId: number, documentId?: string): Promise<void> {
  await chrome.scripting.executeScript({
    target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
    files: ['content.js'],
  });
}

registerPhoneView(async tabId => {
  const [page] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => document.contentType !== 'application/pdf',
  });
  if (page?.result) await injectOverlay(tabId, page.documentId);
});

function openList(options?: { site?: string; collection?: string }): Promise<chrome.tabs.Tab> {
  const url = new URL(chrome.runtime.getURL('list.html'));
  if (options?.collection) url.searchParams.set('collection', options.collection);
  else if (options?.site) url.searchParams.set('site', options.site);
  return chrome.tabs.create({ url: url.href });
}

export async function activateToolbar({ id, url, status }: Pick<chrome.tabs.Tab, 'id' | 'url' | 'status'>): Promise<void> {
  if (!url && status === 'loading') return;
  if (isRestrictedPage(url)) {
    await openList();
    return;
  }
  if (id === undefined) return;
  try {
    // An inline PDF can keep its original web address in the tab.
    const [page] = await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => document.contentType === 'application/pdf',
    });
    if (!page) return;
    if (page.result !== true) {
      const toggled = await chrome.tabs.sendMessage(id, { type: 'site-comments:toggle-overlay' }, {
        documentId: page.documentId,
      }).catch(() => false);
      if (!toggled) await injectOverlay(id, page.documentId);
      return;
    }
  } catch (error) {
    if (isRestrictedInjectionError(error)) await openList();
    else console.warn('Site Comments could not run on this tab.', error);
    return;
  }
  await openList(url ? { site: siteKey(url) } : undefined);
}

async function measureCaptureInTab(
  tabId: number,
  commentId: string,
  frameId?: number,
): Promise<MeasureCaptureResponse> {
  const request: MeasureCaptureMessage = { type: MEASURE_CAPTURE_MESSAGE, commentId };
  const response = await (frameId !== undefined
    ? chrome.tabs.sendMessage(tabId, request, { frameId })
    : chrome.tabs.sendMessage(tabId, request)) as MeasureCaptureResponse | undefined;
  if (!response) {
    return { ok: false, reason: 'other', error: screenshotFailureMessage('other') };
  }
  return response;
}

async function captureAndStoreScreenshot(
  message: CaptureScreenshotMessage,
  sender: chrome.runtime.MessageSender,
): Promise<void> {
  if (!message.commentId) {
    throw new CaptureError('other', 'Invalid screenshot request.');
  }
  const tabId = sender.tab?.id;
  const windowId = sender.tab?.windowId;
  if (tabId === undefined || windowId === undefined) {
    throw new CaptureError('other', 'Could not identify the tab to capture.');
  }
  const frameId = sender.frameId;

  const { rawDataUrl, geometry } = await captureQueue(async () => {
    const [activeTab] = await chrome.tabs.query({ active: true, windowId });
    if (!activeTab || activeTab.id !== tabId) {
      throw new CaptureError('hidden');
    }

    const measurement = await measureCaptureInTab(tabId, message.commentId, frameId);
    if (!measurement.ok) {
      throw new CaptureError(measurement.reason, measurement.error);
    }

    const phoneCrop = await capturePhoneView(tabId, measurement);
    const dataUrl = phoneCrop ?? await captureTab(windowId);
    if (!dataUrl) {
      throw new CaptureError('other', 'No screenshot data was returned.');
    }

    return {
      rawDataUrl: dataUrl,
      geometry: phoneCrop ? undefined : measurement,
    };
  });

  const croppedDataUrl = await cropImageDataUrl(rawDataUrl, geometry);
  await setScreenshot(message.commentId, croppedDataUrl);
}

chrome.action.onClicked.addListener((tab) => {
  void activateToolbar(tab).catch((error: unknown) => {
    console.warn('Site Comments could not open the comment list.', error);
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse: (opened: boolean) => void) => {
  if (sender.id !== chrome.runtime.id || message?.type !== 'site-comments:open-list') return;
  void getActiveCollectionId().then((collection) =>
    collection
      ? openList({ collection })
      : openList(sender.url ? { site: siteKey(sender.url) } : undefined),
  ).then(
    () => sendResponse(true),
    () => sendResponse(false),
  );
  return true;
});

chrome.runtime.onMessage.addListener(
  (message, sender, sendResponse: (response: CaptureScreenshotResponse) => void) => {
    if (sender.id !== chrome.runtime.id || message?.type !== CAPTURE_SCREENSHOT_MESSAGE) return;
    void captureAndStoreScreenshot(message as CaptureScreenshotMessage, sender).then(
      () => sendResponse({ ok: true }),
      (error: unknown) => {
        const reason = error instanceof CaptureError ? error.reason : 'other';
        sendResponse({
          ok: false,
          reason,
          error: screenshotFailureMessage(reason),
        });
      },
    );
    return true;
  },
);
