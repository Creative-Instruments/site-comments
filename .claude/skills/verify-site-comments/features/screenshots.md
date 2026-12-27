# Screenshots

Saving a new comment captures the visible tab, crops around the pinned element at the screen's pixel density with the pin visible and the comment box and toolbar hidden, stores the image under `site-comments:shot:<id>` in `chrome.storage.local`, and displays it as a thumbnail inside the comment editor when reopening the pin. Editing a saved comment offers **Retake screenshot** to replace the stored image, and capture failures keep the saved comment with an actionable note.

## Sub-features

- `shot-capture-on-save` captures and crops the clicked section when saving a new comment, keeping the pin visible and hiding the editor box and toolbar during capture.
- `shot-storage-record` stores the encoded WebP (or JPEG fallback) image under `site-comments:shot:<id>` and reports `hasScreenshot: true` when reading the comment.
- `shot-editor-thumbnail` loads and displays the saved thumbnail (`Screenshot for comment N`) and **Retake screenshot** button when reopening a saved pin at desktop and phone widths.
- `shot-retake` recaptures the visible section from the open editor and replaces the stored image while keeping unsaved text in the editor. Click **Save** to commit the text.
- `shot-list-display` displays the captured screenshot inside the compiled list tab opened via **Open list**.
- `shot-failure-and-scroll` preserves the comment on capture failure with an actionable note (`Scroll the pin into view, then retake.`, `Switch back to this tab, then retake.`, or `Screenshot not saved.`) and re-measures geometry at capture time if the page scrolls while waiting in the queue or during a quota retry.
- `shot-delete-cleanup` removes `site-comments:shot:<id>` when its comment is deleted.

## How to get to it (user POV)

- Turn comment mode on, click a section on a page, enter a comment, and click **Save** (captures automatically).
- Click any saved numbered pin to reopen the comment box and view its screenshot thumbnail or click **Retake screenshot**.
- Click **Open list** to see the stored screenshot alongside the comment in the compiled list.

## Driving it with verify-site-comments

Preconditions:

- Start a fresh run, check `doctor`, and capture the baseline diff as described in [SKILL.md](../SKILL.md).
- In the commands below, `verify` means `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs`. Replace `RUN_ID` with the literal run ID and `EVIDENCE_DIR` with the absolute evidence directory from `launch`.

- **Place and save a comment on the coloured block.** Save hides the draft box while capturing and closes the editor on success. Storage confirms one comment with `hasScreenshot: true` and one `site-comments:shot:<id>` key.

  ```sh
  verify open --run-id RUN_ID --path /screenshot.html --page-name shot
  verify toggle --run-id RUN_ID --page shot
  verify click-target --run-id RUN_ID --page shot --selector '#color-block' --x 180 --y 90
  verify fill --run-id RUN_ID --page shot --role textbox --name 'Comment 1' --exact --value 'Check green block alignment'
  verify screenshot --run-id RUN_ID --page shot --name shot-draft-desktop.png
  verify click --run-id RUN_ID --page shot --role button --name Save --exact
  # Repeat inspect until the editor closes before reading storage.
  verify inspect --run-id RUN_ID --page shot --name shot-saved-state.json
  verify storage --run-id RUN_ID --name shot-saved-storage.json
  verify compare --file EVIDENCE_DIR/shot-saved-storage.json --field 'comments[0].hasScreenshot' --expected true
  verify compare --file EVIDENCE_DIR/shot-saved-storage.json --field commentCount --expected 1
  verify compare --file EVIDENCE_DIR/shot-saved-storage.json --field 'screenshotKeys.length' --expected 1
  ```

- **Reopen the saved pin and verify the thumbnail at desktop and phone widths.** The ARIA snapshot shows the `Screenshot for comment 1` image and the `Retake screenshot` button, with no `Screenshot not saved.` note. Both widths render cleanly without clipping.

  ```sh
  verify click --run-id RUN_ID --page shot --role button --name 'Comment 1' --exact
  verify aria --run-id RUN_ID --page shot --name shot-editor-open.aria.txt
  verify screenshot --run-id RUN_ID --page shot --name shot-editor-desktop.png
  verify viewport --run-id RUN_ID --page shot --width 375 --height 812
  verify screenshot --run-id RUN_ID --page shot --name shot-editor-phone-375.png
  verify viewport --run-id RUN_ID --page shot --width 1100 --height 750
  ```

- **Retake the screenshot from the open editor.** Enter some temporary text, resize the viewport to 375px, then click **Retake screenshot**. Recheck the ARIA snapshot until the button is enabled again and the thumbnail is present. Capture the phone-width crop, compare the temporary editor text, and check that storage still has the original text. The Playwright test below verifies the image bytes change.

  ```sh
  verify fill --run-id RUN_ID --page shot --role textbox --name 'Comment 1' --exact --value 'Temporary retake draft'
  verify viewport --run-id RUN_ID --page shot --width 375 --height 812
  verify click --run-id RUN_ID --page shot --role button --name 'Retake screenshot' --exact
  verify aria --run-id RUN_ID --page shot --name shot-after-retake.aria.txt
  verify screenshot --run-id RUN_ID --page shot --name shot-after-retake-phone-375.png
  verify inspect --run-id RUN_ID --page shot --name shot-retake-editor.json
  verify compare --file EVIDENCE_DIR/shot-retake-editor.json --field editorValue --expected 'Temporary retake draft'
  verify storage --run-id RUN_ID --name shot-retake-storage.json
  verify compare --file EVIDENCE_DIR/shot-retake-storage.json --field 'comments[0].hasScreenshot' --expected true
  verify compare --file EVIDENCE_DIR/shot-retake-storage.json --field 'comments[0].text' --expected 'Check green block alignment'
  verify viewport --run-id RUN_ID --page shot --width 1100 --height 750
  ```

- **Confirm the captured screenshot appears in the compiled list page.** Click **Open list** with `--wait-new-tab` (replace `LIST_TAB` with the returned `newPageId`), capture the list ARIA snapshot and desktop screenshot, and confirm the list renders the captured screenshot image for comment 1.

  ```sh
  verify click --run-id RUN_ID --page shot --role button --name 'Open list' --exact --wait-new-tab
  verify aria --run-id RUN_ID --page LIST_TAB --name shot-in-list.aria.txt
  verify screenshot --run-id RUN_ID --page LIST_TAB --name shot-in-list-desktop.png --full-page
  ```

- **Delete the comment and confirm screenshot cleanup.** Deleting comment 1 removes both the comment record and its `site-comments:shot:<id>` key, with zero console errors.

  ```sh
  verify click --run-id RUN_ID --page shot --role button --name Delete --exact
  verify storage --run-id RUN_ID --name shot-deleted-storage.json
  verify compare --file EVIDENCE_DIR/shot-deleted-storage.json --field commentCount --expected 0
  verify compare --file EVIDENCE_DIR/shot-deleted-storage.json --field 'screenshotKeys.length' --expected 0
  verify save-console --run-id RUN_ID --name shot-console.json --assert-zero
  verify git-diff --run-id RUN_ID --name post-run.diff
  verify cleanup --run-id RUN_ID
  ```

- **Verify paths beyond the runner's controls.** Run `npm run test:e2e -- tests/e2e/screenshots.spec.ts`. That suite decodes the stored WebP/JPEG image to check pixel dimensions within two pixels and block colour at 1× and 2×, with a pin colour check at 1×, simulates capture failure and retake recovery, verifies retake replaces the stored image after a colour change, scrolls while waiting in the capture queue and during a quota retry delay to prove capture-time re-measurement, and checks the off-screen and inactive-tab failure messages.

## Gotchas

- Off-screen portions of a tall element cannot be captured (`chrome.tabs.captureVisibleTab` only captures the visible viewport).
- Capture is asynchronous. After Save, recheck `inspect` until the editor closes or shows a capture failure note. After Retake, recheck `aria` until the button is enabled again and check the thumbnail or failure note before reading storage.
- Capture requests are paced around Chrome's ~2 captures/second quota. Rapid saves wait briefly for a slot and re-measure geometry once the slot is granted.
- The temporary `--test` build grants `<all_urls>` host permission so headless Playwright can invoke `chrome.tabs.captureVisibleTab` without a real toolbar click; production `dist/manifest.json` has no `host_permissions` and relies on `activeTab` (checked by `npm test`; actual toolbar access is outside the headless proof).
- Keep verification evidence in the gitignored `.verify-evidence/` folder. Use fictional fixtures for screenshots you intend to publish.
