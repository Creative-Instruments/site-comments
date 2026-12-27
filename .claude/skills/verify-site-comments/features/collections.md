# Collections

Collections gather comments and screenshots from different sites into one named, sequentially numbered list. The active collection is shared across tabs from the comment-mode toolbar, and each collection has its own list and export controls while its comments remain visible on their pages and site lists.

## Sub-features

- `collections-toolbar-create` creates a named collection from the comment-mode toolbar (`New collection…`) and activates it across all tabs.
- `collections-cross-site-numbering` numbers comments saved under an active collection `1, 2, 3…` across different sites without changing per-site counters.
- `collections-open-list` opens `list.html?collection=<id>` from **Open list** while a collection is active, and returns to opening the current site's list after switching back to **No collection**.
- `collections-list-and-exports` shows a collection's comments grouped by site and page with screenshots, Done/Hide done filtering, Edit, Delete, per-comment **Copy screenshot**, **Copy with screenshots**, **Copy as Markdown**, and **Save as HTML file**.
- `collections-site-list-label` keeps collection comments visible on their page and in their site's list with a collection label linking to the collection list.
- `collections-all-sites-manage` shows a **Collections** section above the site list on **All sites** with each collection's count, link, inline **Rename**, and confirmed **Delete** that removes the collection, its comments, and their screenshots.

## How to get to it (user POV)

- In comment mode on any web page, use the **Collection** menu in the top bar to pick **New collection…**, switch to an existing collection, or return to **No collection**.
- Click **Open list** while a collection is active to open that collection's list directly.
- Open **All sites** (`list.html`) to see the **Collections** section above the site list, open any collection, rename it, or delete it.
- On a site's list (`list.html?site=...`), click a comment's collection label to jump to its collection list.

## Driving it with verify-site-comments

Preconditions:

- Start a fresh run, check `doctor` and capture the baseline diff as described in [SKILL.md](../SKILL.md).
- In the commands below, `verify` means `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs`. Replace `RUN_ID` with the literal run ID, `PORT` with the fixture port from `launch`, `COL_LIST_TAB` with the first **Open list** `newPageId`, `SITE_LIST_TAB` with the second, and `EVIDENCE_DIR` with the absolute evidence directory from `launch`.

- **Create a collection from the toolbar and capture both layouts.** Opening comment mode on `127.0.0.1:PORT/review.html` shows `Collection` set to `No collection`. Picking `New collection…`, filling `Design inspo`, and clicking **Create** activates the collection and keeps the toolbar clean at desktop and 375px phone widths.

  ```sh
  verify open --run-id RUN_ID --path /review.html --page-name site-a
  verify toggle --run-id RUN_ID --page site-a
  verify select --run-id RUN_ID --page site-a --role combobox --name Collection --exact --label 'New collection…'
  verify fill --run-id RUN_ID --page site-a --role textbox --name 'New collection name' --exact --value 'Design inspo'
  verify screenshot --run-id RUN_ID --page site-a --name collections-new-form.png
  verify click --run-id RUN_ID --page site-a --role button --name Create --exact
  verify inspect --run-id RUN_ID --page site-a --name collections-active-a.json
  verify compare --file EVIDENCE_DIR/collections-active-a.json --field activeCollection --expected 'Design inspo'
  verify viewport --run-id RUN_ID --page site-a --width 375 --height 812
  verify screenshot --run-id RUN_ID --page site-a --name collections-toolbar-375.png
  verify viewport --run-id RUN_ID --page site-a --width 1100 --height 750
  ```

- **Pin comments across two sites and check numbering.** Add `#1` on `127.0.0.1:PORT`, then open `localhost:PORT` and verify the toolbar already shows `Design inspo` active and numbers the next pin `#2`. Wait for each Save capture to close the editor before switching tabs.

  ```sh
  verify click-target --run-id RUN_ID --page site-a --selector '#heading' --x 32 --y 22
  verify fill --run-id RUN_ID --page site-a --role textbox --name 'Comment 1 · Design inspo' --exact --value 'Hero type on site A'
  verify click --run-id RUN_ID --page site-a --role button --name Save --exact
  verify inspect --run-id RUN_ID --page site-a
  verify open --run-id RUN_ID --url http://localhost:PORT/review.html --page-name site-b
  verify toggle --run-id RUN_ID --page site-b
  verify inspect --run-id RUN_ID --page site-b --name collections-active-b.json
  verify compare --file EVIDENCE_DIR/collections-active-b.json --field activeCollection --expected 'Design inspo'
  verify click-target --run-id RUN_ID --page site-b --selector '#heading' --x 32 --y 22
  verify fill --run-id RUN_ID --page site-b --role textbox --name 'Comment 2 · Design inspo' --exact --value 'Card spacing on site B'
  verify click --run-id RUN_ID --page site-b --role button --name Save --exact
  verify inspect --run-id RUN_ID --page site-b
  verify storage --run-id RUN_ID --name collections-two-sites-storage.json
  verify compare --file EVIDENCE_DIR/collections-two-sites-storage.json --field commentCount --expected 2
  verify compare --file EVIDENCE_DIR/collections-two-sites-storage.json --field 'collectionCounters[0].nextNumber' --expected 3
  ```

- **Open the collection list and verify grouping, layout, and exports.** Clicking **Open list** while `Design inspo` is active opens `list.html?collection=...`. The list shows both `127.0.0.1:PORT` and `localhost:PORT` headings, `#1` and `#2` with screenshots, and exports succeed cleanly.

  ```sh
  verify click --run-id RUN_ID --page site-b --role button --name 'Open list' --exact --wait-new-tab
  verify aria --run-id RUN_ID --page COL_LIST_TAB --name collections-list.aria.txt
  verify screenshot --run-id RUN_ID --page COL_LIST_TAB --name collections-list-desktop.png --full-page
  verify viewport --run-id RUN_ID --page COL_LIST_TAB --width 375 --height 812
  verify screenshot --run-id RUN_ID --page COL_LIST_TAB --name collections-list-375.png --full-page
  verify viewport --run-id RUN_ID --page COL_LIST_TAB --width 1100 --height 750
  verify click --run-id RUN_ID --page COL_LIST_TAB --role button --name 'Copy as Markdown' --exact
  verify aria --run-id RUN_ID --page COL_LIST_TAB --name collections-copy-md.aria.txt
  verify click --run-id RUN_ID --page COL_LIST_TAB --role button --name 'Copy with screenshots' --exact
  verify aria --run-id RUN_ID --page COL_LIST_TAB --name collections-copy-rich.aria.txt
  verify click --run-id RUN_ID --page COL_LIST_TAB --role button --name 'Save as HTML file' --exact
  verify aria --run-id RUN_ID --page COL_LIST_TAB --name collections-save-html.aria.txt
  ```

- **Switch back to No collection, verify site numbering and site-list label.** Switching `Collection` to `No collection` updates every tab; a new pin on `site-a` gets site number `#1`, and **Open list** opens `site-a`'s site list showing both its standalone comment and its collection comment with the `Design inspo` label.

  ```sh
  verify select --run-id RUN_ID --page site-a --role combobox --name Collection --exact --label 'No collection'
  verify click-target --run-id RUN_ID --page site-a --selector '#second' --x 32 --y 22
  verify fill --run-id RUN_ID --page site-a --role textbox --name 'Comment 1' --exact --value 'Standalone site note'
  verify click --run-id RUN_ID --page site-a --role button --name Save --exact
  verify inspect --run-id RUN_ID --page site-a
  verify click --run-id RUN_ID --page site-a --role button --name 'Open list' --exact --wait-new-tab
  verify aria --run-id RUN_ID --page SITE_LIST_TAB --name collections-site-list.aria.txt
  ```

- **Manage collections on All sites: rename, cancel delete, then confirm delete.** Open **All sites**, check that **Collections** appears above **Sites** at desktop and 375px widths, rename `Design inspo` to `UI references`, dismiss the first delete confirmation, then accept the second. Confirm storage keeps only the standalone site comment and its screenshot.

  ```sh
  verify click --run-id RUN_ID --page SITE_LIST_TAB --role link --name 'All sites' --exact
  verify aria --run-id RUN_ID --page SITE_LIST_TAB --name collections-all-sites.aria.txt
  verify screenshot --run-id RUN_ID --page SITE_LIST_TAB --name collections-all-sites-desktop.png
  verify viewport --run-id RUN_ID --page SITE_LIST_TAB --width 375 --height 812
  verify screenshot --run-id RUN_ID --page SITE_LIST_TAB --name collections-all-sites-375.png
  verify viewport --run-id RUN_ID --page SITE_LIST_TAB --width 1100 --height 750
  verify click --run-id RUN_ID --page SITE_LIST_TAB --role button --name 'Rename Design inspo' --exact
  verify fill --run-id RUN_ID --page SITE_LIST_TAB --role textbox --name 'Collection name' --exact --value 'UI references'
  verify click --run-id RUN_ID --page SITE_LIST_TAB --role button --name Save --exact
  verify aria --run-id RUN_ID --page SITE_LIST_TAB --name collections-renamed.aria.txt
  verify click --run-id RUN_ID --page SITE_LIST_TAB --role button --name 'Delete UI references' --exact --confirm dismiss
  verify click --run-id RUN_ID --page SITE_LIST_TAB --role button --name 'Delete UI references' --exact --confirm accept
  verify storage --run-id RUN_ID --name collections-after-delete-storage.json
  verify compare --file EVIDENCE_DIR/collections-after-delete-storage.json --field commentCount --expected 1
  verify compare --file EVIDENCE_DIR/collections-after-delete-storage.json --field 'collections.length' --expected 0
  verify compare --file EVIDENCE_DIR/collections-after-delete-storage.json --field 'screenshotKeys.length' --expected 1
  verify save-console --run-id RUN_ID --name collections-console.json --assert-zero
  verify git-diff --run-id RUN_ID --name post-run.diff
  verify compare --file-a EVIDENCE_DIR/pre-run.diff --file-b EVIDENCE_DIR/post-run.diff
  verify cleanup --run-id RUN_ID
  ```

- **Check clipboard contents and downloaded HTML with Playwright.** Run `npm run test:e2e -- -g 'collects numbered comments across sites'`.

## Gotchas

- `127.0.0.1:PORT` and `localhost:PORT` count as two distinct sites against the same fixture server, so you can verify cross-site collection grouping without starting a second server.
- Because a page can hold both a collection pin `#1` and a standalone site pin `#1`, switch back to **No collection** only after verifying the collection pins, or use the list view when editing a specific comment.
- Deleting a collection removes all of its comments and screenshots across every site, while leaving non-collection comments and other collections untouched.
