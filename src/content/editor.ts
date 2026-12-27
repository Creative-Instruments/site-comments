import { viewportLabel, type PhonePreset } from '../screen';

export interface CommentEditorActions {
  save: (text: string) => void;
  cancel: () => void;
  remove: () => void;
  retake: () => void;
  onLayout?: () => void;
}

export class CommentEditor {
  readonly panel = document.createElement('form');
  readonly text = document.createElement('textarea');
  readonly thumbnail = document.createElement('div');
  private readonly label = document.createElement('label');
  private readonly viewport = document.createElement('span');
  private readonly image = document.createElement('img');
  private currentNumber = 1;
  private currentCollectionName?: string;
  private readonly screenshotNote = document.createElement('p');
  private readonly anchorNote = document.createElement('p');
  private readonly retake = document.createElement('button');
  private readonly error = document.createElement('p');
  private readonly save = document.createElement('button');
  private readonly cancel = document.createElement('button');
  private readonly remove = document.createElement('button');

  constructor(actions: CommentEditorActions) {
    this.panel.className = 'editor';
    this.panel.hidden = true;
    this.label.htmlFor = 'comment-text';
    this.viewport.className = 'viewport-label';
    this.text.id = 'comment-text';
    this.text.rows = 3;
    this.text.required = true;

    this.thumbnail.className = 'thumbnail';
    this.thumbnail.hidden = true;
    this.image.className = 'screenshot-image';
    this.image.alt = 'Comment screenshot';
    this.image.hidden = true;
    this.image.addEventListener('load', () => actions.onLayout?.());
    this.image.addEventListener('error', () => actions.onLayout?.());

    this.screenshotNote.className = 'screenshot-note';
    this.screenshotNote.setAttribute('role', 'status');

    this.retake.type = 'button';
    this.retake.className = 'retake';
    this.retake.textContent = 'Retake screenshot';

    const screenshotActions = document.createElement('div');
    screenshotActions.className = 'screenshot-actions';
    screenshotActions.append(this.screenshotNote, this.retake);
    this.thumbnail.append(this.image, screenshotActions);

    this.error.className = 'error';
    this.error.setAttribute('role', 'alert');

    this.anchorNote.className = 'anchor-note';
    this.anchorNote.setAttribute('role', 'status');
    this.anchorNote.textContent = 'This spot isn’t visible in this view. Save or cancel before placing another pin.';
    this.anchorNote.hidden = true;

    this.save.type = 'submit';
    this.save.className = 'primary';
    this.save.textContent = 'Save';
    this.cancel.type = 'button';
    this.cancel.textContent = 'Cancel';
    this.remove.type = 'button';
    this.remove.className = 'delete';
    this.remove.textContent = 'Delete';

    const buttons = document.createElement('div');
    buttons.className = 'buttons';
    buttons.append(this.remove, this.cancel, this.save);
    this.panel.append(this.label, this.viewport, this.text, this.anchorNote, this.thumbnail, this.error, buttons);

    this.panel.addEventListener('submit', (event) => {
      event.preventDefault();
      if (this.save.disabled) return;
      if (!this.text.value.trim()) {
        this.setError('Enter a comment before saving.');
        this.text.focus();
        return;
      }
      actions.save(this.text.value);
    });
    this.text.addEventListener('input', () => this.setError(''));
    this.cancel.addEventListener('click', actions.cancel);
    this.remove.addEventListener('click', actions.remove);
    this.retake.addEventListener('click', actions.retake);
  }

  open(
    number: number,
    text: string,
    saved: boolean,
    collectionName?: string,
    width?: number,
    phone?: PhonePreset,
  ): void {
    this.setNumber(number, collectionName);
    this.setViewport(width, phone);
    this.text.value = text;
    this.remove.hidden = !saved;
    this.thumbnail.hidden = !saved;
    this.clearScreenshot();
    this.setCapturing(false);
    this.setBusy(false);
    this.setError('');
    this.panel.hidden = false;
  }

  setViewport(width?: number, phone?: PhonePreset): void {
    this.viewport.textContent = viewportLabel(width, phone) ?? '';
    this.viewport.hidden = !this.viewport.textContent;
  }

  setSaved(number: number, collectionName?: string): void {
    this.setNumber(number, collectionName);
    this.remove.hidden = false;
    this.thumbnail.hidden = false;
  }

  setNumber(number: number, collectionName?: string): void {
    this.currentNumber = number;
    this.currentCollectionName = collectionName;
    this.updateLabel();
  }

  setCollection(name?: string): void {
    this.currentCollectionName = name;
    this.updateLabel();
  }

  private updateLabel(): void {
    this.label.textContent = this.currentCollectionName
      ? `Comment ${this.currentNumber} · ${this.currentCollectionName}`
      : `Comment ${this.currentNumber}`;
    this.image.alt = `Screenshot for comment ${this.currentNumber}`;
  }

  setScreenshotLoading(): void {
    this.thumbnail.hidden = false;
    this.clearScreenshot();
  }

  setScreenshot(dataUrl: string | undefined, note = ''): void {
    this.thumbnail.hidden = false;
    if (dataUrl) {
      this.image.src = dataUrl;
      this.image.hidden = false;
    } else {
      this.image.hidden = true;
      this.image.removeAttribute('src');
    }
    this.screenshotNote.textContent = note;
  }

  setScreenshotNote(note: string): void {
    this.thumbnail.hidden = false;
    this.screenshotNote.textContent = note;
  }

  setCapturing(capturing: boolean): void {
    this.panel.classList.toggle('capturing', capturing);
  }

  setBusy(busy: boolean): void {
    this.text.readOnly = busy;
    this.save.disabled = busy;
    this.cancel.disabled = busy;
    this.remove.disabled = busy;
    this.retake.disabled = busy;
  }

  setError(text: string): void {
    this.error.textContent = text;
  }

  position(point: { x: number; y: number } | null, bottom = innerHeight): void {
    this.anchorNote.hidden = !!point;
    this.panel.style.maxHeight = bottom < innerHeight ? `${Math.max(0, bottom - 16)}px` : '';
    const { offsetWidth: width, offsetHeight: height } = this.panel;
    let preferredLeft = Number.parseFloat(this.panel.style.left) || 8;
    let preferredTop = Number.parseFloat(this.panel.style.top) || 8;
    if (point) {
      const { x, y } = point;
      preferredLeft = x + 20 + width <= innerWidth ? x + 20 : x - width - 20;
      preferredTop = y + 20 + height <= bottom ? y + 20 : y - height - 20;
    }
    this.panel.style.left = `${Math.max(8, Math.min(preferredLeft, innerWidth - width - 8))}px`;
    this.panel.style.top = `${Math.max(8, Math.min(preferredTop, bottom - height - 8))}px`;
  }

  private clearScreenshot(): void {
    this.image.hidden = true;
    this.image.removeAttribute('src');
    this.screenshotNote.textContent = '';
  }
}
