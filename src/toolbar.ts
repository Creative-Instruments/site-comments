const restrictedSchemes = new Set(['chrome:', 'chrome-extension:', 'edge:', 'about:', 'view-source:', 'devtools:']);

export function isRestrictedPage(address: string | undefined): boolean {
  const url = address ? URL.parse(address) : null;
  if (!url || restrictedSchemes.has(url.protocol)) return true;
  return url.hostname === 'chromewebstore.google.com' ||
    (url.hostname === 'chrome.google.com' && /^\/webstore(?:\/|$)/.test(url.pathname));
}

export function isRestrictedInjectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const { message } = error;
  return message === 'Cannot access a chrome:// URL' ||
    message === 'Cannot access a chrome-extension:// URL of different extension' ||
    message === 'The extensions gallery cannot be scripted.' ||
    message === 'This page cannot be scripted due to an ExtensionsSettings policy.' ||
    (/^Cannot access contents of (the page\.|url ")/.test(message) &&
      message.includes('Extension manifest must request permission'));
}
