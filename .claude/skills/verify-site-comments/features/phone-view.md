# Phone view

Phone view uses Chrome’s iPhone or Android settings on the current tab. The site can send its mobile page after reload. Pins keep the screen width and selected phone preset in the editor, list, and exports.

## Sub-features

- `phone-mobile-rendering` applies the preset and reloads the site. The preset menu remembers the last choice, and the compact phone toolbar remembers whether it sits at the top or bottom.
- `phone-crop-and-label` saves the visible pin and correct crop with the toolbar and editor hidden. The editor and exports show the width and preset.
- `phone-desktop-and-draft` returns to desktop through **Desktop view** or Chrome’s **Cancel** button and keeps unsaved text open.
- `phone-navigation-and-touch` keeps phone rendering on reload and links. Tap-to-pin and scroll work without sending touchstart or touchend to the page while commenting.

## How to get to it (user POV)

- On a web page, click the extension action, choose a **Phone preset**, and click **Phone view**.
- Click **Desktop view** or the Chrome debugging bar’s **Cancel** button to exit. On a different site, click the extension action again to start commenting.

## Driving it with verify-site-comments

Preconditions:

- Start a fresh run with `launch --run-id RUN_ID --native-viewport`, run `doctor`, and capture the baseline diff. Replace `RUN_ID` and `EVIDENCE_DIR` with the values from launch. Use `verify` for the verification runner.

- **Check the entry point.** Open the loopback mobile fixture, toggle comment mode, and capture the desktop toolbar. After **Phone view** loads, ARIA shows **Mobile page from server** and **Desktop view**. The document viewport is 393 CSS px at 3×.

  ```sh
  verify open --run-id RUN_ID --path /phone.html --page-name phone
  verify toggle --run-id RUN_ID --page phone
  verify screenshot --run-id RUN_ID --page phone --name phone-toolbar-desktop.png
  verify click --run-id RUN_ID --page phone --role button --name 'Phone view' --exact
  verify aria --run-id RUN_ID --page phone --name phone-on.aria.txt
  verify inspect --run-id RUN_ID --page phone --name phone-on.json
  verify compare --file EVIDENCE_DIR/phone-on.json --field documentViewport.width --expected 393
  verify compare --file EVIDENCE_DIR/phone-on.json --field documentViewport.dpr --expected 3
  ```

- **Save a phone comment and check the label.** Click the green block below the toolbar, type the note, and capture the draft before saving. Inspect again if the screenshot is still pending. Open the list and check the width label and image in ARIA.

  ```sh
  verify click-target --run-id RUN_ID --page phone --selector '#target' --x 155 --y 110 --tap
  verify fill --run-id RUN_ID --page phone --role textbox --name 'Comment 1' --exact --value 'Review the mobile color block'
  verify screenshot --run-id RUN_ID --page phone --name phone-draft.png --phone-viewport
  verify click --run-id RUN_ID --page phone --role button --name Save --exact --tap
  verify storage --run-id RUN_ID --name phone-saved.json
  verify compare --file EVIDENCE_DIR/phone-saved.json --field 'comments[0].viewportWidth' --expected 393
  verify compare --file EVIDENCE_DIR/phone-saved.json --field 'comments[0].phonePreset' --expected iphone
  verify compare --file EVIDENCE_DIR/phone-saved.json --field 'comments[0].hasScreenshot' --expected true
  verify click --run-id RUN_ID --page phone --role button --name 'Open list' --exact --wait-new-tab --tap
  verify aria --run-id RUN_ID --page LIST_TAB --name phone-list.aria.txt
  ```

- **Check draft-safe exit.** Reopen the pin, enter temporary text, click **Desktop view**, and verify the text and reload notice in the same page. Capture the result, check console errors, and clean up.

  ```sh
  verify click --run-id RUN_ID --page phone --role button --name 'Comment 1' --exact --tap
  verify fill --run-id RUN_ID --page phone --role textbox --name 'Comment 1' --exact --value 'Keep this draft'
  verify click --run-id RUN_ID --page phone --role button --name 'Desktop view' --exact --tap
  verify inspect --run-id RUN_ID --page phone --name phone-return-draft.json
  verify compare --file EVIDENCE_DIR/phone-return-draft.json --field editorValue --expected 'Keep this draft'
  verify aria --run-id RUN_ID --page phone --name phone-return-draft.aria.txt
  verify save-console --run-id RUN_ID --name phone-console.json --assert-zero
  verify git-diff --run-id RUN_ID --name post-run.diff
  verify cleanup --run-id RUN_ID
  ```

- **Verify pixels, exports, delayed reloads, window moves, worker recovery, canceled reloads, toolbar position, scroll, and tab close.** Run `npm run test:e2e -- phone-view.spec.ts` under the shared test lock. This uses a native Chromium viewport and real debugger attachment, including touch input and a check of the stored screenshot pixels. If the runner cannot click the preview while emulated, use this suite for those checks and report the runner limitation.

## Gotchas

- Use `documentViewport` in `inspect` for phone dimensions. The runner’s configured viewport remains available under `viewport`.
- Real Chrome shows a profile-wide debugging bar. Test **Cancel** in a headed disposable profile.
- While Phone view is attached, use `screenshot --phone-viewport` for evidence. The usual Playwright screenshot can reset Chrome’s device metrics.
