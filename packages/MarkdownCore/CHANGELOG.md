# @memberjunction/markdown-core

## 6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 7f52fcb: Wave 0 true lift-and-shift salvage (superseding closed #8277): extract framework-agnostic `@memberjunction/html-editor-core` (L0 + `./dom` engine), `@memberjunction/whiteboard-core` (L0 state/tools/export/widget core), and `@memberjunction/artifacts-core` (`line-diff` L0 + `html-sandbox` `./dom` L1) with full Angular consumer delegation and deletion of duplicated Angular code/tests, declare `"mjUILayer": "L0"` on `@memberjunction/markdown-core`, and codify + enforce the True Lift-and-Shift / Zero Parallel Clone consumer-adoption rule in `ui-layers` (`@memberjunction/standards`) and UI layering documentation.

## 6.3.0-edge.7

## 6.3.0-edge.6

## 6.3.0-edge.5

## 6.3.0-edge.4

## 6.3.0-edge.3

## 6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- 346a8d6: Content parsers read their input in linear time (CodeQL js/polynomial-redos, part of #5571). SKILL.md frontmatter, pipeline `{{ }}` templates, ContextCrush signature and whitespace passes, sentence and cell-range parsing, Loop templates, RSS/Atom item and permalink-guid extraction, vector template fields, Component Studio headings, realtime transcript markdown, whiteboard markdown export, SVG detection, React runtime error context and rgb() parsing, and connection-string redaction no longer use regexes that take quadratic time on crafted input. Results for well-formed input are unchanged.

## 6.3.0-edge.0

## 6.2.0

### Patch Changes

- ae0a662: Markdown now renders math: TeX the way language models write it (`$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` for display) and MathML markup, including the prefixed `<mml:math>` that JATS article XML uses.
  - **markdown-core:** a new `CreateMathExtension` recognizes the math and emits a `code.mj-math` placeholder holding the TeX (a `math` / `mathBlock` token on the AST path). It is tokenized first, so `_` and `*` inside a formula no longer become emphasis, and smartypants leaves its quotes and dashes alone. Single dollars follow Pandoc's rule, so prices stay prices ("$5 and $10", "$5-$10"), and `\[…\]`/`\(…\)` count only around something that reads as TeX, so escaped brackets like "\[1\]" stay brackets. MathML elements (`<math>` or `<mml:math>`) are matched whole, emitted with their prefixes removed, and kept away from markdown, so pretty-printed formulas don't turn into code blocks or emphasis. On by default; `enableMath: false` turns it off.
  - **ng-markdown:** `MarkdownService.RenderMath(container)` typesets the placeholders with KaTeX as MathML, which browsers lay out natively, so hosts need no KaTeX stylesheet or fonts. KaTeX is loaded on first use, like Mermaid, so documents without math never download it. `<mj-markdown>` calls it after render (new `EnableMath` input). TeX that KaTeX can't parse, or that defines macros, stays visible as source; user sizes are capped. The sanitizer now allows MathML (DOMPurify's MathML profile, plus `columnalign`/`columnspacing`, which its list misspells or lacks). Chrome ignores MathML's `mathvariant` and `columnalign`, so styled letters are spelled with Unicode math characters (\mathbf{E} as 𝐄, \mathbb{R} as ℝ) and the stylesheet aligns `aligned`/`cases` columns.
  - **ng-chat:** typesets math in its messages (`RenderMath` after `parse()`).
  - **mobile-app:** shows math as its source, without delimiters, until mobile has a typesetter.

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

## 6.2.0-edge.8

## 6.2.0-edge.7

## 6.2.0-edge.6

## 6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- ae0a662: Markdown now renders math: TeX the way language models write it (`$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` for display) and MathML markup, including the prefixed `<mml:math>` that JATS article XML uses.
  - **markdown-core:** a new `CreateMathExtension` recognizes the math and emits a `code.mj-math` placeholder holding the TeX (a `math` / `mathBlock` token on the AST path). It is tokenized first, so `_` and `*` inside a formula no longer become emphasis, and smartypants leaves its quotes and dashes alone. Single dollars follow Pandoc's rule, so prices stay prices ("$5 and $10", "$5-$10"), and `\[…\]`/`\(…\)` count only around something that reads as TeX, so escaped brackets like "\[1\]" stay brackets. MathML elements (`<math>` or `<mml:math>`) are matched whole, emitted with their prefixes removed, and kept away from markdown, so pretty-printed formulas don't turn into code blocks or emphasis. On by default; `enableMath: false` turns it off.
  - **ng-markdown:** `MarkdownService.RenderMath(container)` typesets the placeholders with KaTeX as MathML, which browsers lay out natively, so hosts need no KaTeX stylesheet or fonts. KaTeX is loaded on first use, like Mermaid, so documents without math never download it. `<mj-markdown>` calls it after render (new `EnableMath` input). TeX that KaTeX can't parse, or that defines macros, stays visible as source; user sizes are capped. The sanitizer now allows MathML (DOMPurify's MathML profile, plus `columnalign`/`columnspacing`, which its list misspells or lacks). Chrome ignores MathML's `mathvariant` and `columnalign`, so styled letters are spelled with Unicode math characters (\mathbf{E} as 𝐄, \mathbb{R} as ℝ) and the stylesheet aligns `aligned`/`cases` columns.
  - **ng-chat:** typesets math in its messages (`RenderMath` after `parse()`).
  - **mobile-app:** shows math as its source, without delimiters, until mobile has a typesetter.

## 6.2.0-edge.3

## 6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 80905a1: Rename public class members and exported functions to PascalCase, per MJ's naming convention,
  **without breaking a single consumer**.

  Every renamed symbol keeps its old name beside the new one as a `@deprecated` stub that forwards to
  it — a delegating method or function, a getter/setter pair for a property, and for Angular a
  readable accessor pair for an `@Input` and a second `@Output` sharing the same `EventEmitter`, so a
  template still binding the old name keeps receiving events. Old names still compile, still resolve,
  and still behave identically; the deprecation tag rides through to the published `.d.ts`, so editors
  point callers at the replacement. Where a package re-exports through an explicit `export { … }`
  list, the new name is added alongside the old, so the correct name is actually on the public surface
  rather than merely declared.

  The rename is deliberately refused wherever a mechanical stub would not be equivalent, because
  several of those shapes change a type contract while still compiling in the package that declares
  them:
  - an **optional** property or parameter property — TypeScript has no optional accessor, so a stub
    would promote `foo?` to a required member and break every object literal that omits it;
  - a class that is a **data shape** (no methods, or `@ObjectType`/`@InputType`) — object literals are
    assigned to it, and an accessor stub changes what they must supply;
  - a property whose **subclass redeclares it**, since TypeScript forbids a property overriding an
    accessor (TS2610);
  - a name whose PascalCase form is **already bound** in that file or class;
  - decorated members, `get`/`set` pairs behind a decorator, generators, destructured parameters,
    overload sets and abstract members.

  **One wire-visible consequence, for version skew only.** `BaseInfo.toJSON` walks `_`-prefixed
  backing fields and emits them through their public getter, preferring the PascalCase one. Renaming
  the 23 field aliases in `MJCore/src/generic` therefore changes what `AllMetadata` carries:
  `EntityInfo.spCreate` and friends now serialize as `SpCreate`. A same-version client is unaffected —
  `copyInitData` accepts a value through a settable accessor, so either spelling lands on the right
  field. An OLDER client against a newer server has no such path in its `copyInitData` and drops those
  fields silently. Same-version deployments, which is the supported configuration, see no change.

  Each package was verified against its own pre-change baseline rather than against zero, because
  several packages in this repo do not typecheck cleanly to begin with. Angular packages were verified
  with `ngc`, not `tsc`: a plain typecheck does not compile templates, and an earlier write-only
  `@Input` alias passed `tsc` while breaking six template reads.

## 6.2.0-edge.0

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
