# Site Comments repository index

- [README](README.md) covers installation, website review, and exports.
- [Developer guide](CLAUDE.md) covers setup, architecture, and browser verification. [AGENTS.md](AGENTS.md) points to the same guide.
- [Manifest](manifest.json) and [build script](scripts/build.mjs) configure and package the extension.
- [Service worker](src/background.ts), [store](src/store.ts), and [screenshot capture](src/screenshot.ts) handle extension events, local persistence, and cropping.
- [Phone view controller](src/phone-view.ts) manages per-tab Chrome emulation, and [screen settings](src/screen.ts) define the presets and saved width labels.
- [Content script](src/content/index.ts) manages comment mode, pins, and the editor.
- [List page](src/list/list.html) and [list script](src/list/index.ts) display and export comments.
- [Unit tests](tests/unit), [browser tests](tests/e2e), and [fixtures](tests/pages) cover extension behavior.
- [Verification skill](.claude/skills/verify-site-comments/SKILL.md) contains browser verification instructions and feature recipes.
- [License](LICENSE) contains the MIT terms.
