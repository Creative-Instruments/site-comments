# Site Comments for Chrome

Site Comments is a Chrome extension for pinning numbered comments on websites, keeping a screenshot of each spot, and copying your comments into one list.

It’s for designers, agencies, developers, and anyone reviewing a live website who wants to keep feedback tied to the page.

> **[Download Site Comments 0.4.0](https://github.com/Creative-Instruments/site-comments/releases/download/v0.4.0/site-comments-0.4.0.zip)**, then follow the [install steps](#install).
>
> GitHub’s green **Code → Download ZIP** button downloads the source code. If you loaded that folder in Chrome, remove **Site Comments (source code)** from `chrome://extensions` and follow the release ZIP steps below.

![Site Comments demo showing a reviewer placing a pin, writing a comment, and reopening it to see the saved screenshot](docs/images/site-comments-demo.gif)

## What you can do

- Click a spot on a page to add a numbered comment. Saving captures the visible area around the pin.
- Reopen a pin to edit the note, see its screenshot, or retake it.
- Use the page while keeping your pins visible. Return to commenting when you’re ready to add another note.
- Review comments grouped by page in each site’s list, or gather comments across different sites into a named collection. Mark items done, hide completed comments, and switch views from **All sites**.
- Copy the visible comments with screenshots, copy them as Markdown, or save them as a standalone HTML file.

## Install

You’ll need Chrome 130 or later.

### From a release ZIP

1. Download [site-comments-0.4.0.zip](https://github.com/Creative-Instruments/site-comments/releases/download/v0.4.0/site-comments-0.4.0.zip) and unzip it. Later versions are on the [latest release](https://github.com/Creative-Instruments/site-comments/releases/latest) page under **Assets**.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Select **Load unpacked** and choose the unzipped `site-comments-0.4.0` folder. It contains `manifest.json` and `background.js`.
4. Open the Chrome Extensions menu and pin **Site Comments** to the toolbar.

### From source

Clone or download this repository and open a terminal in its folder. Node.js 24.15 or later is recommended.

```sh
npm ci
npm run build
```

Follow the same Chrome installation steps and select the generated `dist/` folder.

## Review a website

1. Open the page and click **Site Comments** in the Chrome toolbar to start commenting. Chrome restricts extensions on some pages, such as its settings and the Chrome Web Store.
2. Click the spot you want to comment on, write a note, and select **Save**. Keep the tab active and the pin in view while Chrome captures the screenshot.
3. Click a saved pin to reopen it. Use **Retake screenshot** if you want to update the image. Use **Use the page** to navigate and **Back to commenting** to add more pins.
4. Click **Open list** to see the site’s comments, screenshots, and page links together. Use **All sites** to open another site’s list.

![Writing a comment beside a numbered pin on a fictional trail guide](docs/images/pin-a-comment.png)

![Reopening a saved pin and seeing its screenshot and the Retake screenshot button](docs/images/saved-screenshot.png)

## Phone view

1. Open Site Comments on a website. Choose **iPhone** or **Android** in the **Phone preset** menu and click **Phone view**. Chrome applies the phone's screen size, pixel density, user agent, and touch settings. The page reloads so sites can send their mobile version. Site Comments remembers the last preset.
2. Place pins and save as usual. New comments show their screen size in the editor, list, and exports. Use **Move toolbar to bottom** or **Move toolbar to top** to uncover the part of the page you want to pin. Site Comments remembers the toolbar position. Enlarge the Chrome window if the preview is clipped.
3. Click **Desktop view** or **Cancel** in Chrome's debugging bar to return to desktop. If you have a draft, Site Comments keeps the page and your text open. Reload when you're ready to fetch the desktop page. After following a link to a different site in Phone view, click the Site Comments toolbar icon to start commenting there.

Chrome uses its debugger permission to apply these phone settings and capture the right part of the preview. Installing or updating to version 0.4.0 adds that permission. Chrome describes it as **Access the page debugger backend** and **Read and change all your data on all websites**. Site Comments uses it only while Phone view is active in a tab, and Chrome shows a debugging bar while it is attached. Everything stays in your browser.

The preview uses Chrome's rendering engine. If you use Chrome DevTools device mode instead, set the device preview zoom to **100%** for aligned screenshots.

## Collections

Use collections when you want one numbered list of notes and screenshots gathered across different websites, such as design inspiration or cross-site comparisons.

1. In the comment-mode toolbar, open the **Collection** menu (set to **No collection** by default) and choose **New collection…** or pick an existing one. The active collection applies across all tabs until you switch back to **No collection**.
2. Every pin you save while a collection is active is numbered sequentially (`1, 2, 3…`) for that collection across sites. It still appears on its page and in that site’s list with a collection label.
3. Click **Open list** while a collection is active to open that collection’s list, grouped by site and page, with all the same copy, HTML export, done, edit, and delete controls.
4. Open **All sites** to view, rename, or delete collections. Deleting a collection asks for confirmation and removes the collection along with its comments and screenshots.

## Copy or save comments

| List control | What you get |
| --- | --- |
| **Copy with screenshots** | Comments and images you can paste into an editor that supports rich text and images |
| **Copy as Markdown** | Numbered notes and page links in plain text |
| **Save as HTML file** | A file you can open in a browser, with comments, page links, and embedded screenshots |
| **Copy screenshot** | The image for a single comment |

**Hide done** applies to the list and to its exports.

![Two comments from the trail guide in one list, with screenshots and export controls](docs/images/comment-list.png)

## Privacy

Site Comments keeps comments, page addresses, and screenshots in the current Chrome profile. There’s no account or server. Copying or saving comments creates a separate copy you can share. Screenshots can contain anything visible near the pin, so check them before sharing. Phone view uses Chrome’s debugger permission for local device settings and screenshot capture in the tab you select.

## Development

| Command | What it does |
| --- | --- |
| `npm ci` | Installs dependencies |
| `npm run build` | Builds the unpacked extension into `dist/` |
| `npm run watch` | Rebuilds when sources change |
| `npm run typecheck` | Checks TypeScript |
| `npm test` | Runs unit tests |
| `npx playwright install chromium --no-shell` | Installs Chromium for browser tests |
| `npm run test:e2e` | Runs browser tests in a disposable Chromium profile |

After rebuilding, reload the extension on `chrome://extensions` and refresh the page you’re reviewing. See the [developer guide](CLAUDE.md) for architecture and verification instructions.

## License

[MIT](LICENSE) © 2026 Creative Instruments.
