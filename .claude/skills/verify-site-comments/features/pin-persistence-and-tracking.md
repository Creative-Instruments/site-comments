# Pins coming back and following the page

Saved pins return when their original spots are visible. They follow scrolling, viewport resizes, and matching re-renders, and hide while their anchors are missing or a different view occupies the same space.

## Sub-features

- `persist-reload` restores pins at their saved positions when reloading a page and turning comment mode back on (and matches URLs ignoring `#hash` fragments).
- `track-live-text-change` keeps a pin attached when its live element changes its label.
- `track-hidden-element` hides a pin when its anchored container (such as an in-page tab) is hidden and restores it at the exact position when shown again.
- `track-scroll-and-resize` moves pins smoothly with mouse-wheel scroll and viewport resize (including phone width `375px`).
- `track-removed-anchor` hides the pin when the anchored element is removed from the DOM.
- `track-rerender-reattach` re-attaches a pin when the host page replaces the element with a matching element at the same selector (same tag and text), moving with the replacement.
- `track-sibling-mismatch` hides the pin when a different sibling takes over the saved selector.
- `track-hash-views` keeps each view's pins with that view, even when the new view renders the same control in the same place.
- `track-refilled-container` hides a pin placed on a panel container when the panel switches to other content and shows it when the original content returns.
- `track-open-editor` keeps an unfinished comment visible with a note when its spot leaves the current view.
- `extension-reload-cleanup` removes the stale overlay and restores normal page clicks when the extension reloads while comment mode is open.

## How to get to it (user POV)

- Place a pin on a page, reload the tab (or revisit the same URL with a `#fragment`), and click the **Site Comments** toolbar icon to see pins return.
- Scroll the page, resize the browser window, switch in-page tabs (or watch a dynamic SPA update), and observe pins hiding, reappearing, or following their anchored elements.
- Reload the extension from `chrome://extensions` while comment mode is open on a tab, and confirm the overlay disappears and normal clicks work again.

## Driving it with verify-site-comments

Preconditions:

- A fresh verification run is launched and `doctor` reports `"status": "HEALTHY"`. Replace `RUN_ID` and `<evidenceDir>` below with the literal values printed by `launch`.
- Note on `host-mutation`: those commands simulate the external host website mutating its own DOM while comment mode is active (never modifying extension internals).

- **Place pins on `#heading` and `#inside` and record baseline coordinates.** Open `/review.html`, toggle comment mode on, save Comment 1 on `#heading` (`Heading pin`) and Comment 2 on `#inside` (`Inside tab`), and save the baseline state. Let each Save settle before the next action as described in [Drive](../SKILL.md#drive). Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id RUN_ID --path /review.html --page-name review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#heading" --x 32 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 1" --exact --value "Heading pin"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#inside" --x 32 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 2" --exact --value "Inside tab"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-baseline.json`
  Record `pins[0].box.centerX` / `centerY` (Comment 1) and `pins[1].box.centerX` / `centerY` (Comment 2).
- **Reload and return with a URL fragment.** Reload `/review.html`, confirm `toolbarVisible: false`, navigate with a `#section` hash, then toggle comment mode back on. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs reload --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id RUN_ID --path "/review.html#section" --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-reloaded.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name track-restored-desktop.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs storage --run-id RUN_ID --name track-restored-storage.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-restored-storage.json --field commentCount --expected 2`
  Both pins return (`pinCount: 2`) at their baseline coordinates.
- **Update a live anchor.** While comment mode is active, change the text and position of the same heading. Confirm Comment 1 stays visible and its `box.centerX` moves `+120`.
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs host-mutation --run-id RUN_ID --page review --action rename-heading`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-live-text-changed.json`
- **Hidden and shown in-page tab (`#inside`).** Click **Use the page**, then click the fixture's Hide tab button. Confirm Comment 2 is hidden (`pins[1].visible: false`), capture evidence, then show `#part` again and confirm Comment 2 reappears at its saved coordinates. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Use the page" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#hide-tab"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-hidden.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-hidden.json --field "pins[1].visible" --expected "false"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name track-hidden-desktop.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#show-tab"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-shown.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-shown.json --field "pins[1].visible" --expected "true"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Back to commenting" --exact`
- **Follow scroll, viewport resize (including 375px phone width), and removed anchor.** Scroll down with a real mouse wheel, resize to phone width `375x812` and capture visual proof, resize back to `1100x750`, and remove `#inside`. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs scroll --run-id RUN_ID --page review --dx 0 --dy 100`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-scrolled.json` (confirm `scroll.y > 0` and Comment 2 `centerY` moved up by `scroll.y`)
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id RUN_ID --page review --width 375 --height 812`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-phone.json` (confirm the visible Comment 2 moves horizontally with the narrower anchor)
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name track-phone-375.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id RUN_ID --page review --width 1100 --height 750`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs scroll --run-id RUN_ID --page review --dx 0 --dy -100`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs host-mutation --run-id RUN_ID --page review --action remove-inside`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-removed.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-removed.json --field "pins[1].visible" --expected false`
- **Matching re-render and sibling replacement.** Reload `/review.html` cleanly, toggle on, and replace `#heading` with a matching shifted clone. Comment 1 moves by `+120px`. Then add `#siblings`, pin item 2 (`Target`), and remove it. Comment 3 hides when item 3 (`Third`) takes over its selector.
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id RUN_ID --path /review.html --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs reload --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-before-replace.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs host-mutation --run-id RUN_ID --page review --action replace-heading`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-after-replace.json` (Comment 1 `centerX` increased by `120`)
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs host-mutation --run-id RUN_ID --page review --action add-siblings`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#siblings > li:nth-of-type(2)" --x 20 --y 20`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page review --role textbox --name "Comment 3" --exact --value "Second sibling"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page review --role button --name "Save" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-sibling-before.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs host-mutation --run-id RUN_ID --page review --action remove-second-sibling`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-sibling-after.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-sibling-after.json --field "pins[2].visible" --expected false`
- **Switch hash-routed views with an identical control.** Open the view switch fixture at `#tab1`, activate comment mode, and save Comment 4 on the **I don’t know** button in view A. Switch to `#tab2` and check that the pin is hidden, including after reopening comment mode on view B. Return to A and check that the pin returns.
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id RUN_ID --path "/view-switch.html?variant=hash&identical-control#tab1" --page-name views`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page views`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page views --selector "#repeat-target" --x 32 --y 22`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id RUN_ID --page views --role textbox --name "Comment 4" --exact --value "View A pin"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page views --role button --name "Save" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page views --role button --name "Use the page" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page views --role button --name "Show view B" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page views --name track-hash-b.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-hash-b.json --field "pins[0].visible" --expected false`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page views --role button --name "Done" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id RUN_ID --page views`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page views --name track-hash-b-reopened.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-hash-b-reopened.json --field "pins[0].visible" --expected false`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page views --role button --name "Use the page" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id RUN_ID --page views --role button --name "Show view A" --exact`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page views --name track-hash-a-returned.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-hash-a-returned.json --field "pins[0].visible" --expected true`
- **Switch a refilled panel with an open editor.** Open `/view-switch.html?variant=replace` in a new tab named `container`. Enable comment mode and place Comment 5 in the bottom padding of `#views` with `click-target --page container --selector "#views" --x 32 --y 190`. Fill the draft, then click **Use the page** and **Show view B**. Check that the draft marker is hidden and the editor shows its text and the note. Click **Show view A**, then save the draft and capture its visible pin. Switch back to B with **Use the page**, and verify the saved pin hides even though the panel container is still there.
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page container --name track-container-b.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-container-b.json --field "pins[0].visible" --expected false`
- **Extension reload cleanup.** Open a draft on `#heading` away from the saved pin, trigger extension reload, confirm the old overlay detaches automatically, and verify clicking `#second` now navigates to `/another.html`. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#heading" --x 100 --y 40`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name track-reload-draft.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs reload-extension --run-id RUN_ID --page review`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id RUN_ID --page review --name track-after-ext-reload.json`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file <evidenceDir>/track-after-ext-reload.json --field "overlayPresent" --expected "false"`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name track-after-ext-reload.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id RUN_ID --page review --selector "#second" --x 32 --y 22` (output `url` now ends in `/another.html`)
- **Proof and console check.** Capture final ARIA, desktop screenshot, and assert zero browser console errors. Run:
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs aria --run-id RUN_ID --page review --name track-final.aria.txt`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id RUN_ID --page review --name track-final-desktop.png`
  - `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs save-console --run-id RUN_ID --name track-console.json --assert-zero`

## Gotchas

- Pins do **not** appear automatically on page load because Site Comments uses `activeTab` (no background host permission on arbitrary sites). The user must toggle comment mode on again after a reload.
- Use **Use the page** or Option-click to operate the fixture controls while pins stay on the page. Use `host-mutation` to simulate DOM changes the site makes on its own.
- After `reload-extension`, the content script detects the invalidated extension context on its 1-second check interval (or on the next user event); `reload-extension` waits up to 3 seconds for `[data-site-comments]` to detach. Run `reload-extension` last in a session because Chromium may leave the MV3 service worker dormant after a reload until the extension is invoked again.
- Pins positioned outside the current viewport (above/below scroll or clipped by an `overflow` container) are intentionally hidden (`visible: false`) until scrolled back into view.
