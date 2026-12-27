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
  private readonly collectionTag = document.createElement('span');
  private readonly image = document.createElement('img');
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

    this.collectionTag.className = 'collection-tag';
    this.collectionTag.hidden = true;

    const header = document.createElement('div');
    header.className = 'editor-header';
    header.append(this.label, this.collectionTag);

    const buttons = document.createElement('div');
    buttons.className = 'buttons';
    buttons.append(this.remove, this.cancel, this.save);
    this.panel.append(header, this.text, this.anchorNote, this.thumbnail, this.error, buttons);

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

  open(number: number, text: string, saved: boolean, collectionName?: string): void {
    this.setNumber(number);
    this.setCollection(collectionName);
    this.text.value = text;
    this.remove.hidden = !saved;
    this.thumbnail.hidden = !saved;
    this.clearScreenshot();
    this.setCapturing(false);
    this.setBusy(false);
    this.setError('');
    this.panel.hidden = false;
  }

  setSaved(number: number, collectionName?: string): void {
    this.setNumber(number);
    this.setCollection(collectionName);
    this.remove.hidden = false;
    this.thumbnail.hidden = false;
  }

  setCollection(name?: string): void {
    this.collectionTag.textContent = name ?? '';
    this.collectionTag.hidden = !name;
  }

  setNumber(number: number): void {
    this.label.textContent = `Comment ${number}`;
    this.image.alt = `Screenshot for comment ${number}`;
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

  position(point: { x: number; y: number } | null): void {
    this.anchorNote.hidden = !!point;
    const { offsetWidth: width, offsetHeight: height } = this.panel;
    let preferredLeft = Number.parseFloat(this.panel.style.left) || 8;
    let preferredTop = Number.parseFloat(this.panel.style.top) || 8;
    if (point) {
      const { x, y } = point;
      preferredLeft = x + 20 + width <= innerWidth ? x + 20 : x - width - 20;
      preferredTop = y + 20 + height <= innerHeight ? y + 20 : y - height - 20;
    }
    this.panel.style.left = `${Math.max(8, Math.min(preferredLeft, innerWidth - width - 8))}px`;
    this.panel.style.top = `${Math.max(8, Math.min(preferredTop, innerHeight - height - 8))}px`;
  }

  private clearScreenshot(): void {
    this.image.hidden = true;
    this.image.removeAttribute('src');
    this.screenshotNote.textContent = '';
  }
}
