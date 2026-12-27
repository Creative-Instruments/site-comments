import type { Anchor } from '../store';

interface Point {
  x: number;
  y: number;
}

export function cssPath(element: Element): string {
  const parts: string[] = [];
  const doc = element.ownerDocument;

  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.id) {
      const id = '#' + CSS.escape(node.id);
      if (doc.querySelectorAll(id).length === 1) {
        parts.unshift(id);
        break;
      }
    }

    let segment = CSS.escape(node.localName);
    const siblings = Array.from(node.parentElement?.children ?? [])
      .filter((sibling) => sibling.localName === node.localName && sibling.namespaceURI === node.namespaceURI);
    if (siblings.length > 1) segment += `:nth-of-type(${siblings.indexOf(node) + 1})`;
    parts.unshift(segment);
  }
  return parts.join(' > ');
}

const checkTextLength = 40;

function collapseText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function routeHash(doc: Document, hash: string): string {
  if (!hash) return '';
  let target = hash.slice(1);
  try {
    target = decodeURIComponent(target);
  } catch {
    // A literal fragment may contain a percent sign.
  }
  if (!target || target.toLowerCase() === 'top' || doc.getElementById(target) || doc.getElementsByName(target).length) {
    return '';
  }
  return hash;
}

export function createAnchor(element: Element, point: Point): Anchor {
  const rect = element.getBoundingClientRect();
  const view = element.ownerDocument.defaultView!;
  return {
    selector: cssPath(element),
    hash: view.location.hash,
    elementCheck: { tagName: element.tagName, text: collapseText(element.textContent ?? '').slice(0, checkTextLength) },
    xFraction: rect.width ? (point.x - rect.left) / rect.width : 0,
    yFraction: rect.height ? (point.y - rect.top) / rect.height : 0,
    pageX: point.x + view.scrollX,
    pageY: point.y + view.scrollY,
  };
}

export function findAnchorElement(anchor: Anchor, doc: Document, current: Element | null = null): Element | null {
  // A live element keeps its pin through label changes. A new node needs to match the saved spot.
  if (current?.isConnected) return current;
  if (!anchor.elementCheck) return null;
  const currentHash = doc.location?.hash ?? '';
  if (anchor.hash !== undefined && anchor.hash !== currentHash && routeHash(doc, anchor.hash) !== routeHash(doc, currentHash)) {
    return null;
  }

  // A saved path can outlive the markup or be reused for a different view.
  try {
    const element = doc.querySelector(anchor.selector);
    if (!element || element.tagName !== anchor.elementCheck.tagName) return null;

    const savedText = collapseText(anchor.elementCheck.text);
    const text = collapseText(element.textContent ?? '');
    // Older anchors could reach the cutoff before whitespace was collapsed.
    const matches = anchor.elementCheck.text.length === checkTextLength ? text.startsWith(savedText) : text === savedText;
    return matches ? element : null;
  } catch {
    return null;
  }
}

export function resolveAnchor(anchor: Anchor, doc: Document, element = findAnchorElement(anchor, doc)): Point | null {
  const view = doc.defaultView!;
  if (!element?.isConnected || !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;

  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const point = {
    x: rect.left + rect.width * anchor.xFraction,
    y: rect.top + rect.height * anchor.yFraction,
  };

  // A nested scrolling panel can clip the anchor while it remains laid out.
  for (let parent = element.parentElement; parent && parent !== doc.documentElement && parent !== doc.body;
    parent = parent.parentElement) {
    const style = view.getComputedStyle(parent);
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
    const bounds = parent.getBoundingClientRect();
    const left = bounds.left + parent.clientLeft;
    const top = bounds.top + parent.clientTop;
    if (style.overflowX !== 'visible' && (point.x < left || point.x > left + parent.clientWidth)) return null;
    if (style.overflowY !== 'visible' && (point.y < top || point.y > top + parent.clientHeight)) return null;
  }

  return point;
}
