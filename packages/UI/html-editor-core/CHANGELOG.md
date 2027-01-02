# @memberjunction/html-editor-core

## 6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- e2fffa6: Build single-source-of-truth L1 `MJHtmlEditorController` and shared semantic `--mj-*` stylesheet in `@memberjunction/html-editor-core`, mount it directly inside `@memberjunction/ng-html-editor` while deleting the duplicated Angular toolbar/link-editor/CSS shell, add thin L1R `@memberjunction/html-editor-react` (`<MJHtmlEditor />`), and wire an interactive HTML Editor section into `@memberjunction/react-display-showcase`.
- 7f52fcb: Wave 0 true lift-and-shift salvage (superseding closed #8277): extract framework-agnostic `@memberjunction/html-editor-core` (L0 + `./dom` engine), `@memberjunction/whiteboard-core` (L0 state/tools/export/widget core), and `@memberjunction/artifacts-core` (`line-diff` L0 + `html-sandbox` `./dom` L1) with full Angular consumer delegation and deletion of duplicated Angular code/tests, declare `"mjUILayer": "L0"` on `@memberjunction/markdown-core`, and codify + enforce the True Lift-and-Shift / Zero Parallel Clone consumer-adoption rule in `ui-layers` (`@memberjunction/standards`) and UI layering documentation.
