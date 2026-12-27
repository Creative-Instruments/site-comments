# Placing a pin

Placing a pin lets a user click any spot on a page in comment mode, draft a comment in the numbered editor box, validate or cancel drafts, and save a numbered pin whose per-site count advances across that site’s pages and concurrent tabs.

## Sub-features

- `place-draft-open` opens a dashed draft pin and focused `Comment N` editor when clicking a page element.
- `place-empty-validation` blocks blank comments. An empty field shows Chromium's required-field prompt. Spaces alone show `Enter a comment before saving.`.
- `place-cancel-escape` discards an unfinished draft when pressing `Escape`.
- `place-cancel-button` discards an unfinished draft when clicking `Cancel`.
- `place-save` saves a new pin, renders the solid numbered pin button, and persists the comment and next counter in `chrome.storage.local`.
- `place-site-numbering` continues one count across pages on the same host and port, and starts again at 1 on a different site.
- `place-concurrent-save` assigns distinct sequential numbers when two tabs submit simultaneously.

## How to get to it (user POV)

- Turn comment mode on for a page. If the bar says **Using the page**, choose **Back to commenting**. Click a spot on the page, type a comment into the box, and choose **Save** (or press **Cancel** / **Escape** to discard).
- Open a second page in another tab, turn comment mode on there, click a spot, type a comment, and choose **Save** to see the site’s count continue across pages. Open a page on a different site to see its own count start at 1.

## Driving it with verify-site-comments

Preconditions:

- A fresh verification run is launched (empty `chrome.storage.local`) and `doctor` reports `"status": "HEALTHY"`. Replace `RUN_ID` and `<evidenceDir>` below with the literal values printed by `launch`.

- **Open `/review.html` and turn comment mode on.** Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id RUN_ID --path /review.html --page-name review` and `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page review`. Output shows `toolbarVisible: true` and `pinCount: 0`.
- **Cancel draft with Escape.** Click `#heading`, enter draft text, capture the open-editor action state, and press `Escape`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#heading" --x 32 --y 22`, `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "Discard via Escape"`, `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name place-draft-open-desktop.png`, and `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs press --run-id RUN_ID --page review --key "Escape"`. Output shows `editorVisible: false`, `draftPinVisible: false`, and `pinCount: 0`.
- **Cancel draft with Cancel button.** Click `#heading`, enter text, and click `Cancel`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#heading" --x 32 --y 22`, `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "Discard via Cancel"`, and `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Cancel" --exact`. Output shows `editorVisible: false` and `pinCount: 0`.
- **Reject blank comment.** Click `#heading`, fill spaces only, and click `Save`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#heading" --x 32 --y 22`, `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "   "`, and `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`. Output shows `editorVisible: true`, `editorError: "Enter a comment before saving."`, and `pinCount: 0`.
- **Save Comment 1 and Comment 2 on `/review.html`.** Fill the still-open box with `Change heading` and click `Save`, then click `#second`, fill `Check link`, and click `Save`. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "Change heading"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#second" --x 32 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 2" --exact --value "Check link"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`
  After both captures settle as described in [Drive](../SKILL.md#drive), output shows `pinCount: 2` with pins `Comment 1` and `Comment 2` both `visible: true`, and `url` unchanged at `/review.html`.
- **Save Comment 3 on `/another.html` (same site).** Open a second tab, turn comment mode on, and place a pin on `#heading`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id RUN_ID --path /another.html --page-name another`, `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page another`, `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page another --selector "#heading" --x 32 --y 22`, `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page another --role textbox --name "Comment 3" --exact --value "Second page note"`, and `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page another --role button --name "Save" --exact`. Output shows `pins[0].number: 3` and `pins[0].label: "Comment 3"`.
- **Concurrent saves from two tabs.** Draft one comment on `review` (`#inside`) and one on `another` (`#heading`, offset `100, 22`) before saving either, then submit both simultaneously. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#inside" --x 32 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 4" --exact --value "Concurrent A"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page another --selector "#heading" --x 100 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page another --role textbox --name "Comment 4" --exact --value "Concurrent B"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-concurrent --run-id RUN_ID --pages review,another --role button --name "Save" --exact`
  Output shows the two tabs receive distinct saved pin numbers (`4` and `5`, in whichever queue order resolved first).
- **Capture visual, ARIA, storage, and console proof.** Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs aria --run-id RUN_ID --page review --name place-review.aria.txt`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name place-review-desktop.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id RUN_ID --page review --width 375 --height 812`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name place-review-phone-375.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id RUN_ID --page review --width 1100 --height 750`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs storage --run-id RUN_ID --name place-storage.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/place-storage.json --field "commentCount" --expected "5"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/place-storage.json --field "siteCounters[0].nextNumber" --expected "6"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/place-storage.json --field "comments[0].text" --expected "Change heading"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs save-console --run-id RUN_ID --name place-console.json --assert-zero`
  All three `compare` calls print `MATCH` and `save-console` exits `0` with `errorCount: 0`.
- **Start at Comment 1 on a second site.** Use the port from `launch` in `open --run-id RUN_ID --url http://localhost:PORT/review.html --page-name other-site`. The first fixture uses `127.0.0.1`, so `localhost` is a separate site. Run the same `toggle` and `click-target` actions on `other-site`. Capture and inspect the editor labeled `Comment 1`, fill it with `Separate site note`, and click `Save`. Use `storage --run-id RUN_ID --name place-two-sites.json`, then compare `siteCounters[0].nextNumber` to `6` and `siteCounters[1].nextNumber` to `2`. Capture a screenshot of the saved pin and run `save-console --run-id RUN_ID --name place-two-sites-console.json --assert-zero`.

## Gotchas

- Wait for capture to settle after each new Save before switching tabs or opening another draft. For concurrent saves, check the numbers and stored comments. If a tab shows a capture failure, close its editor with **Cancel** after checking that the pin was saved. See [Drive](../SKILL.md#drive).

- Always pass `--exact` when locating `Comment 1` (textbox or pin button). Without `--exact`, `"Comment 1"` also matches `"Comment 10"`, `"Comment 11"`, etc.
- Use whitespace (`"   "`), not an empty string (`""`), when verifying the custom inline alert `Enter a comment before saving.`: the textarea has HTML5 `required`, so an empty `""` triggers Chrome's native tooltip before the JS submit handler runs (leaving `editorError: ""`).
- Comment text is trimmed on save (`"  text  "` stores as `"text"`). Assert the trimmed value in storage and when reopening the editor.
- On a new draft, the `Delete` button is hidden (`deleteButtonVisible: false`); it appears only when editing an already-saved pin.
- While an editor is already open on a tab, clicking elsewhere on the page does not open a second draft until the current draft is saved or cancelled.
- The [comment mode recipe](comment-mode.md) verifies that a draft survives switching to **Use the page** and back, and that an Option-click on a page control skips pin placement for that click.
- Clicking a page element requires real mouse input (`click-target`); keyboard-only pin placement is intentionally out of v1 scope.
