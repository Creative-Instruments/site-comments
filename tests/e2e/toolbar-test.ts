import { activateToolbar, runInCaptureQueue, setTabCapturer } from '../../src/background';
import { listAll, setScreenshot } from '../../src/store';

let releaseQueueGate: (() => void) | undefined;
let quotaRetryScheduled: Promise<void> | undefined;
let releaseQuotaRetry: (() => void) | undefined;

// Playwright cannot click browser chrome. These shims exist only in the temporary test build.
Object.assign(globalThis, {
  async toggleCommentModeForTest(tabId: number) {
    await activateToolbar(await chrome.tabs.get(tabId));
  },
  async setScreenshotForTest(number: number, dataUrl: string) {
    const comment = (await listAll()).find((comment) => comment.number === number);
    if (!comment) throw new Error(`No comment numbered ${number}`);
    await setScreenshot(comment.id, dataUrl);
  },
  setCaptureErrorForTest(message: string | null): void {
    if (message === null) {
      setTabCapturer();
    } else {
      setTabCapturer(async () => {
        throw new Error(message);
      });
    }
  },
  holdCaptureQueueForTest(): Promise<void> {
    if (releaseQueueGate) releaseQueueGate();
    return new Promise<void>((started) => {
      void runInCaptureQueue(
        () => new Promise<void>((release) => {
          releaseQueueGate = () => {
            releaseQueueGate = undefined;
            release();
          };
          started();
        }),
      );
    });
  },
  releaseCaptureQueueForTest(): void {
    releaseQueueGate?.();
  },
  failNextCaptureWithQuotaForTest(): void {
    let notifyRetryScheduled: () => void;
    quotaRetryScheduled = new Promise<void>((resolve) => {
      notifyRetryScheduled = resolve;
    });
    const retryGate = new Promise<void>((resolve) => {
      releaseQuotaRetry = resolve;
    });
    let failed = false;
    setTabCapturer(async (windowId) => {
      if (!failed) {
        failed = true;
        const nativeSetTimeout = globalThis.setTimeout;
        // Pause the retry sleep itself, before the next attempt measures the page.
        // Restore the real timer as soon as the queue schedules its first quota retry.
        globalThis.setTimeout = Object.assign(
          (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
            if (delay !== 600) return nativeSetTimeout(callback, delay, ...args);
            globalThis.setTimeout = nativeSetTimeout;
            notifyRetryScheduled();
            return nativeSetTimeout(() => {
              void retryGate.then(() => callback(...args));
            }, delay);
          },
          nativeSetTimeout,
        );
        throw new Error('This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.');
      }
      setTabCapturer();
      return chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
    });
  },
  waitForQuotaRetryForTest(): Promise<void> {
    if (!quotaRetryScheduled) throw new Error('No quota retry gate was set up.');
    return quotaRetryScheduled;
  },
  releaseQuotaRetryForTest(): void {
    releaseQuotaRetry?.();
    releaseQuotaRetry = undefined;
  },
});
