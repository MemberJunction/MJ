---
"@memberjunction/html-editor-core": patch
"@memberjunction/html-editor-react": patch
"@memberjunction/ng-html-editor": patch
"@memberjunction/react-display-showcase": patch
---

Build single-source-of-truth L1 `MJHtmlEditorController` and shared semantic `--mj-*` stylesheet in `@memberjunction/html-editor-core`, mount it directly inside `@memberjunction/ng-html-editor` while deleting the duplicated Angular toolbar/link-editor/CSS shell, add thin L1R `@memberjunction/html-editor-react` (`<MJHtmlEditor />`), and wire an interactive HTML Editor section into `@memberjunction/react-display-showcase`.
