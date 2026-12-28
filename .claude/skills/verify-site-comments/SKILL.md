---
name: verify-site-comments
description: "Verify the Site Comments Chrome Manifest V3 extension end to end in an isolated Chromium profile with Playwright. Use when proving comment mode, pin placement, editing/deleting, pin persistence and page tracking, screenshots, or the comment list and exports against real HTML pages with captured screenshots, ARIA snapshots, storage records, and console checks."
---

# Verify Site Comments

Drive the real Site Comments Chrome extension (Manifest V3) in a disposable Chromium profile against local loopback HTML pages, verify visible UI and `chrome.storage.local` side effects, and save surviving proof artifacts under `.verify-evidence/site-comments/<run-id>/`.

Read [features/README.md](features/README.md) for the maintained feature map before verifying features.

## Surface, isolation, and spend boundaries

- **Primary surface:** Chrome Manifest V3 extension loaded unpacked in Chromium (`minimum_chrome_version: 130`):
  - Toolbar action (`Toggle Site Comments`) toggles comment mode on the active tab.
  - Comment-mode Shadow DOM overlay (`[data-site-comments]`): top toolbar (`role="toolbar"`, name `"Site Comments"`), crosshair cursor, numbered pin buttons (`role="button"`, name `"Comment N"`, or `"Comment N · <collection>"` for a collection comment), draft pin, and comment editor form (`label`, `textarea`, `Delete`, `Cancel`, `Save`).
  - Extension list tab (`chrome-extension://<id>/list.html`), opened from the toolbar's `Open list` button.
- **Test-mode build vs. production build:** `launch` runs `node scripts/build.mjs --test <run-dir>/dist` into the per-run scratch folder. That test build adds `<all_urls>` `host_permissions` (required by `captureVisibleTab` without a real toolbar click), exposes `toggleCommentModeForTest` and capture test hooks from `tests/e2e/toolbar-test.ts`, and opens the Shadow DOM root so ARIA locators can inspect it. It never writes to `<repo-root>/dist`.
- **Never touch:**
  - Your regular Chrome profile.
  - The repository's production `dist/` directory.
  - Chromium processes or folders from other verification runs.
- **Spend and outbound traffic:** Site Comments has no accounts, paid APIs, or servers. Everything stays local to the browser. By default, `open --url` accepts only loopback addresses. The list-and-export recipe uses `open --restricted-page` to drive toolbar fallback on Chrome's built-in version page. Only pass `--allow-external` to `launch` if the user explicitly asks to verify an external live URL in the current session.

## Shell and state discipline

- **Working directory:** Run all commands below from the repository root (`site-comments` checkout or worktree).
- **No cross-call shell variables:** Shell variables do **not** survive across separate tool calls. Pick one literal `<run-id>` (letters, digits, `-`, `_`, e.g., `verify-20261220-1`) before `launch`, and write that literal `<run-id>` (and literal absolute paths printed by `launch`) into every later command. Never reuse an existing `<run-id>`.

## Optional setup (fresh checkout or git worktree)

Check whether dependencies and Playwright's Chromium binary are already ready:

```bash
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs preflight
```

If `preflight` exits `0` and prints `"ready": true`, skip setup.

If `"nodeModulesPresent": false`, install the dependencies from the repository root:

```bash
npm ci
```

If `"chromiumInstalled": false`:

```bash
npx playwright install chromium --no-shell
```

Re-run `preflight` until `"ready": true`.

## Launch

Start one isolated verification instance (builds test extension into a scratch folder, starts the loopback fixture HTTP server serving `tests/pages/`, launches headless Chromium with a fresh profile and video recording, and starts the authenticated loopback control daemon):

```bash
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs launch --run-id verify-20261220-1
```

**Readiness:** `launch` exits `0` only after `state.json` is written and `GET /health` succeeds (build logs go to `<runDir>/daemon.log`, so stdout is pure JSON). It prints JSON with:

- `status`: `"READY"`
- `runId`: literal run ID to pass to every command
- `runDir`: canonical absolute scratch directory (deleted by `cleanup`)
- `evidenceDir`: `<repo-root>/.verify-evidence/site-comments/<run-id>` (gitignored; **preserved** by `cleanup`)
- `writePaths`: every resolved write path (`distDir`, `profileDir`, `videosDir`, `stateFile`, `logFile`, `evidenceDir`). Launch refuses to start if any path escapes `runDir`/`evidenceDir`, targets `<repo-root>/dist` or the regular Chrome profile, or if `runDir`/`evidenceDir` already exists.
- `fixtureUrl`: `http://127.0.0.1:<port>` serving `tests/pages/review.html` and `tests/pages/another.html`
- `extensionId`, `daemonPid`, `browserPids`, `gitHead`, `sourceFingerprint`

If you want to prove the verification run made zero repo edits (even on a worktree with uncommitted changes), capture a baseline diff right after `launch`:

```bash
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs git-diff --run-id verify-20261220-1 --name pre-run.diff
```

Always finish every run — pass or fail — with **Cleanup** below.

## Doctor

Run this read-only check immediately after `launch` and whenever anything looks wrong:

```bash
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs doctor --run-id verify-20261220-1
```

`doctor` exits `0` with `"status": "HEALTHY"` only when:

1. `daemonPid` is alive and its process command line matches this run's `runDir`.
2. The control server answers with this run's `runId` and token.
3. The extension service worker is loaded and has `toggleCommentModeForTest`.
4. The local fixture server returns HTTP `200` for `/review.html`.
5. `currentFingerprint === launchFingerprint` (SHA-256 of `git HEAD`, `scripts/build.mjs`, `tests/e2e/toolbar-test.ts`, `src/**` including `src/manifest.json`, and `tests/pages/**`). If you edit source files after `launch`, `doctor` fails with `STALE_BUILD` — run `cleanup` and `launch` a new `<run-id>`.

## Drive

All driving goes through `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs`. Local pages are served over `http://127.0.0.1:<port>` (never `file://`).

### Stable handles in Site Comments

- **Fixture pages:** `/review.html` (`#heading`, `#second`, `#show-tab`, `#hide-tab`, `#part`, `#inside`), `/another.html` (`#heading`), and `/screenshot.html` (`#color-block`, `#small-button`, `#scrolled-block`).
- **Comment-mode toolbar:** The `Site Comments` toolbar contains the **Collection** menu (`role="combobox"`, name `"Collection"`, defaulting to `"No collection"`), **Use the page**, **Open list**, and **Done**. Selecting `"New collection…"` reveals the `"New collection name"` textbox with **Create** and **Cancel**. While using the page, the bar shows **Using the page** and the toggle reads **Back to commenting**. Use `aria` to check the mode label and `--role button --name "<label>" --exact` to click a control.
- **Saved pins:** `--role button --name "Comment 1" --exact` (incrementing `1, 2, 3...`), or `"Comment N · <collection>"` when the comment belongs to a collection.
  - **Always pass `--exact` for `Comment N`, `Comment N · <collection>`, `Save`, `Cancel`, `Delete`, `Done`, and `Open list`.** Without `--exact`, Playwright matches substrings, so `"Comment 1"` also matches `"Comment 10"`, `"Comment 11"`, or `"Comment 1 · <collection>"`.
- **Comment editor textbox:** `--role textbox --name "Comment 1" --exact` (its `<label>` reads `Comment <N>`, or `Comment <N> · <collection>` when a collection is active or the pin belongs to one).
- **Editor buttons:** `--role button --name "Save" --exact`, `--role button --name "Cancel" --exact`, `--role button --name "Delete" --exact` (hidden on new drafts, visible when editing a saved pin).
- **List tab (`list.html`):** opened via `click --role button --name "Open list" --exact --wait-new-tab`. Inspect the returned `newPageId` (or run `tabs` to list all tabs).

### Common driving commands

```bash
# Open a fixture page (gives it a stable page name)
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs open --run-id verify-20261220-1 --path /review.html --page-name review

# Toggle comment mode on/off (invokes the toolbar action path on the service worker)
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs toggle --run-id verify-20261220-1 --page review

# Click a real target element on the page to start a draft pin
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click-target --run-id verify-20261220-1 --page review --selector "#heading" --x 32 --y 22

# Type into the comment box and click Save
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs fill --run-id verify-20261220-1 --page review --role textbox --name "Comment 1" --exact --value "Tighten headline spacing"
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs click --run-id verify-20261220-1 --page review --role button --name "Save" --exact

# Read-only UI and storage checks (save JSON artifacts to evidence folder)
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs inspect --run-id verify-20261220-1 --page review --name pin-1-state.json
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs storage --run-id verify-20261220-1 --name pin-1-storage.json

# Visual and accessibility proof (desktop + phone width 375px)
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs aria --run-id verify-20261220-1 --page review --name pin-1.aria.txt
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id verify-20261220-1 --page review --name pin-1-desktop.png
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id verify-20261220-1 --page review --width 375 --height 812
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs screenshot --run-id verify-20261220-1 --page review --name pin-1-phone-375.png
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs viewport --run-id verify-20261220-1 --page review --width 1100 --height 750

# Console error assertion across all open tabs (must be zero; pass --page <id> to scope to one tab)
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs save-console --run-id verify-20261220-1 --name pin-1-console.json --assert-zero
```

After saving a new pin, keep its tab active and use `inspect` until the editor closes on successful capture. If capture fails and shows a retake message, check the saved pin before closing the editor with **Cancel** or **Escape**. The click command can return while capture is pending. Editing the text of an existing comment does not retake its screenshot.

## Evidence and proof standards

Evidence files live in `<repo-root>/.verify-evidence/site-comments/<run-id>/` (gitignored via `.verify-evidence/` in `.gitignore`). Every `--name` argument must be **one plain filename** (`[A-Za-z0-9._-]+`, no `/` and no `..`) so nothing can write outside the evidence folder.

Every verification run must obey all of these standards:

1. **Real user path only:** Drive Site Comments through real mouse clicks, typing, keys, scrolling, viewport resize, reloads, and the toolbar toggle. `inspect` and `storage` are read-only observations after an action, never substitutes for the action. `host-mutation` is used only to simulate an external host website mutating its own DOM while comment mode is open — never to write extension state.
2. **Capture action and result:** Save evidence of the intermediate interaction (e.g., open draft editor or edit form) AND the resulting saved/reloaded state — not only the final screen.
3. **Verify side effects:** Pair visible UI checks (`inspect`, `aria`, `screenshot`) with `storage --name <file.json>` to prove `chrome.storage.local` persisted the expected comment, number, URL, and counter (and `tabs` when opening `list.html`).
4. **Check visuals separately at desktop and phone width:** Capture screenshots at desktop width (`1100x750`) AND at least once per feature at phone width (`375x812`) via `viewport --width 375 --height 812` in a representative user-visible state (such as open editor or saved pins) to verify the toolbar, pins, and editor do not clip, overlap, or break layout.
5. **Zero browser console errors:** Run `save-console --run-id <id> --name <file.json> --assert-zero` after each feature (omit `--page` to check `"all"` tabs in the run, or pass `--page <id>` to scope to one tab). Any `console.error` or uncaught `pageerror` fails that feature, even if the page looks right.
   - **Expected console errors:** None. No currently implemented feature is expected to emit console or page errors (including extension reload).
6. **Failure repro package:** If any feature fails, leave a replayable record in `<evidenceDir>`:
   - The exact commands run in order and their full stdout/stderr.
   - A screenshot per step (`screenshot`).
   - Saved console output (`save-console`).
   - A WebM recording of the failing tab via `save-video --run-id <id> --page <page> --name failure-repro.webm` (this closes the tab to flush the recording into `<evidenceDir>` before cleanup).
   - If a browser-internal log is out of reach, state that explicitly instead of guessing.
7. **Verdict rule:** The run verdict is the weakest critical feature, never an average. One failed critical feature fails the run. A blocked or skipped feature makes the run **incomplete**, not passed. Report every feature by name and status (`PASS`, `FAIL`, `BLOCKED`, or `NOT BUILT YET` for placeholder features).
8. **Isolation check:** Before cleanup, run `git-diff --run-id <id> --name post-run.diff` (executes `git diff --no-ext-diff --no-textconv` and fails on git errors). On a clean checkout, confirm `"status": "CLEAN"`. On a branch/worktree that already had uncommitted edits before `launch`, compare `pre-run.diff` and `post-run.diff` with `compare --file-a <evidenceDir>/pre-run.diff --file-b <evidenceDir>/post-run.diff` and confirm `MATCH`.
9. **Machine comparisons:** Never eyeball saved JSON artifacts or file equality. Use `compare` on saved `storage` / `inspect` JSON files and diff files:

```bash
# Assert a specific JSON field inside a saved artifact (prints MATCH or DIFFERENT)
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file /abs/path/to/pin-1-storage.json --field "comments[0].text" --expected "Tighten headline spacing"
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file /abs/path/to/pin-1-storage.json --field "siteCounters[0].nextNumber" --expected "2"

# Compare two saved files byte-for-byte (prints MATCH or DIFFERENT)
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs compare --file-a /abs/path/to/a.txt --file-b /abs/path/to/b.txt
```

### Saved JSON schemas (exact field paths)

- **`storage` (`<name>.json`):**
  - `activeCollectionId`: active collection ID string or `null`
  - `collections`: array of `{ id, name, createdAt }` ordered newest first
  - `collectionCounters`: array ordered by collection ID, with `collectionCounters[i].collectionId` and `collectionCounters[i].nextNumber`
  - `siteCounters`: array ordered by site key, with `siteCounters[i].site` and `siteCounters[i].nextNumber` for each persisted counter
  - `commentCount`: integer
  - `comments[i].id`, `comments[i].number`, `comments[i].text`, `comments[i].pageUrl`, `comments[i].pageTitle`, `comments[i].collectionId`, `comments[i].hasScreenshot`, `comments[i].done`, `comments[i].anchor.selector`, `comments[i].anchor.pageX`, `comments[i].anchor.pageY`
  - `screenshotKeys`: string array of `site-comments:shot:<id>` keys
  - `rawKeyCount`: integer
- **`inspect` (`<name>.json`):**
  - `pageId`, `url`, `title`, `viewport.width`, `viewport.height`, `scroll.x`, `scroll.y`
  - `overlayPresent`, `toolbarVisible`, `toolbarStatus` (toolbar error/status message), `activeCollection` (selected toolbar collection label)
  - `editorVisible`, `editorLabel`, `editorValue`, `editorError`, `deleteButtonVisible`, `draftPinVisible`
  - `pinCount`, `pins[i].number`, `pins[i].label`, `pins[i].text`, `pins[i].visible`, `pins[i].box.centerX`, `pins[i].box.centerY`
  - `consoleErrorCount`, `consoleErrors[i].kind`, `consoleErrors[i].text`
- **`save-console` (`<name>.json`):**
  - `runId`, `pageId`, `errorCount`, `errors[i].pageId`, `errors[i].url`, `errors[i].kind`, `errors[i].text`

## Cleanup

Always run cleanup after every verification run — including failed runs:

```bash
.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs cleanup --run-id verify-20261220-1
```

What `cleanup` does:

1. Sends an authenticated `POST /shutdown` to this run's control server so Chromium closes its context gracefully.
2. Waits up to 5 seconds for `daemonPid` to exit.
3. Only if still alive, verifies the process command line contains this run's exact `runDir` or `profileDir` before sending `SIGTERM` and (after 2 seconds) `SIGKILL`. It never kills by process name or port, and never closes other agents' browsers.
4. Deletes `<runDir>` (`dist/`, `profile/`, `videos/`, `state.json`, `daemon.log`).
5. **Never deletes `<evidenceDir>`** — confirms `"evidencePreserved": true` and lists every surviving proof file under `.verify-evidence/site-comments/<run-id>/`.

After cleanup, confirm the printed `evidenceFiles` list contains all expected screenshots, ARIA snapshots, storage JSONs, and console JSONs.

## Helpers reference

Executable script: `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs` (invoke directly or via `node .claude/skills/verify-site-comments/scripts/verify-site-comments.mjs <cmd>`).

| Command | Purpose |
|---|---|
| `preflight` | Read-only check for `node_modules`, Playwright, Chromium binary, `.gitignore` |
| `launch --run-id <id> [--allow-external]` | Build test extension into scratch dir, start fixture server + Chromium + daemon, print literal paths |
| `doctor --run-id <id>` | Read-only health & build-freshness check (verifies source fingerprint matches launch) |
| `open --run-id <id> [--path /review.html \| --url <loopback-url> \| --restricted-page] [--page-name <name> \| --page <id>] [--width <w> --height <h>]` | Open a local fixture or Chrome's built-in version page. Use `--page` to navigate an existing tab. |
| `tabs --run-id <id>` | List all open browser and extension tabs |
| `toggle --run-id <id> [--page <id>]` | Toggle comment mode on/off for the tab via the extension service worker |
| `click-target --run-id <id> --selector <css> [--x <n> --y <n>] [--alt] [--tap] [--page <id>]` | Click a page element, optionally while holding Option (Alt) |
| `click --run-id <id> --role <role> --name <name> [--exact] [--wait-new-tab] [--tap] [--confirm accept\|dismiss] [--page <id>]` | Click a UI control by ARIA role and accessible name |
| `click-concurrent --run-id <id> --pages <id1,id2> --role button --name Save --exact` | Click the same button simultaneously across two tabs |
| `select --run-id <id> --role combobox --name <name> [--exact] (--label <text> \| --value <val>) [--page <id>]` | Select an option from a combobox/select control by visible label or value |
| `fill --run-id <id> --role textbox --name <name> --value <text> [--exact] [--mode fill\|type] [--page <id>]` | Fill or sequentially type into a textbox |
| `press --run-id <id> --key <key> [--page <id>]` | Press a keyboard key (e.g., `Escape`, `/`) |
| `reload --run-id <id> [--page <id>]` | Reload the current tab |
| `scroll --run-id <id> --dx <n> --dy <n> [--page <id>]` | Scroll with a real mouse wheel event |
| `viewport --run-id <id> --width <w> --height <h> [--page <id>]` | Resize the tab viewport (e.g., `375x812` for phone width) |
| `inspect --run-id <id> [--page <id>] [--name <file.json>]` | Read-only snapshot of toolbar, editor, pins, coordinates, scroll, and console count |
| `storage --run-id <id> [--name <file.json>]` | Read-only dump of `chrome.storage.local` comments, counter, and screenshot keys |
| `screenshot --run-id <id> --name <file.png> [--page <id>] [--full-page] [--phone-viewport]` | Save a PNG screenshot to `<evidence_dir>/<file.png>` |
| `aria --run-id <id> --name <file.txt> [--page <id>]` | Save the `:root` ARIA snapshot (including open Shadow DOM overlay) to `<evidence_dir>/<file.txt>` |
| `save-console --run-id <id> --name <file.json> [--page <id>] [--assert-zero] [--clear]` | Save captured console/page errors to `<evidence_dir>/<file.json>` and optionally fail if non-zero |
| `save-video --run-id <id> --name <file.webm> [--page <id>]` | Close the tab to flush its WebM video and save it into `<evidence_dir>/<file.webm>` |
| `reload-extension --run-id <id> [--page <id>]` | Trigger `chrome.runtime.reload()` and wait up to 3s for stale overlay cleanup |
| `host-mutation --run-id <id> --action <action> [--page <id>]` | Simulate host-website DOM changes (`hide-tab`, `show-tab`, `remove-inside`, `replace-heading`, `rename-heading`, `add-siblings`, `remove-second-sibling`, `add-slash-listener`, `read-shortcut-fired`) |
| `git-diff --run-id <id> --name <file.diff>` | Run `git diff --no-ext-diff --no-textconv` and save to `<evidence_dir>/<file.diff>` |
| `compare --file <json> --field <path> --expected <val>` | Assert a JSON field equals expected (`MATCH` / `DIFFERENT`) |
| `compare --file-a <p1> --file-b <p2>` | Compare two files byte-for-byte (`MATCH` / `DIFFERENT`) |
| `cleanup --run-id <id>` | Stop this run's daemon/browser by verified PID, delete scratch dir, preserve evidence |

**`--page <id>` defaults:** Omitting `--page` on `save-console` aggregates errors across `"all"` open tabs in the run. Omitting `--page` on page-scoped commands (`toggle`, `click`, `click-target`, `fill`, `press`, `reload`, `scroll`, `viewport`, `inspect`, `screenshot`, `aria`, `save-video`, `reload-extension`, `host-mutation`) targets the most recently opened/active tab. Pass `--page <name>` explicitly whenever more than one tab is open.

Note: If `TMPDIR` ever differs between shells, pass `--run-dir <literal-runDir-from-launch>` alongside `--run-id <run-id>` on any command.

## Feature map

See [features/README.md](features/README.md) for the index and per-feature verification recipes:

- [Comment mode on and off](features/comment-mode.md)
- [Placing a pin](features/place-pin.md)
- [Editing and deleting a comment](features/edit-delete-comment.md)
- [Pins coming back and following the page](features/pin-persistence-and-tracking.md)
- [Screenshots](features/screenshots.md)
- [Phone view](features/phone-view.md)
- [List and export page](features/list-and-export.md)
- [Collections](features/collections.md)
