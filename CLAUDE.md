# Site Comments developer guide

See the [repository index](index.md) for source and test files.

## Setup and commands

| Command | Purpose |
| --- | --- |
| `npm ci` | Install dependencies (Node.js 24.15 or later recommended) |
| `npm run build` | Build the unpacked extension into `dist/` |
| `npm run watch` | Rebuild when source or manifest files change |
| `npm run typecheck` | Check TypeScript |
| `npm test` | Run Vitest unit tests |
| `npx playwright install chromium --no-shell` | Install the Playwright browser |
| `npm run test:e2e` | Test in a disposable Chromium profile |

In Chrome 130 or later, open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `dist/`. After rebuilding, reload the extension there and refresh the site tab.

## Architecture

- **Toolbar and overlay.** The Manifest V3 toolbar action grants temporary access to the active tab. The [service worker](src/background.ts) injects the content script into the main frame. An isolated Shadow DOM hosts the [toolbar, pins](src/content/index.ts), and [editor](src/content/editor.ts). The toolbar includes a global **Collection** picker (default **No collection**) to select, create, or clear the active collection across all tabs. The [anchor code](src/content/anchor.ts) checks selectors, tags, text, and recorded hash routes when locating or rechecking an element. Hidden pins stay in the list, and the editor keeps its draft if its pin goes out of view.
- **Phone view.** [The service worker’s phone controller](src/phone-view.ts) attaches Chrome’s debugger to the selected tab, applies the iPhone or Android preset, and reloads it so the server can send mobile HTML. The worker keeps the tab’s phone settings in session storage and verifies its debugger attachment when it starts. It retains emulation across navigation and restores the overlay where the existing `activeTab` grant allows. Desktop view and Chrome’s Cancel button detach and restore the desktop page. The current editor keeps its text if a reload would discard unsaved work.
- **Storage.** The [shared store](src/store.ts) reads from `chrome.storage.local` and sends writes through one service worker queue. Collections (`site-comments:collection:*`), per-collection counters (`site-comments:collection-next:*`), and the global active collection (`site-comments:active-collection`) live alongside comments. While a collection is active, new comments save with its `collectionId` and increment its counter in the same write; comments without a collection use the per-site counter. Existing comments without `collectionId` work unchanged. Deleting a collection removes its comments, screenshots, counter, and active setting. Screenshot data uses separate keys so metadata reads stay small. Existing comment numbers carry forward from older versions. New comments record an optional viewport width and phone preset. The [screen helper](src/screen.ts) supplies the shared labels for editor, list, and exports.
- **Capture.** On **Save** or **Retake screenshot**, the content script hides the editor and toolbar, keeps the pin visible, and waits for the next paint. The service worker queues capture requests around Chrome’s rate limit and asks the tab for fresh geometry before capturing. Desktop uses `chrome.tabs.captureVisibleTab`. Phone view uses a clipped `Page.captureScreenshot` in the debugger session. The [capture module](src/screenshot.ts) crops at the device pixel ratio using `OffscreenCanvas` and stores WebP or JPEG. A capture failure preserves the comment, and the editor offers a retake.
- **List and export.** [Open list](src/list/index.ts) opens the active collection’s list (`list.html?collection=<id>`) when a collection is active, or the current site’s list (`list.html?site=<site>`) otherwise. When Chrome blocks toolbar injection, the action opens **All sites**, which lists a **Collections** section (with count, link, inline rename, and confirmed delete) above the site list. Collection lists group comments by site and page with the same controls as site lists; site lists also show collection comments with a small collection label. The list subscribes to storage changes and loads screenshot data as comments approach the viewport. [Export formatting](src/list/export.ts) handles Markdown, rich clipboard HTML, and standalone HTML for both site and collection lists (including site headings and page links in collection exports). [Clipboard images](src/list/clipboard-images.ts) converts screenshots to PNG or JPEG for rich copy, and to PNG for **Copy screenshot**.
- **Build.** [esbuild](scripts/build.mjs) bundles TypeScript and CSS and copies the [production manifest](src/manifest.json), icons, and list HTML into `dist/`. Update `src/manifest.json` when bumping the extension version. The production manifest uses `activeTab` for website access and `debugger` for Phone view. The production overlay uses a closed Shadow DOM. The [root manifest](manifest.json) loads a small stand-in that directs people to the release ZIP if they select the source folder in Chrome.

## Browser verification

The [verification skill](.claude/skills/verify-site-comments/SKILL.md) and [feature recipes](.claude/skills/verify-site-comments/features/README.md) exercise the extension against loopback fixtures in a disposable Chromium profile. Run `preflight`, then follow the launch, doctor, feature, and cleanup steps. The runner builds into a scratch directory and saves evidence under the gitignored `.verify-evidence/` directory.

The Playwright test build grants `<all_urls>` so capture can run without a physical toolbar click. It also exposes the Shadow DOM and hooks for toolbar toggling and simulated capture errors. Distribute the production build from `npm run build`.
