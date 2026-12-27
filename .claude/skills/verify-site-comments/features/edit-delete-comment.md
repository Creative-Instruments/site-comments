# Editing and deleting a comment

Clicking an existing numbered pin reopens its comment box with the saved text and a `Delete` button so the user can revise or remove the comment, while preserving the site's counter when deleting individual comments.

## Sub-features

- `edit-open` opens the editor for a saved pin with its current text prefilled and the `Delete` button visible.
- `edit-save` persists revised comment text in `chrome.storage.local` and retains the updated text after turning comment mode off and back on.
- `edit-empty-validation` prevents saving an edited comment cleared to whitespace and shows `Enter a comment before saving.`.
- `delete-comment` deletes the pin from the page and removes its record from `chrome.storage.local`.
- `delete-preserves-counter` keeps the site's counter advancing after a delete so the next pin takes the next available number for the site. Confirmed **Clear this site** or **Clear all** resets the affected counters.

## How to get to it (user POV)

- While the Site Comments bar is visible, click any numbered pin button (for example, `1`) on the page.
- Edit the text in the box and choose **Save** to update, or choose **Delete** to remove the comment permanently.

## Driving it with verify-site-comments

Preconditions:

- A fresh verification run is launched (empty `chrome.storage.local`) and `doctor` reports `"status": "HEALTHY"`. Replace `RUN_ID` and `<evidenceDir>` below with the literal values printed by `launch`.

- **Seed Comment 1 via the real user flow.** Open `/review.html`, toggle comment mode on, click `#heading`, fill `Original`, and click `Save`. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id RUN_ID --path /review.html --page-name review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#heading" --x 32 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "Original"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`
  Wait for capture to settle as described in [Drive](../SKILL.md#drive). Then check `pinCount: 1` and `pins[0].label: "Comment 1"` with `inspect`.
- **Reopen Comment 1 and capture edit-open state.** Click pin `Comment 1`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Comment 1" --exact`. Output shows `editorVisible: true`, `editorValue: "Original"`, and `deleteButtonVisible: true`. Capture the open edit box at desktop and phone width:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name edit-open-desktop.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id RUN_ID --page review --width 375 --height 812`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name edit-open-phone-375.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id RUN_ID --page review --width 1100 --height 750`
- **Reject blank edit.** Replace the text with whitespace (`"   "`) and click `Save`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "   "` and `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`. Output shows `editorVisible: true` and `editorError: "Enter a comment before saving."`.
- **Save revised text.** Fill `Revised` and click `Save`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "Revised"` and `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`. Output shows `editorVisible: false` and `pinCount: 1`.
- **Confirm edit persists across mode off/on and in storage.** Click `Done`, toggle comment mode back on, reopen pin `Comment 1`, and inspect storage. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Done" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Comment 1" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs storage --run-id RUN_ID --name edit-saved-storage.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/edit-saved-storage.json --field "comments[0].text" --expected "Revised"`
  The reopened editor shows `editorValue: "Revised"` and `compare` prints `MATCH`.
- **Delete Comment 1.** With Comment 1's editor still open, click `Delete`. Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Delete" --exact`. Output shows `editorVisible: false` and `pinCount: 0`.
- **Verify deleted record is gone and counter stays at 2.** Save storage right after delete, then place a new pin and verify it gets number `2`. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs storage --run-id RUN_ID --name delete-after-storage.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/delete-after-storage.json --field "commentCount" --expected "0"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/delete-after-storage.json --field "screenshotKeys.length" --expected "0"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/delete-after-storage.json --field "siteCounters[0].nextNumber" --expected "2"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#heading" --x 32 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 2" --exact --value "Keep next number"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`
  Output shows `pinCount: 1` and `pins[0].number: 2`.
- **Proof and console check.** Capture final ARIA, screenshot, storage, and console check. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs aria --run-id RUN_ID --page review --name edit-delete-final.aria.txt`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name edit-delete-final-desktop.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs storage --run-id RUN_ID --name edit-delete-final-storage.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/edit-delete-final-storage.json --field "comments[0].number" --expected "2"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/edit-delete-final-storage.json --field "siteCounters[0].nextNumber" --expected "3"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs save-console --run-id RUN_ID --name edit-delete-console.json --assert-zero`
  All `compare` checks print `MATCH` and `save-console` exits `0`.

## Gotchas

- Let the first Save finish capturing before reopening the new pin. See [Drive](../SKILL.md#drive).

- Use whitespace (`"   "`), not an empty string (`""`), when verifying the custom inline alert `Enter a comment before saving.`: the textarea has HTML5 `required`, so an empty `""` triggers Chrome's native tooltip before the JS submit handler runs (leaving `editorError: ""`).
- Background behavior (not a required extra step above): closing the editor with `Escape` or `Cancel` while editing a saved pin discards unsaved edits and restores focus to that pin button without modifying storage.
- Deleting a comment immediately removes both the comment key and any associated screenshot key (`site-comments:shot:<id>`); there is no confirmation modal in v1.
- A site's counter resets on **Clear this site** or **Clear all**. Deleting individual comments leaves the counter advancing.
