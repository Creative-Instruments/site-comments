// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAnchor, cssPath, findAnchorElement, resolveAnchor } from '../../src/content/anchor';

function rect(element: Element, x: number, y: number, width: number, height: number): void {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, y, width, height));
}

beforeEach(() => {
  // jsdom does not implement these layout and CSS APIs.
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(':', '\\:') });
  Element.prototype.checkVisibility = () => true;
  vi.stubGlobal('scrollX', 0);
  vi.stubGlobal('scrollY', 0);
  window.history.replaceState(null, '', '/');
  document.body.innerHTML = `
    <main id="review:page">
      <p class="first">First</p>
      <p id="second">Second</p>
      <p class="third">Third</p>
    </main>`;
});

describe('pin anchors', () => {
  it('escapes special characters in the closest unique ID and distinguishes siblings', () => {
    const target = document.querySelector('.third')!;
    expect(cssPath(target)).toBe('#review\\:page > p:nth-of-type(3)');
    expect(document.querySelector(cssPath(target))).toBe(target);
  });

  it('builds a structural path for duplicate IDs', () => {
    const elements = document.querySelectorAll('p');
    elements[0].id = 'second';
    expect(document.querySelector(cssPath(elements[1]))).toBe(elements[1]);
  });

  it('repositions after the anchor moves and resizes', () => {
    const target = document.querySelector('#second')!;
    rect(target, 100, 100, 200, 100);
    const anchor = createAnchor(target, { x: 150, y: 175 });
    expect(anchor).toEqual({
      selector: '#second',
      hash: '',
      elementCheck: { tagName: 'P', text: 'Second' },
      xFraction: 0.25,
      yFraction: 0.75,
      pageX: 150,
      pageY: 175,
    });
    rect(target, 30, 50, 400, 200);
    expect(resolveAnchor(anchor, document)).toEqual({ x: 130, y: 200 });
  });

  it('checks the saved text prefix on first lookup and after replacement', () => {
    const target = document.querySelector('#second')!;
    target.textContent = '  ' + 'a'.repeat(40) + 'original tail  ';
    const anchor = createAnchor(target, { x: 100, y: 100 });
    const replacement = target.cloneNode() as Element;
    replacement.textContent = '  ' + 'a'.repeat(40) + 'updated tail  ';
    target.replaceWith(replacement);
    expect(findAnchorElement(anchor, document)).toBe(replacement);
    expect(findAnchorElement(anchor, document, target)).toBe(replacement);
    replacement.textContent = 'Different content at the same selector';
    expect(findAnchorElement(anchor, document)).toBeNull();
    expect(findAnchorElement(anchor, document, target)).toBeNull();
  });

  it('collapses whitespace when checking current and previously stored anchor text', () => {
    const target = document.querySelector('#second')!;
    target.textContent = 'Review \n\t this    question';
    const anchor = createAnchor(target, { x: 100, y: 100 });
    expect(anchor.elementCheck?.text).toBe('Review this question');
    const oldAnchor = { ...anchor, elementCheck: { tagName: 'P', text: 'Review\n\t this'.padEnd(40, ' ') } };
    target.textContent = 'Review this question';
    expect(findAnchorElement(anchor, document)).toBe(target);
    expect(findAnchorElement(oldAnchor, document)).toBe(target);

    target.textContent = 'Review this question again';
    expect(findAnchorElement(anchor, document)).toBeNull();
  });

  it('scopes fresh lookups to a recorded route and still accepts older records without one', () => {
    const target = document.querySelector('#second')!;
    window.history.replaceState(null, '', '#/item/1');
    const anchor = createAnchor(target, { x: 100, y: 100 });
    window.history.replaceState(null, '', '#/item/2');
    expect(anchor.hash).toBe('#/item/1');
    expect(findAnchorElement(anchor, document)).toBeNull();
    expect(findAnchorElement(anchor, document, target)).toBe(target);
    expect(findAnchorElement({ ...anchor, hash: undefined }, document)).toBe(target);
  });

  it('treats an encoded ID or a named jump link like a URL without a fragment', () => {
    document.body.insertAdjacentHTML('beforeend', '<section id="price details"></section><a name="faq"></a>');
    const target = document.querySelector('#second')!;
    const anchor = createAnchor(target, { x: 100, y: 100 });
    window.history.replaceState(null, '', '#price%20details');
    expect(findAnchorElement(anchor, document)).toBe(target);
    const jumpAnchor = createAnchor(target, { x: 100, y: 100 });
    window.history.replaceState(null, '', '#faq');
    expect(findAnchorElement(jumpAnchor, document)).toBe(target);
    window.history.replaceState(null, '', '#top');
    expect(findAnchorElement(jumpAnchor, document)).toBe(target);
    const topAnchor = createAnchor(target, { x: 100, y: 100 });
    window.history.replaceState(null, '', '#');
    expect(findAnchorElement(topAnchor, document)).toBe(target);
    window.history.replaceState(null, '', '/');
    expect(findAnchorElement(jumpAnchor, document)).toBe(target);
  });

  it('requires a saved element check before attaching to a selector', () => {
    const target = document.querySelector('#second')!;
    const { elementCheck, ...olderAnchor } = createAnchor(target, { x: 100, y: 100 });
    expect(elementCheck).toBeDefined();
    expect(findAnchorElement(olderAnchor, document)).toBeNull();
  });

  it('returns no position while an existing element is hidden', () => {
    const target = document.querySelector('#second')!;
    rect(target, 100, 100, 40, 40);
    const anchor = createAnchor(target, { x: 110, y: 120 });
    vi.spyOn(target, 'checkVisibility').mockReturnValue(false);
    expect(findAnchorElement(anchor, document)).toBe(target);
    expect(resolveAnchor(anchor, document)).toBeNull();
  });

  it('returns no position if the element is gone, even if its saved point is in view', () => {
    const target = document.querySelector('#second')!;
    rect(target, 100, 100, 40, 40);
    vi.stubGlobal('scrollY', 200);
    const anchor = createAnchor(target, { x: 110, y: 120 });
    target.remove();
    vi.stubGlobal('scrollY', 50);
    expect(resolveAnchor(anchor, document)).toBeNull();
    expect(resolveAnchor(anchor, document, target)).toBeNull();
  });
});
