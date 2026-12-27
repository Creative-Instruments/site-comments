# Site Comments verification map

This directory is the maintained source for verifying the user-facing behavior of Site Comments. Read this index and [../SKILL.md](../SKILL.md) before driving the extension, then follow the matching feature file as the recipe.

## Baseline preconditions

- Confirm setup is ready with `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs preflight` (`"ready": true`).
- Pick one fresh literal `<run-id>` (letters, digits, `-`, `_`, for example `verify-20261220-1`) and launch an isolated verification run with `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs launch --run-id <run-id>`.
- Run `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs doctor --run-id <run-id>` and require `"status": "HEALTHY"` with `"buildFresh": true`, `"extensionWorkerReady": true`, and `"fixtureServerHealthy": true`.
- Use a disposable Chromium profile. Keep the regular Chrome profile, production `dist/`, and other runs separate.
- Always run `cleanup --run-id <run-id>` at the end of the session (even on failure) and confirm proof files remain in `.verify-evidence/site-comments/<run-id>/`.

## Driving conventions

- Write literal `<run-id>` values and literal absolute paths into every command; do not rely on shell variables across tool calls.
- Prefer ARIA roles and accessible names over CSS selectors, and pass `--exact` for `Comment N`, `Save`, `Cancel`, `Delete`, `Done`, and `Open list` so substring matching cannot collide (e.g. `Comment 1` vs `Comment 10`).
- Use `--selector` only with `click-target` when clicking a spot on the host HTML page (such as `#heading`, `#second`, or `#inside`).
- Drive every user action through `.claude/skills/verify-site-comments/scripts/verify-site-comments.mjs`. Use `inspect` and `storage` only to observe state after a real user action.
- Use `host-mutation` only to simulate external host-page DOM changes while comment mode is open — never to mutate extension state.
- Use a fresh `<run-id>` for recipes that assume empty storage and numbering from 1. When combining recipes, carry forward the actual records and counters, or use confirmed **Clear this site** or **Clear all** in the disposable profile to reset numbering. Individual deletions preserve the counter.

## Proof and skip reporting

- Capture both the intermediate action (for example, draft editor open) and the resulting persisted state, not only the final screen.
- Pair visible UI proof (`aria`, desktop `screenshot`, and 375px phone-width `screenshot`) with `storage` JSON proof and machine-checked `compare` output (`MATCH`).
- Run `save-console --run-id <run-id> --name <file.json> --assert-zero` after each feature. Any browser console error or uncaught page error fails the feature.
- On failure, capture step-by-step screenshots, console output, and a WebM recording via `save-video` before running `cleanup`.
- Report every verified feature by name with its verdict (`PASS`, `FAIL`, `BLOCKED`, or `NOT BUILT YET`). Overall verdict is the weakest critical feature; a skipped or blocked feature makes the run incomplete, not passed.
- Do not report a skipped entry point (such as turning off via toolbar re-toggle vs `Done` button) as verified through a different entry point.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order:

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-site-comments` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Comment mode on and off](./comment-mode.md) covers the crosshair and site click suppression, using the page with visible pins, resuming with draft text intact, Option-click, keyboard shortcut isolation, opening the list, and both ways to exit.
- [Placing a pin](./place-pin.md) covers clicking an element to draft a pin, empty-text validation, cancelling with `Escape` and `Cancel`, saving a pin, independent site numbering, sequential numbering across pages on the same site, and concurrent saves from two tabs.
- [Editing and deleting a comment](./edit-delete-comment.md) covers reopening a saved pin, editing and persisting its text, deleting a comment, and confirming individual deletions preserve the site counter.
- [Pins coming back and following the page](./pin-persistence-and-tracking.md) covers reload restoration, scroll and viewport tracking, hidden or replaced in-page views, hash routing, matching re-renders, and extension reload cleanup.
- [Phone view](./phone-view.md) covers mobile rendering, viewport labels, screenshots, touch, and returning to desktop.
- [Screenshots](./screenshots.md) covers capture and cropping on save, storage keys, editor thumbnails at desktop and phone widths, retaking screenshots, failure notes, and delete cleanup.
- [List and export page](./list-and-export.md) covers All sites with live counts, site-specific lists, rich and Markdown copy, per-comment PNG copy, HTML export, editing, done filtering, deletion and confirmed clearing.
- [Collections](./collections.md) covers creating and switching collections in the toolbar across tabs, sequential numbering across sites, opening and exporting the collection list, collection labels on site lists, and renaming or deleting a collection from All sites.
