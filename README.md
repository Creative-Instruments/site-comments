# Site Comments for Chrome

Site Comments is a Chrome extension for pinning numbered comments on websites, keeping a screenshot of each spot, and copying your comments into one list.

It’s for designers, agencies, developers, and anyone reviewing a live website who wants to keep feedback tied to the page.

![Site Comments demo showing a reviewer placing a pin, writing a comment, and reopening it to see the saved screenshot](docs/images/site-comments-demo.gif)

## What you can do

- Click a spot on a page to add a numbered comment. Saving captures the visible area around the pin.
- Reopen a pin to edit the note, see its screenshot, or retake it.
- Use the page while keeping your pins visible. Return to commenting when you’re ready to add another note.
- Review comments grouped by page in each site’s list. Mark items done, hide completed comments, and switch sites with **All sites**.
- Copy the visible comments with screenshots, copy them as Markdown, or save them as a standalone HTML file.

## Install

You’ll need Chrome 130 or later.

### From a release ZIP

1. On [GitHub Releases](https://github.com/Creative-Instruments/site-comments/releases), download the extension ZIP from the release’s **Assets** section and unzip it.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Select **Load unpacked** and choose the unzipped folder that contains `manifest.json`.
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

Site Comments keeps comments, page addresses, and screenshots in the current Chrome profile. There’s no account or server. Copying or saving comments creates a separate copy you can share. Screenshots can contain anything visible near the pin, so check them before sharing.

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
