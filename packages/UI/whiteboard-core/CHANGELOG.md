# @memberjunction/whiteboard-core

## 6.3.0-edge.8

### Patch Changes

- 49c01cc: Fix async state transition and concurrency races across Explorer shell, tab container, component cache, server connectivity, entity viewer and grid pagination/kanban/auto-save, document collaboration sessions, slide deck version checkpoints, workspace layout journaling, org-governed application loading, form coordinators and foreign-key fields, and whiteboard widget reload and scene delta tracking (along with DesktopApp and MobileApp Explorer hook state race fixes).
- 7f52fcb: Wave 0 true lift-and-shift salvage (superseding closed #8277): extract framework-agnostic `@memberjunction/html-editor-core` (L0 + `./dom` engine), `@memberjunction/whiteboard-core` (L0 state/tools/export/widget core), and `@memberjunction/artifacts-core` (`line-diff` L0 + `html-sandbox` `./dom` L1) with full Angular consumer delegation and deletion of duplicated Angular code/tests, declare `"mjUILayer": "L0"` on `@memberjunction/markdown-core`, and codify + enforce the True Lift-and-Shift / Zero Parallel Clone consumer-adoption rule in `ui-layers` (`@memberjunction/standards`) and UI layering documentation.
