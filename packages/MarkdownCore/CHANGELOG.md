# @memberjunction/markdown-core

## 6.1.15

## 6.1.14

## 6.1.13

## 6.1.12

## 6.1.11

## 6.1.10

## 6.1.9

## 6.1.8

## 6.1.7

## 6.1.6

## 6.1.5

## 6.1.4

## 6.1.3

## 6.1.2

## 6.1.1

## 6.1.0

### Patch Changes

- 2197110: Keep embedded HTML blocks intact across blank lines so SVG charts render.

  A blank line ends an HTML block in CommonMark, and the markup after it is
  re-tokenized by indentation: 4+ spaces becomes an indented code block, which
  `html-block-repair` already rescues, while 0-3 spaces becomes a paragraph
  rendered as `<p>…<br>…</p>`. Because `normalizeHtmlBlockIndentation` strips
  indentation, the paragraph case is the one that arises whenever `enableHtml` is
  on — and `<p>` and `<br>` are on the HTML5 foreign-content breakout list, so
  inside an `<svg>` the browser leaves the SVG namespace and auto-closes the
  chart. Every shape after the blank line then renders as an unknown HTML
  element: `<text>` as bare document text, `<path>`/`<circle>`/`<rect>` as
  nothing. The visible result is a chart whose top renders and whose middle is
  blank, which is how this was reported.

  `normalizeHtmlBlockIndentation` now drops blank lines while an element is still
  open, guarded so it stays narrow: only when `tagStack` is non-empty, so blank
  lines between sibling top-level blocks are not swallowed and unrelated blocks
  cannot merge; and never inside `<pre>`, where a blank line is content rather
  than layout. Whitespace between tags is insignificant, so no rendered output
  changes apart from the repair.

## 6.1.0-edge.7

## 6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 2197110: Keep embedded HTML blocks intact across blank lines so SVG charts render.

  A blank line ends an HTML block in CommonMark, and the markup after it is
  re-tokenized by indentation: 4+ spaces becomes an indented code block, which
  `html-block-repair` already rescues, while 0-3 spaces becomes a paragraph
  rendered as `<p>…<br>…</p>`. Because `normalizeHtmlBlockIndentation` strips
  indentation, the paragraph case is the one that arises whenever `enableHtml` is
  on — and `<p>` and `<br>` are on the HTML5 foreign-content breakout list, so
  inside an `<svg>` the browser leaves the SVG namespace and auto-closes the
  chart. Every shape after the blank line then renders as an unknown HTML
  element: `<text>` as bare document text, `<path>`/`<circle>`/`<rect>` as
  nothing. The visible result is a chart whose top renders and whose middle is
  blank, which is how this was reported.

  `normalizeHtmlBlockIndentation` now drops blank lines while an element is still
  open, guarded so it stays narrow: only when `tagStack` is non-empty, so blank
  lines between sibling top-level blocks are not swallowed and unrelated blocks
  cannot merge; and never inside `<pre>`, where a blank line is content rather
  than layout. Whitespace between tags is insignificant, so no rendered output
  changes apart from the repair.

## 6.1.0-edge.4

## 6.1.0-edge.3

## 6.1.0-edge.2

## 6.1.0-edge.1

## 6.1.0-edge.0

## 6.0.0

## 5.51.0

## 5.50.0

## 5.49.0

## 5.48.0

### Patch Changes

- a101255: Fix: `@memberjunction/markdown-core` is published as a pure ESM package (`"type": "module"`) but its source used extensionless relative import/export specifiers. The base tsconfig's `moduleResolution: "bundler"` tolerated them, so `tsc` and bundler-based app builds stayed green — but Node's native ESM resolver is strict and threw `ERR_MODULE_NOT_FOUND` at load time for any native-ESM consumer (Vitest, plain Node), blocking downstream adoption. All relative specifiers now carry explicit `.js` extensions, and the package tsconfig moves to `module`/`moduleResolution: "nodenext"` so an extensionless specifier is a compile error going forward. Fixes #3137.

## 5.47.0

## 5.46.0

## 5.45.1

## 5.45.0
