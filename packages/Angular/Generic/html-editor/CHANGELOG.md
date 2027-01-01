# @memberjunction/ng-html-editor

## 6.3.0-edge.9

### Patch Changes

- @memberjunction/html-editor-core@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- e2fffa6: Build single-source-of-truth L1 `MJHtmlEditorController` and shared semantic `--mj-*` stylesheet in `@memberjunction/html-editor-core`, mount it directly inside `@memberjunction/ng-html-editor` while deleting the duplicated Angular toolbar/link-editor/CSS shell, add thin L1R `@memberjunction/html-editor-react` (`<MJHtmlEditor />`), and wire an interactive HTML Editor section into `@memberjunction/react-display-showcase`.
- 7f52fcb: Wave 0 true lift-and-shift salvage (superseding closed #8277): extract framework-agnostic `@memberjunction/html-editor-core` (L0 + `./dom` engine), `@memberjunction/whiteboard-core` (L0 state/tools/export/widget core), and `@memberjunction/artifacts-core` (`line-diff` L0 + `html-sandbox` `./dom` L1) with full Angular consumer delegation and deletion of duplicated Angular code/tests, declare `"mjUILayer": "L0"` on `@memberjunction/markdown-core`, and codify + enforce the True Lift-and-Shift / Zero Parallel Clone consumer-adoption rule in `ui-layers` (`@memberjunction/standards`) and UI layering documentation.
- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [e2fffa6]
- Updated dependencies [7f52fcb]
  - @memberjunction/html-editor-core@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- Updated dependencies [a9792ef]
- Updated dependencies [735d927]
  - @memberjunction/ng-ui-components@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- Updated dependencies [4763f00]
- Updated dependencies [77c7987]
  - @memberjunction/ng-ui-components@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [3d22d7c]
  - @memberjunction/ng-ui-components@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- 4200141: HTML editor: editing engine, Angular component, clipboard, browser tier, and adoption for HTML form fields.

  `@memberjunction/ng-html-editor` is now usable. It is a DOM-native WYSIWYG editor: the `contenteditable` DOM _is_ the document, there is no internal model or schema, and normalization runs only at load, at paste, and at the seams of the command being executed — so HTML the user did not touch (Outlook reply chains, layout tables, conditional comments, inline styles) survives load → edit → serialize. A CI-gated fixture suite and a Playwright browser tier enforce that.

  **Engine (Angular-free)**
  - Undo as pure snapshots: raw HTML plus the selection as index paths. The loaded document is the first entry; each command checkpoints before and after, so typing after a command undoes separately; native typing coalesces; IME compositions checkpoint at `compositionstart`.
  - Inline formats (bold, italic, underline, strikethrough, inline code, links) with alias awareness — `<strong>` reads as bold, `<em>` as italic — because tags are never rewritten on load. Pending formats at a collapsed caret.
  - Block formats: quotes, lists, headings. List nesting always places the sublist inside the previous item (valid markup, unlike the reference implementation).
  - Keyboard: Enter (with escape-from-empty-item), Shift+Enter, Backspace, Delete, Tab, Space with autolinking, standard shortcuts, and `beforeinput` intents routed to the same handlers.
  - Clipboard: copy and cut write HTML with its context plus plain text; paste runs the clean pipeline and merges into the caret block; plain-text paste, Ctrl/Cmd+Shift+V, drop, and images handed to the host. Forward Delete is engine-owned and grapheme-aware.

  **Angular**
  - `<mj-html-editor>`: `ControlValueAccessor`, `Html`/`MinHeight`/`MaxHeight`/`ImagePaste` inputs, placeholder, `Disabled`/`ReadOnly`, `BeforePaste`/`AfterPaste` cancelable pair, `PasteImage`, Ctrl/Cmd+K for links, click below a trailing quote to add a line.
  - `<mj-html-editor-toolbar>`: token-styled, one Tab stop with arrow-key navigation, pressed state from the document.
  - `<mj-html-editor-link-editor>`: inline popover, not a modal.

  **`ng-base-forms`**
  - Fields with explicit `ExtendedType = 'HTML'` now edit visually in `<mj-html-editor>` (using the `'email'` load sanitize profile) with a Visual / Source switch (`<mj-view-toggle>`). Values that contain a whole document (`<html>`, `<head>`, `<body>`, doctype) or embedded `<style>` blocks open in Source by default, and auto-detected long-text HTML fields (`ExtendedType = null`) remain on Source by default so template markup is never silently rewritten (users can still switch to Visual via the toggle). Pasted images route through the existing `MaxStoredImageChars` / compress-to-fit guardrails. Markdown and Code fields are unchanged.

  **Testing**
  - Covered by three tiers: jsdom engine + Angular DOM specs (with axe scans) in `@memberjunction/ng-html-editor`, Angular DOM specs in `@memberjunction/ng-base-forms`, and real-Chromium Playwright specs (`pnpm run test:live`) over an esbuild-bundled harness. `pnpm run playground` serves a manual smoke-test bench with a semantic diff against the loaded document.

- Updated dependencies [480934f]
- Updated dependencies [d0fb2e8]
- Updated dependencies [6c35549]
  - @memberjunction/ng-ui-components@6.3.0-edge.4
