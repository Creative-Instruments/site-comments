# List and export page

All sites shows the sites with pinned comments, newest comment first. Each site has a list grouped by page, with the original comment numbers, done state and screenshots. Exports include the site name and the comments currently shown.

## Sub-features

- `list-all-sites` shows a live count of each site's comments and open items, with the time of its latest comment.
- `list-grouped-view` opens the current site's list, groups by page and updates as comments change in other tabs.
- `list-manage` edits text, marks a comment done, hides done comments and deletes individual comments.
- `list-copy-rich-text` copies HTML with inline PNG/JPEG screenshots and a Markdown fallback, reporting any screenshots that could not be included.
- `list-copy-screenshot` copies one comment's screenshot directly as an image from its **Copy screenshot** button and shows a status message on success or failure.
- `list-copy-markdown` copies plain Markdown with page links, stable comment numbers and done markers.
- `list-save-html` saves a dated HTML file named for the site, with embedded screenshots.
- `list-clear-site` confirms the number of comments, suggests saving HTML, then clears only that site's comments, screenshots and counter.
- `list-clear-all` asks for confirmation before clearing every comment and resetting numbering.

## How to get to it (user POV)

- In comment mode on a web page, click **Open list** to see that site's comments. Follow **All sites** to view the index, then click any site to open its list.
- On a restricted Chrome page such as `chrome://version`, click the Site Comments toolbar button to open All sites. On an inline PDF served at a site address, the toolbar opens that site’s list.

## Driving it with verify-site-comments

Preconditions:

- Start a fresh run, check `doctor` and capture the baseline diff as described in [SKILL.md](../SKILL.md).
- In the commands below, `verify` means `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs`. Replace `RUN_ID` with the literal run ID, `LIST_TAB` with the first **Open list** `newPageId`, `OTHER_LIST_TAB` with the second and `EVIDENCE_DIR` with the absolute evidence directory from `launch`.

- **Create comments on two pages.** Wait for the editor to close after each Save before switching tabs. See [Drive](../SKILL.md#drive). Storage then shows #1 on `review.html` and #2 on `another.html`.

  ```sh
  verify open --run-id RUN_ID --path /review.html --page-name review
  verify toggle --run-id RUN_ID --page review
  verify click-target --run-id RUN_ID --page review --selector '#heading' --x 32 --y 22
  verify fill --run-id RUN_ID --page review --role textbox --name 'Comment 1' --exact --value 'Tighten headline spacing'
  verify click --run-id RUN_ID --page review --role button --name Save --exact
  # Repeat inspect until the editor closes before opening the second tab.
  verify inspect --run-id RUN_ID --page review
  verify open --run-id RUN_ID --path /another.html --page-name another
  verify toggle --run-id RUN_ID --page another
  verify click-target --run-id RUN_ID --page another --selector '#heading' --x 32 --y 22
  verify fill --run-id RUN_ID --page another --role textbox --name 'Comment 2' --exact --value 'Check the second heading'
  verify click --run-id RUN_ID --page another --role button --name Save --exact
  # Repeat inspect until this editor closes before switching back to the first tab.
  verify inspect --run-id RUN_ID --page another
  ```

- **Open the list and capture both layouts.** The ARIA snapshot shows two page headings and links, #1 and #2 in their respective groups, timestamps and the export controls. At each width check that the addresses, text and controls fit. If the run includes screenshot capture, verify a visible screenshot for the note that has one.

  ```sh
  verify click --run-id RUN_ID --page review --role button --name 'Open list' --exact --wait-new-tab
  verify aria --run-id RUN_ID --page LIST_TAB --name list-grouped.aria.txt
  verify screenshot --run-id RUN_ID --page LIST_TAB --name list-desktop.png --full-page
  verify viewport --run-id RUN_ID --page LIST_TAB --width 375 --height 812
  verify screenshot --run-id RUN_ID --page LIST_TAB --name list-phone-375.png --full-page
  verify viewport --run-id RUN_ID --page LIST_TAB --width 1100 --height 750
  ```

- **Edit while the other tab adds a note.** The open editor retains its draft when #3 appears in the first page's group. After Save, storage and the list show the updated text.

  ```sh
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Edit comment 1' --exact
  verify fill --run-id RUN_ID --page LIST_TAB --role textbox --name 'Comment text' --exact --value 'Keep the heading to one line'
  verify aria --run-id RUN_ID --page LIST_TAB --name list-editing.aria.txt
  verify screenshot --run-id RUN_ID --page LIST_TAB --name list-editing.png
  verify click-target --run-id RUN_ID --page review --selector '#second' --x 32 --y 22
  verify fill --run-id RUN_ID --page review --role textbox --name 'Comment 3' --exact --value 'Check the link target'
  verify click --run-id RUN_ID --page review --role button --name Save --exact
  # Repeat inspect until the Save capture settles before switching back to the list.
  verify inspect --run-id RUN_ID --page review
  verify aria --run-id RUN_ID --page LIST_TAB --name list-live.aria.txt
  verify click --run-id RUN_ID --page LIST_TAB --role button --name Save --exact
  verify storage --run-id RUN_ID --name list-edited-storage.json
  verify compare --file EVIDENCE_DIR/list-edited-storage.json --field 'comments[0].text' --expected 'Keep the heading to one line'
  ```

- **Mark done and filter.** The accessibility snapshot shows `2 of 3 shown`, with #3 and #2 still visible and #1 hidden. Storage confirms that #1 is done.

  ```sh
  verify click --run-id RUN_ID --page LIST_TAB --role checkbox --name 'Done for comment 1' --exact
  verify click --run-id RUN_ID --page LIST_TAB --role checkbox --name 'Hide done' --exact
  verify aria --run-id RUN_ID --page LIST_TAB --name list-filtered.aria.txt
  verify storage --run-id RUN_ID --name list-filtered-storage.json
  verify compare --file EVIDENCE_DIR/list-filtered-storage.json --field 'comments[0].done' --expected true
  ```

- **Exercise each export control and capture its status.** Rich copy reports `Comments copied.` or `Copied with screenshots.`, depending on whether there are images (and reports any unavailable screenshots without claiming they were included). Per-comment **Copy screenshot** is shown only on comments that have a screenshot and reports `Screenshot for comment #<N> copied.` on success (or an error status if the screenshot is unavailable). Markdown reports `Markdown copied.`; the file action reports `HTML file prepared.`. Repeat each `aria` call as needed until its status appears before clicking the next control.

  ```sh
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Copy screenshot for comment 3' --exact
  verify aria --run-id RUN_ID --page LIST_TAB --name list-copy-screenshot.aria.txt
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Copy with screenshots' --exact
  verify aria --run-id RUN_ID --page LIST_TAB --name list-copy-rich.aria.txt
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Copy as Markdown' --exact
  verify aria --run-id RUN_ID --page LIST_TAB --name list-copy-markdown.aria.txt
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Save as HTML file' --exact
  verify aria --run-id RUN_ID --page LIST_TAB --name list-save-html.aria.txt
  ```

- **Delete one comment.** After deleting #3, storage holds #1 and #2, and only #2 is visible while Hide done stays on.

  ```sh
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Delete comment 3' --exact
  verify aria --run-id RUN_ID --page LIST_TAB --name list-deleted.aria.txt
  verify storage --run-id RUN_ID --name list-deleted-storage.json
  verify compare --file EVIDENCE_DIR/list-deleted-storage.json --field commentCount --expected 2
  verify compare --file EVIDENCE_DIR/list-deleted-storage.json --field 'siteCounters[0].nextNumber' --expected 4
  ```

- **Create a comment on another site and inspect All sites.** Use the port from `launch` with `localhost` as the second site. All sites shows localhost first with one comment, then the original host with two comments and one not done. Take a 375px screenshot and confirm each site's name, counts and time fit. Open the original site from the index, confirm its heading and **Clear this site** control, then return to All sites.

  ```sh
  verify open --run-id RUN_ID --url http://localhost:PORT/review.html --page-name other-site
  verify toggle --run-id RUN_ID --page other-site
  verify click-target --run-id RUN_ID --page other-site --selector '#heading' --x 32 --y 22
  verify fill --run-id RUN_ID --page other-site --role textbox --name 'Comment 1' --exact --value 'Separate site note'
  verify click --run-id RUN_ID --page other-site --role button --name Save --exact
  verify click --run-id RUN_ID --page other-site --role button --name 'Open list' --exact --wait-new-tab
  verify aria --run-id RUN_ID --page OTHER_LIST_TAB --name list-other-site.aria.txt
  verify click --run-id RUN_ID --page OTHER_LIST_TAB --role link --name 'All sites' --exact
  verify aria --run-id RUN_ID --page OTHER_LIST_TAB --name list-all-sites.aria.txt
  verify screenshot --run-id RUN_ID --page OTHER_LIST_TAB --name list-all-sites-desktop.png
  verify viewport --run-id RUN_ID --page OTHER_LIST_TAB --width 375 --height 812
  verify screenshot --run-id RUN_ID --page OTHER_LIST_TAB --name list-all-sites-375.png
  verify click --run-id RUN_ID --page OTHER_LIST_TAB --role link --name '127.0.0.1:PORT'
  verify aria --run-id RUN_ID --page OTHER_LIST_TAB --name list-site-from-index.aria.txt
  verify click --run-id RUN_ID --page OTHER_LIST_TAB --role link --name 'All sites' --exact
  ```

- **Cancel then clear the original site.** The confirm says two comments and recommends saving HTML first. After accepting, the All sites tab updates live and shows only localhost. The remaining comment keeps its screenshot and its site's counter. Place a fresh pin on `review` and confirm its draft is numbered 1. Save it and delete it individually. **Clear this site** now asks to restart numbering. Accept and confirm the site counter is removed again.

  ```sh
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Clear this site' --exact --confirm dismiss
  verify storage --run-id RUN_ID --name list-cancel-clear-storage.json
  verify compare --file EVIDENCE_DIR/list-cancel-clear-storage.json --field commentCount --expected 3
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Clear this site' --exact --confirm accept
  verify aria --run-id RUN_ID --page OTHER_LIST_TAB --name list-remaining-site.aria.txt
  verify storage --run-id RUN_ID --name list-clear-site-storage.json
  verify compare --file EVIDENCE_DIR/list-clear-site-storage.json --field commentCount --expected 1
  verify compare --file EVIDENCE_DIR/list-clear-site-storage.json --field 'comments[0].text' --expected 'Separate site note'
  verify compare --file EVIDENCE_DIR/list-clear-site-storage.json --field 'comments[0].hasScreenshot' --expected true
  verify compare --file EVIDENCE_DIR/list-clear-site-storage.json --field 'screenshotKeys.length' --expected 1
  verify compare --file EVIDENCE_DIR/list-clear-site-storage.json --field 'siteCounters[0].nextNumber' --expected 2
  verify click-target --run-id RUN_ID --page review --selector '#heading' --x 32 --y 22
  verify screenshot --run-id RUN_ID --page review --name list-reset-to-one.png
  verify fill --run-id RUN_ID --page review --role textbox --name 'Comment 1' --exact --value 'First comment after reset'
  verify click --run-id RUN_ID --page review --role button --name Save --exact
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Delete comment 1' --exact
  verify click --run-id RUN_ID --page LIST_TAB --role button --name 'Clear this site' --exact --confirm accept
  verify storage --run-id RUN_ID --name list-reset-counter-storage.json
  verify compare --file EVIDENCE_DIR/list-reset-counter-storage.json --field 'siteCounters[0].site' --expected 'localhost:PORT'
  ```

- **Check toolbar fallback and Clear all.** Use `open --run-id RUN_ID --restricted-page --page-name restricted` and `toggle --run-id RUN_ID --page restricted`. The dedicated flag opens only the browser-owned version page so the disposable profile can exercise blocked injection. Use `tabs` and `aria` to confirm the new tab opens on All sites. Then confirm Clear all from the existing index and check that the storage counts reset.

  ```sh
  verify click --run-id RUN_ID --page OTHER_LIST_TAB --role button --name 'Clear all' --exact --confirm accept
  verify storage --run-id RUN_ID --name list-clear-all-storage.json
  verify compare --file EVIDENCE_DIR/list-clear-all-storage.json --field commentCount --expected 0
  verify compare --file EVIDENCE_DIR/list-clear-all-storage.json --field rawKeyCount --expected 0
  verify save-console --run-id RUN_ID --name list-console.json --assert-zero
  verify git-diff --run-id RUN_ID --name post-run.diff
  verify compare --file-a EVIDENCE_DIR/pre-run.diff --file-b EVIDENCE_DIR/post-run.diff
  verify cleanup --run-id RUN_ID
  ```

- **Check clipboard data, downloads and the PDF entry point with Playwright.** Run `npm run test:e2e -- -g 'inline PDF|downloads viewable HTML|displays a real captured screenshot|converts captured WebP screenshots'`. The tests inspect both clipboard formats (including PNG conversion in rich HTML copy and `image/png` per-comment Copy screenshot writes plus failure statuses) and reopen the downloaded HTML, verifying the title, filename, screenshots and site scope.

## Gotchas

- `LIST_TAB` and `OTHER_LIST_TAB` are extension tabs. Use the fixture tabs for placing pins.
- Hide done filters the list and its exports. Clear this site includes hidden done comments. Clear all covers every site.
- A screenshot may take a moment to appear near the viewport. Scroll the card into view before capturing it. The Playwright export test seeds a real image through the screenshot store so it can run without capture.
- Clipboard compatibility with Google Docs and Gmail needs a manual paste check in those apps. Use the per-comment **Copy screenshot** button to paste a single image directly, or **Save as HTML file** to keep all screenshots together.
- Preserve screenshots and exported files only in the isolated run's evidence folder or test output. They may contain the page content.
