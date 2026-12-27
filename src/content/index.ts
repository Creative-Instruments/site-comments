import {
  CAPTURE_SCREENSHOT_MESSAGE,
  MEASURE_CAPTURE_MESSAGE,
  screenshotFailureMessage,
} from '../screenshot';
import type {
  CaptureGeometry,
  CaptureScreenshotMessage,
  CaptureScreenshotResponse,
  MeasureCaptureResponse,
} from '../screenshot';
import {
  add,
  createCollection,
  deleteComment,
  getCollectionsState,
  getPage,
  getScreenshot,
  normalizePageUrl,
  setActiveCollection,
  subscribe,
  update,
} from '../store';
import type { Anchor, Collection, Comment, NewComment } from '../store';
import { isPhonePreset, phones } from '../screen';
import type { PhoneViewResponse, PhoneViewState } from '../screen';
import { createAnchor, findAnchorElement, resolveAnchor } from './anchor';
import { CommentEditor } from './editor';
import styles from './styles.css';

declare const __SITE_COMMENTS_TEST__: boolean;

const ALT_CLICK_EVENTS = new Set(['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']);
const NEW_COLLECTION_VALUE = '__new__';
const toolbarPositionKey = 'site-comments:phone-toolbar-bottom';

interface Pin {
  comment: Comment;
  control: HTMLButtonElement;
  element: Element | null;
}

type Selection = { draft: NewComment; element: Element | null } | { pin: Pin };

function button(text: string): HTMLButtonElement {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = text;
  return control;
}

function iconControl(control: HTMLButtonElement, label: string, glyph: string, compact: boolean): void {
  control.textContent = compact ? glyph : label;
  control.setAttribute('aria-label', label);
  control.title = label;
}

function picker(control: HTMLSelectElement, glyph: string, label: string): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'bar-picker';
  const icon = document.createElement('span');
  icon.textContent = glyph;
  icon.setAttribute('aria-hidden', 'true');
  control.title = label;
  wrapper.append(icon, control);
  return wrapper;
}

function setPinNumber(pin: HTMLButtonElement, number: number, collectionName?: string): void {
  pin.textContent = String(number);
  const label = collectionName ? `Comment ${number} · ${collectionName}` : `Comment ${number}`;
  pin.setAttribute('aria-label', label);
  pin.title = label;
}

class CommentMode {
  private readonly runtime = chrome.runtime;
  private readonly host = document.createElement('div');
  private readonly shadow = this.host.attachShadow({ mode: __SITE_COMMENTS_TEST__ ? 'open' : 'closed' });
  private readonly cursor = new CSSStyleSheet();
  private readonly abort = new AbortController();
  private readonly status = document.createElement('span');
  private readonly bar = document.createElement('div');
  private readonly phoneButton = button('Phone view');
  private readonly presetSelect = document.createElement('select');
  private readonly moveToolbar = button('Move toolbar to bottom');
  private readonly openListButton = button('Open list');
  private readonly doneButton = button('Done');
  private toolbarBottom = false;
  private movedToolbar = false;
  private readonly phoneNotice = document.createElement('span');
  private readonly fitNotice = document.createElement('span');
  private phoneState: PhoneViewState = { preset: 'iphone' };
  private phoneBusy = true;
  private reloading = false;
  private reloadTimeout?: number;
  private awaitingModeReload = false;
  private readonly usePage = button('Use the page');
  private readonly collectionSelect = document.createElement('select');
  private readonly newCollectionForm = document.createElement('form');
  private readonly newCollectionInput = document.createElement('input');
  private readonly newCollectionCreate = button('Create');
  private readonly newCollectionCancel = button('Cancel');
  private readonly pins = new Map<string, Pin>();
  private readonly draftPin = button('');
  private readonly editor = new CommentEditor({
    save: (text) => void this.save(text),
    cancel: () => this.closeEditor(true),
    remove: () => void this.remove(),
    retake: () => void this.retake(),
    onLayout: () => this.scheduleLayout(),
  });
  private readonly resizeObserver = new ResizeObserver(() => this.scheduleLayout());
  private readonly mutationObserver = new MutationObserver((records) => {
    const changed = new Set<Node>();
    for (const record of records) {
      // Additions and text-only edits keep the live anchor.
      if (record.type === 'childList' &&
          [...record.removedNodes].some((node) => node.nodeType === Node.ELEMENT_NODE)) {
        changed.add(record.target);
      }
    }
    if (changed.size) {
      for (const pin of this.pins.values()) {
        if (pin.element && changed.has(pin.element)) pin.element = null;
      }
      const selected = this.selection;
      if (selected && 'draft' in selected && selected.element && changed.has(selected.element)) selected.element = null;
    }
    this.scheduleLayout();
  });
  private observedElements = new Set<Element>();
  private readonly unsubscribe: () => void;
  private pageUrl = normalizePageUrl(location.href);
  private nextNumber = 1;
  private collections: Collection[] = [];
  private activeCollectionId?: string;
  private collectionBusy = false;
  private refreshVersion = 0;
  private thumbnailLoadVersion = 0;
  private retakeVersion = 0;
  private frame = 0;
  private readonly contextCheck: number;
  private selection?: Selection;
  private busy = false;
  private capturing = false;
  private usingPage = false;
  private allowAltClickSubmit = false;
  private replayedLinkClick?: MouseEvent;

  constructor(private readonly onDone: () => void) {
    this.host.dataset.siteComments = '';
    for (const [name, value] of Object.entries({
      all: 'initial',
      position: 'fixed',
      inset: '0',
      display: 'block',
      'pointer-events': 'none',
      'z-index': '2147483647',
      '-webkit-tap-highlight-color': 'transparent',
    })) {
      this.host.style.setProperty(name, value, 'important');
    }

    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    this.shadow.adoptedStyleSheets = [sheet];

    const bar = this.bar;
    bar.className = 'bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Site Comments');
    const title = document.createElement('strong');
    title.textContent = 'Site Comments';
    const mode = document.createElement('span');
    mode.hidden = true;
    mode.textContent = 'Using the page';
    mode.className = 'bar-mode';
    this.usePage.setAttribute('aria-pressed', 'false');
    this.usePage.addEventListener('click', () => {
      this.usingPage = !this.usingPage;
      this.renderPhoneState();
      this.usePage.setAttribute('aria-pressed', String(this.usingPage));
      mode.hidden = !this.usingPage;
      if (this.usingPage) this.removeCursor();
      else document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.cursor];
    });
    this.collectionSelect.className = 'collection-select';
    this.collectionSelect.setAttribute('aria-label', 'Collection');
    this.collectionSelect.addEventListener('change', () => void this.onCollectionChange());

    this.newCollectionForm.className = 'bar-new-collection';
    this.newCollectionForm.hidden = true;
    this.newCollectionInput.type = 'text';
    this.newCollectionInput.setAttribute('aria-label', 'New collection name');
    this.newCollectionInput.placeholder = 'Collection name';
    this.newCollectionInput.required = true;
    this.newCollectionInput.addEventListener('input', () => {
      if (this.status.textContent) this.status.textContent = '';
    });
    this.newCollectionCreate.type = 'submit';
    this.newCollectionCreate.className = 'primary';
    this.newCollectionCancel.addEventListener('click', () => this.closeNewCollection(true));
    this.newCollectionForm.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.submitNewCollection();
    });
    this.newCollectionForm.append(this.newCollectionInput, this.newCollectionCreate, this.newCollectionCancel);
    this.renderCollectionOptions();

    this.doneButton.className = 'primary';
    this.doneButton.addEventListener('click', () => void this.finish());
    this.openListButton.addEventListener('click', () => void this.openList());
    this.moveToolbar.addEventListener('click', () => {
      this.movedToolbar = true;
      this.toolbarBottom = !this.toolbarBottom;
      this.renderPhoneState();
      void chrome.storage.local.set({ [toolbarPositionKey]: this.toolbarBottom }).catch(() => {});
    });
    void chrome.storage.local.get(toolbarPositionKey).then(items => {
      if (this.movedToolbar || this.abort.signal.aborted) return;
      this.toolbarBottom = items[toolbarPositionKey] === true;
      this.renderPhoneState();
    }).catch(() => {});
    this.status.className = 'status';
    this.status.setAttribute('role', 'status');
    const actions = document.createElement('div');
    actions.className = 'bar-actions';
    actions.append(this.usePage, this.phoneButton, picker(this.presetSelect, '▯', 'Phone preset'),
      this.openListButton, this.moveToolbar, this.doneButton);
    this.phoneButton.addEventListener('click', () => {
      void this.changePhoneView(this.phoneState.active ? 'desktop' : 'phone');
    });
    this.presetSelect.setAttribute('aria-label', 'Phone preset');
    for (const [value, preset] of Object.entries(phones)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = preset.name;
      this.presetSelect.append(option);
    }
    this.presetSelect.addEventListener('change', () => {
      void this.changePhoneView(this.phoneState.active ? 'phone' : 'preset');
    });
    this.phoneNotice.className = this.fitNotice.className = 'status';
    this.phoneNotice.setAttribute('role', 'status');
    this.fitNotice.setAttribute('role', 'status');
    const extras = document.createElement('div');
    extras.className = 'bar-extras';
    extras.append(this.newCollectionForm, this.status, this.phoneNotice, this.fitNotice);
    bar.append(title, mode, picker(this.collectionSelect, '▤', 'Collection'), actions, extras);
    this.renderPhoneState();

    this.draftPin.className = 'pin draft';
    this.draftPin.hidden = true;
    this.draftPin.tabIndex = -1;
    this.draftPin.setAttribute('aria-hidden', 'true');
    this.shadow.append(this.draftPin, this.editor.panel, bar);
    document.documentElement.append(this.host);

    // Skip embedded browsing contexts in comment mode so their controls cannot receive clicks.
    this.cursor.replaceSync(`
      :root, :root * { cursor: crosshair !important; }
      :is(iframe, frame, embed, object) { pointer-events: none !important; }
    `);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.cursor];

    const capture = { capture: true, signal: this.abort.signal };
    for (const type of [...ALT_CLICK_EVENTS, 'auxclick', 'dblclick', 'contextmenu', 'submit']) {
      window.addEventListener(type, this.interceptPointer, capture);
      this.shadow.addEventListener(type, (event) => event.stopPropagation());
    }
    for (const type of ['touchstart', 'touchend']) {
      window.addEventListener(type, this.interceptTouch, { ...capture, passive: true });
    }
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      window.addEventListener(type, this.onKey, capture);
    }
    for (const type of ['input', 'change']) {
      this.shadow.addEventListener(type, (event) => event.stopPropagation());
    }
    for (const type of ['scroll', 'resize', 'load', 'transitionend', 'animationend']) {
      window.addEventListener(type, () => this.scheduleLayout(), capture);
    }
    window.navigation.addEventListener('currententrychange', this.onNavigation, { signal: this.abort.signal });
    this.resizeObserver.observe(document.documentElement);
    if (document.body) this.resizeObserver.observe(document.body);
    this.mutationObserver.observe(document.documentElement, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    chrome.runtime.onMessage.addListener(this.onMessage);
    this.unsubscribe = subscribe(() => void this.refresh());
    this.contextCheck = window.setInterval(() => this.checkContext(), 1_000);
    void this.refresh();
    void this.changePhoneView('state');
  }

  stop(): void {
    this.abort.abort();
    clearTimeout(this.reloadTimeout);
    clearInterval(this.contextCheck);
    this.resizeObserver.disconnect();
    this.mutationObserver.disconnect();
    cancelAnimationFrame(this.frame);
    this.removeCursor();
    this.host.remove();
    if (this.hasExtensionContext()) {
      this.unsubscribe();
      chrome.runtime.onMessage.removeListener(this.onMessage);
    }
  }

  private removeCursor(): void {
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== this.cursor);
  }

  hasExtensionContext(): boolean {
    return Boolean(this.runtime?.id);
  }

  private checkContext(error?: unknown): boolean {
    if (this.hasExtensionContext() && !(error instanceof Error && error.message.includes('Extension context invalidated'))) {
      return true;
    }
    this.onDone();
    return false;
  }

  private hasUnsavedWork(): boolean {
    if (this.busy || this.collectionBusy) return true;
    if (!this.newCollectionForm.hidden && this.newCollectionInput.value.trim()) return true;
    if (!this.selection) return false;
    return 'draft' in this.selection
      ? this.editor.text.value.trim() !== ''
      : this.editor.text.value !== this.selection.pin.comment.text;
  }

  private renderPhoneState(): void {
    const { active, preset, enlarge } = this.phoneState;
    this.phoneButton.hidden = this.presetSelect.hidden = !/^https?:$/.test(location.protocol);
    const compact = Boolean(active);
    this.bar.classList.toggle('phone-toolbar', compact);
    this.bar.classList.toggle('toolbar-bottom', compact && this.toolbarBottom);
    iconControl(this.usePage, this.usingPage ? 'Back to commenting' : 'Use the page', this.usingPage ? '✎' : '↖', compact);
    iconControl(this.phoneButton, active ? 'Desktop view' : 'Phone view', '▣', compact);
    iconControl(this.openListButton, 'Open list', '☷', compact);
    iconControl(this.doneButton, 'Done', '✓', compact);
    this.moveToolbar.hidden = !compact;
    iconControl(this.moveToolbar, this.toolbarBottom ? 'Move toolbar to top' : 'Move toolbar to bottom',
      this.toolbarBottom ? '↑' : '↓', compact);
    this.phoneButton.disabled = this.presetSelect.disabled = this.phoneBusy || this.capturing || this.reloading;
    this.doneButton.disabled = this.capturing;
    this.presetSelect.value = preset;
    this.editor.setBusy(this.busy || this.phoneBusy || this.reloading);
    this.setCollectionControlsDisabled(false);
    this.fitNotice.textContent = active && enlarge ? 'Enlarge the Chrome window to see the full phone view.' : '';
    this.scheduleLayout();
  }

  private setReloading(reloading: boolean): void {
    this.reloading = reloading;
    clearTimeout(this.reloadTimeout);
    if (reloading) {
      this.awaitingModeReload = true;
      this.reloadTimeout = window.setTimeout(() => void this.checkReload(), 5_000);
    }
  }

  private async checkReload(): Promise<void> {
    const watching = this.reloadTimeout;
    try {
      const loading = await this.runtime.sendMessage({ type: 'site-comments:phone-reload-status' }) as boolean;
      if (this.abort.signal.aborted || !this.reloading || watching !== this.reloadTimeout) return;
      if (loading) this.setReloading(true);
      else this.reloadFailed();
    } catch (error) {
      if (this.checkContext(error) && this.reloading && watching === this.reloadTimeout) this.setReloading(true);
    }
  }

  private reloadFailed(): void {
    this.setReloading(false);
    this.phoneNotice.textContent = 'Reload when you’re ready.';
    this.renderPhoneState();
  }

  private async finish(): Promise<void> {
    if (this.busy || this.capturing) return;
    if (this.phoneState.active || this.phoneBusy || this.reloading) {
      await this.changePhoneView('desktop', true);
    } else {
      // A canceled desktop reload can still have a pending overlay restore.
      await this.runtime.sendMessage({ type: 'site-comments:overlay-closed' }).catch(() => {});
      if (!this.abort.signal.aborted) this.onDone();
    }
  }

  private async changePhoneView(action: 'state' | 'phone' | 'desktop' | 'preset', closeOverlay = false): Promise<void> {
    if (this.busy || this.capturing || (!closeOverlay && ((action !== 'state' && this.phoneBusy) || this.reloading))) return;
    const preset = this.presetSelect.value;
    if (!isPhonePreset(preset)) return;
    if (action === 'phone' && this.hasUnsavedWork()) {
      this.phoneNotice.textContent = 'Save or cancel your draft before changing Phone view.';
      this.renderPhoneState();
      return;
    }
    if (action !== 'state') this.phoneNotice.textContent = '';
    this.phoneBusy = true;
    this.renderPhoneState();
    try {
      const response = await this.runtime.sendMessage({
        type: 'site-comments:phone-view', action, preset, closeOverlay,
        viewport: { width: innerWidth, height: innerHeight },
      }) as PhoneViewResponse;
      if (!this.abort.signal.aborted) {
        this.phoneState = response;
        if (response.error) this.phoneNotice.textContent = response.error;
        else if (response.closeOverlay) {
          if (this.hasUnsavedWork()) {
            this.setReloading(false);
            this.phoneNotice.textContent = 'Desktop view is on. Reload when you’re ready.';
          } else {
            this.onDone();
          }
        } else if (action === 'phone' && response.active === preset) {
          this.setReloading(true);
        }
      }
    } catch (error) {
      if (this.checkContext(error) && action !== 'state') this.phoneNotice.textContent = 'Could not change Phone view.';
    } finally {
      this.phoneBusy = false;
      this.renderPhoneState();
    }
  }

  private readonly onMessage = (
    message: { type?: string; commentId?: string; enlarge?: boolean; closeOverlay?: boolean } | undefined,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ): boolean | undefined => {
    if (sender.id !== this.runtime?.id || !message) return;
    switch (message.type) {
      case 'site-comments:toggle-overlay':
        void this.finish();
        sendResponse(true);
        return;
      case 'site-comments:phone-fit':
        this.phoneState.enlarge = message.enlarge;
        this.renderPhoneState();
        return;
      case 'site-comments:phone-ended': {
        const keepPage = this.hasUnsavedWork();
        this.phoneState = { preset: this.phoneState.preset };
        this.setReloading(!keepPage);
        this.phoneNotice.textContent = keepPage ? 'Desktop view is on. Reload when you’re ready.' : '';
        this.renderPhoneState();
        sendResponse(keepPage);
        if (!keepPage && message.closeOverlay) this.onDone();
        return;
      }
      case 'site-comments:phone-reload-loading':
        if (this.awaitingModeReload) {
          this.setReloading(true);
          this.renderPhoneState();
        }
        return;
      case 'site-comments:phone-reload-failed':
        void this.checkReload();
        return;
      case MEASURE_CAPTURE_MESSAGE:
        if (!message.commentId) return;
        void this.measureForCapture(message.commentId).then(
          sendResponse,
          () => sendResponse({ ok: false, reason: 'other', error: screenshotFailureMessage('other') }),
        );
        return true;
    }
  };

  private readonly interceptTouch = (event: Event): void => {
    if (this.checkContext() && (!this.usingPage || event.target === this.host)) event.stopImmediatePropagation();
  };

  private readonly interceptPointer = (event: Event): void => {
    if (!this.checkContext() || this.usingPage || event.target === this.host || event === this.replayedLinkClick) return;
    const canPassAltClick = !this.busy && !this.capturing;
    if (canPassAltClick && event.type === 'submit' && this.allowAltClickSubmit) return;
    if (canPassAltClick && ALT_CLICK_EVENTS.has(event.type) && event instanceof MouseEvent && event.altKey && event.button === 0) {
      if (event.type === 'click') {
        const path = event.composedPath();
        const target = path[0];
        if (target instanceof Element && path.some((node) => node instanceof Element && node.matches('a[href], area[href]'))) {
          this.followAltClickedLink(event, target);
          return;
        }
        // A submit button can dispatch a separate submit event as its click's default action.
        this.allowAltClickSubmit = true;
        window.setTimeout(() => { this.allowAltClickSubmit = false; }, 0);
      }
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== 'click' || !(event instanceof MouseEvent) || event.button !== 0 || event.detail === 0) return;
    if (!(event.target instanceof Element) || this.busy || this.reloading || this.phoneBusy) return;
    if (this.selection) {
      this.editor.text.focus({ preventScroll: true });
      return;
    }

    this.onNavigation();
    this.selection = {
      element: event.target,
      draft: {
        pageUrl: this.pageUrl,
        pageTitle: document.title,
        text: '',
        viewportWidth: this.phoneState.active ? phones[this.phoneState.active].width : innerWidth,
        phonePreset: this.phoneState.active,
        anchor: createAnchor(event.target, { x: event.clientX, y: event.clientY }),
      },
    };
    const activeName = this.collectionName(this.activeCollectionId);
    this.editor.open(this.nextNumber, '', false, activeName,
      this.selection.draft.viewportWidth, this.selection.draft.phonePreset);
    setPinNumber(this.draftPin, this.nextNumber, activeName);
    this.layout();
    this.editor.text.focus({ preventScroll: true });
  };

  private followAltClickedLink(event: MouseEvent, target: Element): void {
    // Chrome treats Alt-click as a download. Replay a plain click so the link keeps its target and handlers.
    event.preventDefault();
    event.stopImmediatePropagation();
    const click = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      detail: event.detail,
      clientX: event.clientX,
      clientY: event.clientY,
      screenX: event.screenX,
      screenY: event.screenY,
    });
    this.replayedLinkClick = click;
    try {
      target.dispatchEvent(click);
    } finally {
      this.replayedLinkClick = undefined;
    }
  }

  private readonly onKey = (event: KeyboardEvent): void => {
    if (!this.checkContext()) return;
    // Outside a closed root Chromium retargets the event to its host. Window capture
    // listeners registered before comment mode can still see it.
    const target = event.composedPath()[0];
    const inOverlay = target === this.host || (target instanceof Node && this.shadow.contains(target));
    if (this.usingPage && !inOverlay) return;

    if (event.type === 'keydown' && event.key === 'Escape') {
      if (!this.newCollectionForm.hidden) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.closeNewCollection(true);
        return;
      }
      if (this.selection) {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.closeEditor(true);
        return;
      }
    }

    if (inOverlay) event.stopImmediatePropagation();
  };

  private readonly onNavigation = (): void => {
    const url = normalizePageUrl(location.href);
    if (url !== this.pageUrl) {
      this.pageUrl = url;
      this.status.textContent = '';
      if (this.selection && 'draft' in this.selection) this.selection.element = null;
      this.renderPins([]);
      void this.refresh();
    }
    this.scheduleLayout();
  };

  private collectionName(id?: string): string | undefined {
    if (!id) return undefined;
    return this.collections.find((collection) => collection.id === id)?.name;
  }

  private renderCollectionOptions(): void {
    const options: HTMLOptionElement[] = [];
    const none = document.createElement('option');
    none.value = '';
    none.textContent = 'No collection';
    options.push(none);
    for (const collection of this.collections) {
      const option = document.createElement('option');
      option.value = collection.id;
      option.textContent = collection.name;
      options.push(option);
    }
    const create = document.createElement('option');
    create.value = NEW_COLLECTION_VALUE;
    create.textContent = 'New collection…';
    options.push(create);
    this.collectionSelect.replaceChildren(...options);
    this.collectionSelect.value = this.activeCollectionId ?? '';
  }

  private setCollectionControlsDisabled(disabled: boolean): void {
    const locked = disabled || this.capturing || this.collectionBusy || this.phoneBusy || this.reloading;
    this.collectionSelect.disabled = locked;
    this.newCollectionInput.disabled = locked;
    this.newCollectionCreate.disabled = locked;
    this.newCollectionCancel.disabled = locked;
  }

  private openNewCollection(): void {
    this.status.textContent = '';
    this.collectionSelect.hidden = true;
    this.newCollectionForm.hidden = false;
    this.newCollectionInput.value = '';
    this.newCollectionInput.focus({ preventScroll: true });
  }

  private closeNewCollection(restoreFocus = false): void {
    this.newCollectionForm.hidden = true;
    this.collectionSelect.hidden = false;
    this.collectionSelect.value = this.activeCollectionId ?? '';
    this.status.textContent = '';
    if (restoreFocus) this.collectionSelect.focus({ preventScroll: true });
  }

  private async onCollectionChange(): Promise<void> {
    if (this.collectionBusy || this.capturing || this.phoneBusy || this.reloading) return;
    const selected = this.collectionSelect.value;
    if (selected === NEW_COLLECTION_VALUE) {
      this.openNewCollection();
      return;
    }
    this.collectionBusy = true;
    this.setCollectionControlsDisabled(true);
    this.status.textContent = '';
    try {
      await setActiveCollection(selected || null);
      if (this.abort.signal.aborted) return;
      this.activeCollectionId = selected || undefined;
      void this.refresh();
    } catch (error) {
      if (!this.abort.signal.aborted && this.checkContext(error)) {
        this.status.textContent = error instanceof Error ? error.message : 'Could not change the collection.';
        void this.refresh();
      }
    } finally {
      this.collectionBusy = false;
      this.setCollectionControlsDisabled(false);
      if (!this.abort.signal.aborted && !this.collectionSelect.hidden && !this.collectionSelect.disabled) {
        this.collectionSelect.focus({ preventScroll: true });
      }
    }
  }

  private async submitNewCollection(): Promise<void> {
    if (this.collectionBusy || this.capturing || this.phoneBusy || this.reloading) return;
    const name = this.newCollectionInput.value.trim();
    if (!name) {
      this.status.textContent = 'Enter a collection name.';
      this.newCollectionInput.focus({ preventScroll: true });
      return;
    }
    this.collectionBusy = true;
    this.setCollectionControlsDisabled(true);
    this.status.textContent = '';
    try {
      const created = await createCollection(name, { activate: true });
      if (this.abort.signal.aborted) return;
      this.activeCollectionId = created.id;
      if (!this.collections.some((collection) => collection.id === created.id)) {
        this.collections = [created, ...this.collections];
      }
      this.renderCollectionOptions();
      this.collectionBusy = false;
      this.setCollectionControlsDisabled(false);
      this.closeNewCollection(true);
      void this.refresh();
    } catch (error) {
      this.collectionBusy = false;
      this.setCollectionControlsDisabled(false);
      if (!this.abort.signal.aborted && this.checkContext(error)) {
        this.status.textContent = error instanceof Error ? error.message : 'Could not create the collection.';
        this.newCollectionInput.focus({ preventScroll: true });
      }
    } finally {
      this.collectionBusy = false;
      this.setCollectionControlsDisabled(false);
    }
  }

  private async refresh(): Promise<void> {
    const version = ++this.refreshVersion;
    try {
      const [{ comments, nextNumber }, { collections, activeCollectionId }] = await Promise.all([
        getPage(this.pageUrl),
        getCollectionsState(),
      ]);
      if (this.abort.signal.aborted || version !== this.refreshVersion) return;
      this.collections = collections;
      this.activeCollectionId = activeCollectionId;
      this.renderCollectionOptions();
      this.nextNumber = nextNumber;
      if (this.selection && 'draft' in this.selection && !this.busy) {
        const activeName = this.collectionName(activeCollectionId);
        setPinNumber(this.draftPin, nextNumber, activeName);
        this.editor.setNumber(nextNumber, activeName);
      } else if (this.selection && 'pin' in this.selection) {
        const selectedPinId = this.selection.pin.comment.id;
        const latestComment = comments.find((comment) => comment.id === selectedPinId);
        const collectionId = latestComment?.collectionId ?? this.selection.pin.comment.collectionId;
        this.editor.setCollection(this.collectionName(collectionId));
      }
      this.renderPins(comments);
    } catch (error) {
      if (!this.abort.signal.aborted && this.checkContext(error)) {
        this.status.textContent = 'Could not load comments.';
      }
    }
  }

  private renderPins(comments: Comment[]): void {
    const ids = new Set(comments.map(({ id }) => id));
    for (const [id, pin] of this.pins) {
      if (ids.has(id)) continue;
      pin.control.remove();
      this.pins.delete(id);
    }
    for (const comment of comments) {
      const pin = this.pins.get(comment.id);
      if (pin) {
        pin.comment = comment;
        setPinNumber(pin.control, comment.number, this.collectionName(comment.collectionId));
        continue;
      }
      this.addPin(comment);
    }
    this.scheduleLayout();
  }

  private addPin(comment: Comment, element: Element | null = null): Pin {
    const control = button('');
    control.className = 'pin';
    control.hidden = true;
    setPinNumber(control, comment.number, this.collectionName(comment.collectionId));
    control.addEventListener('click', () => this.edit(comment.id));
    this.shadow.prepend(control);
    const pin: Pin = { comment, control, element };
    this.pins.set(comment.id, pin);
    return pin;
  }

  private edit(id: string): void {
    const pin = this.pins.get(id);
    if (!pin || this.busy || this.phoneBusy || this.reloading) return;
    if (this.selection) {
      this.editor.text.focus({ preventScroll: true });
      return;
    }
    const selected: Selection = { pin };
    this.selection = selected;
    this.editor.open(
      pin.comment.number,
      pin.comment.text,
      true,
      this.collectionName(pin.comment.collectionId),
      pin.comment.viewportWidth,
      pin.comment.phonePreset,
    );
    if (pin.comment.hasScreenshot) {
      this.editor.setScreenshotLoading();
      void this.loadThumbnail(pin.comment.id, selected);
    } else {
      this.editor.setScreenshot(undefined, screenshotFailureMessage('other'));
    }
    this.layout();
    this.editor.text.focus({ preventScroll: true });
  }

  private async loadThumbnail(id: string, selected: Selection): Promise<void> {
    const version = ++this.thumbnailLoadVersion;
    try {
      const dataUrl = await getScreenshot(id);
      if (this.abort.signal.aborted || this.selection !== selected || version !== this.thumbnailLoadVersion) return;
      if (dataUrl) {
        this.editor.setScreenshot(dataUrl);
      } else {
        this.editor.setScreenshot(undefined, screenshotFailureMessage('other'));
      }
      this.scheduleLayout();
    } catch (error) {
      if (
        !this.abort.signal.aborted &&
        this.checkContext(error) &&
        this.selection === selected &&
        version === this.thumbnailLoadVersion
      ) {
        this.editor.setScreenshot(undefined, screenshotFailureMessage('other'));
        this.scheduleLayout();
      }
    }
  }

  private closeEditor(restoreFocus = false): void {
    if (this.busy || this.phoneBusy || this.reloading || !this.selection) return;
    const selected = this.selection;
    this.thumbnailLoadVersion += 1;
    this.retakeVersion += 1;
    this.selection = undefined;
    this.editor.setCapturing(false);
    this.editor.panel.hidden = true;
    this.draftPin.hidden = true;
    if ('pin' in selected) {
      selected.pin.control.removeAttribute('aria-current');
      if (restoreFocus) selected.pin.control.focus({ preventScroll: true });
    }
  }

  private async waitForNextPaint(): Promise<void> {
    if (document.visibilityState !== 'visible') return;
    await new Promise<void>((resolve) => {
      let frame1 = 0;
      let frame2 = 0;
      const finish = () => {
        cancelAnimationFrame(frame1);
        cancelAnimationFrame(frame2);
        this.abort.signal.removeEventListener('abort', finish);
        document.removeEventListener('visibilitychange', onVisibility);
        resolve();
      };
      const onVisibility = () => {
        if (document.visibilityState !== 'visible') finish();
      };
      this.abort.signal.addEventListener('abort', finish, { once: true });
      document.addEventListener('visibilitychange', onVisibility);
      frame1 = requestAnimationFrame(() => {
        if (this.abort.signal.aborted || document.visibilityState !== 'visible') {
          finish();
          return;
        }
        frame2 = requestAnimationFrame(finish);
      });
    });
  }

  private captureGeometry(pin: Pin): CaptureGeometry | null {
    if (pin.comment.pageUrl !== this.pageUrl) return null;
    pin.element = findAnchorElement(pin.comment.anchor, document, pin.element);
    if (!pin.element) return null;
    const point = resolveAnchor(pin.comment.anchor, document, pin.element);
    if (!point || point.x < 0 || point.x > innerWidth || point.y < 0 || point.y > innerHeight) {
      return null;
    }
    const { left, top, width, height } = pin.element.getBoundingClientRect();
    const visual = window.visualViewport;
    if (this.phoneState.active && visual && (
      point.x < visual.offsetLeft || point.x > visual.offsetLeft + visual.width ||
      point.y < visual.offsetTop || point.y > visual.offsetTop + visual.height
    )) return null;
    return {
      elementRect: { left, top, width, height },
      clickPoint: { x: point.x, y: point.y },
      viewport: { width: innerWidth, height: innerHeight },
      devicePixelRatio: window.devicePixelRatio || 1,
      visualViewport: visual ? {
        left: visual.offsetLeft, top: visual.offsetTop, pageLeft: visual.pageLeft, pageTop: visual.pageTop,
        width: visual.width, height: visual.height, scale: visual.scale,
      } : undefined,
    };
  }

  private async measureForCapture(commentId: string): Promise<MeasureCaptureResponse> {
    if (this.abort.signal.aborted) {
      return { ok: false, reason: 'other', error: screenshotFailureMessage('other') };
    }
    if (document.visibilityState !== 'visible') {
      return { ok: false, reason: 'hidden', error: screenshotFailureMessage('hidden') };
    }
    const pin = this.pins.get(commentId);
    if (!pin) {
      return { ok: false, reason: 'other', error: screenshotFailureMessage('other') };
    }

    // Re-layout and wait for paint so any scroll during the queue wait is reflected in the pin and crop.
    this.layout();
    if (!this.captureGeometry(pin)) {
      return { ok: false, reason: 'offscreen', error: screenshotFailureMessage('offscreen') };
    }
    await this.waitForNextPaint();
    if (this.abort.signal.aborted) {
      return { ok: false, reason: 'other', error: screenshotFailureMessage('other') };
    }
    if (document.visibilityState !== 'visible') {
      return { ok: false, reason: 'hidden', error: screenshotFailureMessage('hidden') };
    }
    this.layout();
    const geometry = this.captureGeometry(pin);
    if (!geometry) {
      return { ok: false, reason: 'offscreen', error: screenshotFailureMessage('offscreen') };
    }
    return { ok: true, ...geometry };
  }

  private async captureForPin(pin: Pin): Promise<CaptureScreenshotResponse> {
    if (document.visibilityState !== 'visible') {
      return { ok: false, reason: 'hidden', error: screenshotFailureMessage('hidden') };
    }
    if (!this.captureGeometry(pin)) {
      return { ok: false, reason: 'offscreen', error: screenshotFailureMessage('offscreen') };
    }

    this.setCapturing(true);
    try {
      await this.waitForNextPaint();
      if (this.abort.signal.aborted) {
        return { ok: false, reason: 'other', error: screenshotFailureMessage('other') };
      }
      const message: CaptureScreenshotMessage = {
        type: CAPTURE_SCREENSHOT_MESSAGE,
        commentId: pin.comment.id,
      };
      const response = await chrome.runtime.sendMessage(message) as CaptureScreenshotResponse | undefined;
      if (!response) return { ok: false, reason: 'other', error: screenshotFailureMessage('other') };
      return response;
    } catch (error) {
      this.checkContext(error);
      return { ok: false, reason: 'other', error: screenshotFailureMessage('other') };
    } finally {
      this.setCapturing(false);
    }
  }

  private setCapturing(capturing: boolean): void {
    this.capturing = capturing;
    this.bar.classList.toggle('capturing', capturing);
    this.renderPhoneState();
    this.usePage.disabled = capturing;
    this.setCollectionControlsDisabled(capturing);
    this.editor.setCapturing(capturing);
  }

  private async save(text: string): Promise<void> {
    if (this.busy || this.phoneBusy || this.reloading || !this.selection) return;
    const selected = this.selection;
    this.busy = true;
    this.editor.setBusy(true);
    try {
      if ('draft' in selected) {
        const phonePreset = this.phoneState.active;
        const viewportWidth = phonePreset ? phones[phonePreset].width : innerWidth;
        const saved = await add({ ...selected.draft, text, viewportWidth, phonePreset });
        if (this.abort.signal.aborted || this.selection !== selected) return;
        if (saved.pageUrl !== this.pageUrl) {
          this.busy = false;
          this.closeEditor();
          this.status.textContent = 'Saved. Go back to the original page to retake the screenshot.';
          return;
        }

        let pin = this.pins.get(saved.id);
        if (pin) {
          pin.comment = saved;
          pin.element = selected.element;
        } else {
          pin = this.addPin(saved, selected.element);
        }
        this.draftPin.hidden = true;
        const savedSelection: Selection = { pin };
        this.selection = savedSelection;
        this.editor.setSaved(saved.number, this.collectionName(saved.collectionId));
        this.editor.setViewport(saved.viewportWidth, saved.phonePreset);
        this.layout();

        const capture = await this.captureForPin(pin);
        if (this.abort.signal.aborted || this.selection !== savedSelection) return;

        this.busy = false;
        if (capture.ok) {
          pin.comment = { ...pin.comment, hasScreenshot: true };
          this.closeEditor();
        } else {
          this.editor.setScreenshot(undefined, screenshotFailureMessage(capture.reason));
          this.scheduleLayout();
        }
        void this.refresh();
        return;
      }

      if (!(await update(selected.pin.comment.id, { text }))) {
        throw new Error('This comment was deleted in another tab.');
      }
      this.busy = false;
      if (this.selection === selected) this.closeEditor();
      if (!this.abort.signal.aborted) {
        this.scheduleLayout();
        void this.refresh();
      }
    } catch (error) {
      if (!this.abort.signal.aborted && this.checkContext(error) && this.selection === selected) {
        this.editor.setError(error instanceof Error ? error.message : 'Could not save the comment.');
        this.scheduleLayout();
      }
    } finally {
      this.busy = false;
      this.editor.setBusy(this.phoneBusy || this.reloading);
    }
  }

  private async retake(): Promise<void> {
    if (this.busy || this.phoneBusy || this.reloading || !this.selection || !('pin' in this.selection)) return;
    const selected = this.selection;
    const { pin } = selected;
    const version = ++this.retakeVersion;
    this.busy = true;
    this.editor.setBusy(true);
    this.editor.setError('');
    try {
      const capture = await this.captureForPin(pin);
      if (this.abort.signal.aborted || this.selection !== selected || version !== this.retakeVersion) return;

      if (capture.ok) {
        pin.comment = { ...pin.comment, hasScreenshot: true };
        const dataUrl = await getScreenshot(pin.comment.id);
        if (this.abort.signal.aborted || this.selection !== selected || version !== this.retakeVersion) return;
        // Prevent any older in-flight thumbnail load from overwriting the retake result.
        this.thumbnailLoadVersion += 1;
        if (dataUrl) {
          this.editor.setScreenshot(dataUrl);
        } else {
          this.editor.setScreenshot(undefined, screenshotFailureMessage('other'));
        }
        void this.refresh();
      } else {
        this.thumbnailLoadVersion += 1;
        const note = screenshotFailureMessage(capture.reason);
        if (pin.comment.hasScreenshot) {
          this.editor.setScreenshotNote(note);
        } else {
          this.editor.setScreenshot(undefined, note);
        }
      }
      this.scheduleLayout();
    } catch (error) {
      if (
        !this.abort.signal.aborted &&
        this.checkContext(error) &&
        this.selection === selected &&
        version === this.retakeVersion
      ) {
        this.thumbnailLoadVersion += 1;
        this.editor.setScreenshotNote(screenshotFailureMessage('other'));
        this.scheduleLayout();
      }
    } finally {
      this.busy = false;
      this.editor.setBusy(this.phoneBusy || this.reloading);
    }
  }

  private async remove(): Promise<void> {
    const selected = this.selection;
    if (!selected || !('pin' in selected)) return;
    await this.changeComment(() => deleteComment(selected.pin.comment.id));
  }

  private async changeComment(write: () => Promise<void>): Promise<void> {
    if (this.busy || this.phoneBusy || this.reloading) return;
    const selected = this.selection;
    this.busy = true;
    this.editor.setBusy(true);
    try {
      await write();
      this.busy = false;
      if (this.selection === selected) this.closeEditor();
      if (!this.abort.signal.aborted) {
        this.scheduleLayout();
        void this.refresh();
      }
    } catch (error) {
      if (!this.abort.signal.aborted && this.checkContext(error) && this.selection === selected) {
        this.editor.setError(error instanceof Error ? error.message : 'Could not save the comment.');
        this.scheduleLayout();
      }
    } finally {
      this.busy = false;
      this.editor.setBusy(this.phoneBusy || this.reloading);
    }
  }

  private async openList(): Promise<void> {
    try {
      const opened = await chrome.runtime.sendMessage({ type: 'site-comments:open-list' });
      if (!opened) throw new Error();
    } catch (error) {
      if (!this.abort.signal.aborted && this.checkContext(error)) {
        this.status.textContent = 'Could not open the list.';
      }
    }
  }

  private scheduleLayout(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => this.layout());
  }

  private layout(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    const elements = new Set<Element>();

    const resolve = (anchor: Anchor, element: Element | null) => {
      if (element) elements.add(element);
      const point = resolveAnchor(anchor, document, element);
      if (!point || point.x < 0 || point.x > innerWidth || point.y < 0 || point.y > innerHeight) return null;
      return point;
    };

    for (const pin of this.pins.values()) {
      pin.element = findAnchorElement(pin.comment.anchor, document, pin.element);
      this.positionPin(pin.control, resolve(pin.comment.anchor, pin.element));
    }

    const selected = this.selection;
    if (selected) {
      let point = null;
      if ('draft' in selected) {
        if (selected.draft.pageUrl === this.pageUrl) {
          selected.element = findAnchorElement(selected.draft.anchor, document, selected.element);
          point = resolve(selected.draft.anchor, selected.element);
        }
        this.positionPin(this.draftPin, point);
      } else {
        const pin = this.pins.get(selected.pin.comment.id);
        if (pin) {
          selected.pin = pin;
          if (!pin.control.hasAttribute('aria-current')) pin.control.setAttribute('aria-current', 'true');
          point = resolve(pin.comment.anchor, pin.element);
        }
      }
      if (!this.capturing) {
        const footer = this.phoneState.active && this.toolbarBottom
          ? Math.min(this.bar.getBoundingClientRect().top, this.bar.lastElementChild!.getBoundingClientRect().top)
          : undefined;
        this.editor.position(point, footer);
      }
    }

    for (const element of this.observedElements) {
      if (!elements.has(element) && element !== document.body && element !== document.documentElement) {
        this.resizeObserver.unobserve(element);
      }
    }
    for (const element of elements) {
      if (!this.observedElements.has(element)) this.resizeObserver.observe(element);
    }
    this.observedElements = elements;
  }

  private positionPin(pin: HTMLButtonElement, point: { x: number; y: number } | null): void {
    pin.hidden = !point;
    if (!point) return;
    pin.style.left = `${point.x}px`;
    pin.style.top = `${point.y}px`;
  }
}

// Reloads and toolbar clicks can arrive together. Only create one overlay per document.
const scope = globalThis as typeof globalThis & { siteCommentsMode?: CommentMode };
function stop(): void {
  scope.siteCommentsMode?.stop();
  delete scope.siteCommentsMode;
}
if (!scope.siteCommentsMode?.hasExtensionContext()) {
  stop();
  scope.siteCommentsMode = new CommentMode(stop);
}
