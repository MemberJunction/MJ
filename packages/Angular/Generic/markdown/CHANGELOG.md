# @memberjunction/ng-markdown

## 6.3.0-edge.9

### Patch Changes

- Updated dependencies [ca5e5af]
  - @memberjunction/ai-diagrams@6.3.0-edge.9
  - @memberjunction/markdown-core@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- Updated dependencies [7f52fcb]
  - @memberjunction/markdown-core@6.3.0-edge.8
  - @memberjunction/ai-diagrams@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- @memberjunction/ai-diagrams@6.3.0-edge.7
- @memberjunction/markdown-core@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- 608ba57: Security: `katex` is raised from `^0.16.28` to `^0.19.1`, which fixes CVE-2026-103923. The range skips 0.18.11, which KaTeX deprecated because it was published with breaking changes by accident. The MathML that `RenderMath` produces is unchanged. KaTeX 0.18 renamed some classes in its HTML output (`base` is now `katex-base`, `strut` is now `katex-strut`), so an app that calls the hoisted `katex` itself and styles those classes must update its selectors.
  - @memberjunction/ai-diagrams@6.3.0-edge.6
  - @memberjunction/markdown-core@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- @memberjunction/ai-diagrams@6.3.0-edge.5
- @memberjunction/markdown-core@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- a337cd9: Fix Mermaid flowchart flickering during streaming and scrolling: defer rendering unclosed trailing Mermaid fences while streaming, synchronously reuse cached Mermaid SVGs across re-renders/remounts, keep incremental markdown streaming active in chat messages while streaming, and skip redundant `MessageListComponent.updateMessages` passes on scroll frames when the mounted window has not changed.
  - @memberjunction/ai-diagrams@6.3.0-edge.4
  - @memberjunction/markdown-core@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- @memberjunction/ai-diagrams@6.3.0-edge.3
- @memberjunction/markdown-core@6.3.0-edge.3

## 6.3.0-edge.2

### Minor Changes

- 3d5adab: Add WebVTT/SubRip caption cue parsing (`ParseCaptionCues`, `LooksLikeCaptionText`) and raw caption text fallback to `TranscriptSegmenter`, register `VTT` and `SRT` in `MJ: Content File Types` metadata, persist multimodal chunk fields (`StartMs`, `EndMs`, `StartOffset`, `EndOffset`, `PageNumber`, `SegmentTitle`, `Transcript`, `SegmenterKey`, `ParentChunkID`) through `SegmentStage`, `PipelineProcessor`, `WorkingRecordHydrator`, and `EmbedStage`, export `UploadTokenManager` from `@memberjunction/server`, and add `EnableInlineMedia` support to `@memberjunction/ng-markdown` to upgrade `/media/:fileId` video tags into HTML5 `<video>` players with WebVTT caption tracks and a lazy click-to-seek transcript drawer.

### Patch Changes

- 66258b1: Implement UI Phase 0 Workstream 4 contract fixes: retoken the default MJ font family to Montserrat with a `--mj-font-family-display` seed/token (and Theme Studio heading-font control + seamless normalization for saved themes), bundle Font Awesome Free 6.7.2 from npm in `explorer-app`, remove hardcoded `Ubuntu`/`Inter` font stacks from Angular component stylesheets, and strip hardcoded hex fallbacks and the duplicated TS stylesheet from `card-grid`.

  Note for standalone hosts (outside `explorer-app`) that render `<mj-card-grid>`: add `@import '@memberjunction/ng-ui-components/dist/lib/card-grid/card-grid';` to your global stylesheet alongside the other `@memberjunction/ng-ui-components` global styles.
  - @memberjunction/ai-diagrams@6.3.0-edge.2
  - @memberjunction/markdown-core@6.3.0-edge.2

## 6.3.0-edge.1

### Minor Changes

- 44b885a: Harden governed artifacts, live collaboration, public guest sharing, and agent artifact tools (`NW-1` through `NW-6` plus adversarial security & correctness fixes):
  - **Server & Database Read/Write Security**: Register `PostRunView`-protected artifact, collection, and anchored conversation entities at module load (`MJCoreEntitiesServer`, `MJServer`) and in `agent-data-policy-guard`; fail closed on non-system SQL `Aggregates` and smart-cache/differential/fast-path bypasses in `MJCore` (`ProviderBase`) & `GenericDatabaseProvider`; harden `MJCollectionEntityServer` reparenting (`CanDelete` + `oldParentId`/`newParentId` `CanEdit`), collection ancestry cascading, grantee self-delete ("Leave shared item"), owner-scoped `ListArtifactGuestShareLinks` query (with `artifact:read` API key scope enforcement), and `RealtimeClientSessionResolver` `AuthorizeSessionAccess` magic-link IDOR enforcement.
  - **Public Guest Sharing & Viewer Sandboxing (`NW-1`)**: Add `MJArtifactGuestShareLink` migration (`V202611161958`) binding Frozen `ArtifactVersion` records to native anonymous `resource-share` `MagicLinkInvite` records (`MagicLinkService`, `POST /magic-link/redeem`, RS256 JWKS `#token=` + `ResolveGuestArtifactSnapshot`, with dormant `PublicLink` marked `@deprecated` via metadata), fail-closed HMAC frozen snapshot verification (`SnapshotVerified === true` required for `.pptx` export), `ComponentArtifactViewerPlugin` server + client fail-closed gates in `GuestSnapshotMode`, dual-field `EmbeddedArtifacts` inspection/scrubbing, nonce-scoped `PrintHtmlInSandboxedIframe` (`allow-modals allow-scripts` without `allow-same-origin`), raster image/whiteboard sandboxed print, URL scheme validation in `LibraryRemoteDrivePane`, and `[GuestSnapshotMode]` offline viewer isolation across Docs, Slides, and Sheets.
  - **Agent Artifact Tools (`create_artifact` `InitialOperations` & `NW-3`–`NW-6`)**: Forward and atomically execute `initialOperations` / `InitialOperations` in `ArtifactToolManager.handleCreateArtifactTool` (both persisted and in-memory modes); enforce `ValidateEmbeddedArtifactAccess` when accepting document suggestions; wire production `RegisterServerArtifactFileBytesLoader` / `RegisterClientArtifactFileBytesLoader` and preserve `File`-mode `.xlsx` configuration metadata across suggestion/comment edits; enforce most-restrictive `ProtectedRanges` evaluation; and fix `NW-3` suggestion anchors/tabs and `NW-6` viewer initialization races (`ViewMode`, `NavigationAnchor`, Whiteboard selection/navigation).
  - **CI, Standards, Documentation & Test Coverage**: Resolve all `check:guards`, `check:standards`, `check:dynamic-replace`, `check:codegen-tail`, `check:esm`, and `mj sync validate` checks; sync Docs/Slides/Sheets tool counts (`26 / 29 / 47`); and expand unit, HappyDOM, and live integration (`IT170`, `IT171`) coverage.

### Patch Changes

- 44f7869: Wave 4.2a Angular idle CPU, FK record-name microtask coalescing, `AngularGraphQLDataProvider` background transport hook, and O(1) streaming markdown:
  - `@memberjunction/graphql-dataprovider`: coalesce concurrent `GetEntityRecordName` cache misses within a microtask tick into a single batched `GetEntityRecordNames` query, add framework-neutral `ExecuteInBackgroundScope` hook on `GraphQLDataProvider` around WebSocket setup/watchdogs/subscriptions/timers, and support pre-constructed or `ClassFactory`-registered provider subclasses in `SetupGraphQLClient` and `ConnectGraphQLClient`.
  - `@memberjunction/ng-shared-generic`, `@memberjunction/ng-bootstrap`, `@memberjunction/ng-workspace-initializer`, `@memberjunction/ng-realtime-widget`: add `@RegisterClass(GraphQLDataProvider)` `AngularGraphQLDataProvider` + `SetupAngularGraphQLClient` / `ConnectAngularGraphQLClient` delegating `ExecuteInBackgroundScope` to `NgZone.runOutsideAngular` so WebSocket traffic never triggers spurious Angular change-detection ticks while keeping `@memberjunction/graphql-dataprovider` 100% framework-agnostic.
  - `@memberjunction/ng-markdown`: memoize `Marked` configuration in `MarkdownService` and incrementally render only the uncommitted tail block in `MarkdownComponent` during streaming (`O(1)` per chunk instead of `O(N^2)` full-document re-parse and `innerHTML` replacement).
  - `@memberjunction/ng-base-forms`: replace unconditional 200ms `NgZone` dirty-state `setInterval` polling in `MjRecordFormContainerComponent` with event-driven `FormFieldEditCoordinator` + `BaseEntity` listeners and an edit-mode-only `runOutsideAngular` fallback; normalize UUID case comparison and sequence-guard async FK name lookups in `MjFormFieldComponent`.
  - `@memberjunction/ng-entity-viewer`: defer `RecycleBinChipComponent` deleted-record count queries via `IntersectionObserver` until the chip enters the viewport and project only `Fields: ['RecordID']` with `SkipTotalRowCount: true`.
  - `@memberjunction/ng-explorer-core`: detach `ChangeDetectorRef` for hidden/stacked tabs, off-DOM cached components, and inactive dual-region layouts while keeping active and visible side-by-side Golden Layout split-pane tabs live.
- Updated dependencies [346a8d6]
  - @memberjunction/markdown-core@6.3.0-edge.1
  - @memberjunction/ai-diagrams@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- @memberjunction/ai-diagrams@6.3.0-edge.0
- @memberjunction/markdown-core@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 56d7614: Follow-up improvements for interactive architecture diagrams (`@memberjunction/ai-diagrams` and `@memberjunction/ng-markdown`):
  - Keep the diagram stage at full width when the side inspector opens (`scroll-padding-right` + `::after` spacer) and scroll clicked or jumped-to nodes and edges into view so the panel never covers the selected element.
  - Render edges underneath nodes with a roving `tabindex` (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`), scope lit marker IDs per diagram instance in Light DOM, and animate comet flow and node arrival glows on user selection or trace (stopping on clear for WCAG 2.2.2 compliance, while respecting sequence message order, upstream + downstream traces, and disconnected cycles).
  - Repair smartypants-mangled CSS custom properties inside `<svg><style>`, provide SVG presentation fallbacks, and deduplicate `DIAGRAM_CSS`.
  - Support `mj-diagram` JSON code fences in `<mj-markdown>` with deferred `@memberjunction/ai-diagrams` loading, chunk-load error guards, and async render/destroy race guards, and register `Render Architecture Diagram` and `Get Architecture Diagram Reference` on `Sage` and `Infographic Agent`.
- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.

### Patch Changes

- 0b509c0: Open inline markdown links in a new browser tab by default in `@memberjunction/ng-conversations` (`target="_blank"` with `rel="noopener noreferrer"`), and add an `OpenLinksInNewTab` `@Input()` on `MarkdownComponent`, `ConversationChatAreaComponent`, `MessageListComponent`, `MessageItemComponent`, `RealtimeSessionOverlayComponent`, and `RealtimeSessionThreadComponent` so hosts can override the behavior.
- 09c7d57: `<mj-markdown>` images can be capped by the host with the `--mj-markdown-image-max-height` CSS custom property (unset: no cap, as before), and a new `ImageClicked` output reports a clicked or keyboard-activated image (not one inside a link; images stay inert unless the output is bound). The conversation message item binds it and opens the image in the chat's existing image viewer, the same way an attachment thumbnail opens. The image viewer's Download opens a cross-origin image in a new tab instead of navigating the app away (browsers ignore `download` across origins).
- c271ddf: `<mj-markdown>` re-renders when a PascalCase input changes (`[Data]`, `[EnableHtml]`, ...), not only its deprecated camelCase alias. MathML detection no longer matches custom elements such as `<math-field>`.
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

- Updated dependencies [62857b4]
- Updated dependencies [56d7614]
- Updated dependencies [ae0a662]
- Updated dependencies [e69634e]
- Updated dependencies [80905a1]
  - @memberjunction/ai-diagrams@6.2.0
  - @memberjunction/markdown-core@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 56d7614: Follow-up improvements for interactive architecture diagrams (`@memberjunction/ai-diagrams` and `@memberjunction/ng-markdown`):
  - Keep the diagram stage at full width when the side inspector opens (`scroll-padding-right` + `::after` spacer) and scroll clicked or jumped-to nodes and edges into view so the panel never covers the selected element.
  - Render edges underneath nodes with a roving `tabindex` (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`), scope lit marker IDs per diagram instance in Light DOM, and animate comet flow and node arrival glows on user selection or trace (stopping on clear for WCAG 2.2.2 compliance, while respecting sequence message order, upstream + downstream traces, and disconnected cycles).
  - Repair smartypants-mangled CSS custom properties inside `<svg><style>`, provide SVG presentation fallbacks, and deduplicate `DIAGRAM_CSS`.
  - Support `mj-diagram` JSON code fences in `<mj-markdown>` with deferred `@memberjunction/ai-diagrams` loading, chunk-load error guards, and async render/destroy race guards, and register `Render Architecture Diagram` and `Get Architecture Diagram Reference` on `Sage` and `Infographic Agent`.
- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.

### Patch Changes

- 0b509c0: Open inline markdown links in a new browser tab by default in `@memberjunction/ng-conversations` (`target="_blank"` with `rel="noopener noreferrer"`), and add an `OpenLinksInNewTab` `@Input()` on `MarkdownComponent`, `ConversationChatAreaComponent`, `MessageListComponent`, `MessageItemComponent`, `RealtimeSessionOverlayComponent`, and `RealtimeSessionThreadComponent` so hosts can override the behavior.
- Updated dependencies [62857b4]
- Updated dependencies [56d7614]
- Updated dependencies [e69634e]
  - @memberjunction/ai-diagrams@6.2.0-edge.8
  - @memberjunction/markdown-core@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- @memberjunction/markdown-core@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- 09c7d57: `<mj-markdown>` images can be capped by the host with the `--mj-markdown-image-max-height` CSS custom property (unset: no cap, as before), and a new `ImageClicked` output reports a clicked or keyboard-activated image (not one inside a link; images stay inert unless the output is bound). The conversation message item binds it and opens the image in the chat's existing image viewer, the same way an attachment thumbnail opens. The image viewer's Download opens a cross-origin image in a new tab instead of navigating the app away (browsers ignore `download` across origins).
  - @memberjunction/markdown-core@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- c271ddf: `<mj-markdown>` re-renders when a PascalCase input changes (`[Data]`, `[EnableHtml]`, ...), not only its deprecated camelCase alias. MathML detection no longer matches custom elements such as `<math-field>`.
  - @memberjunction/markdown-core@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- ae0a662: Markdown now renders math: TeX the way language models write it (`$…$` and `\(…\)` inline, `$$…$$` and `\[…\]` for display) and MathML markup, including the prefixed `<mml:math>` that JATS article XML uses.
  - **markdown-core:** a new `CreateMathExtension` recognizes the math and emits a `code.mj-math` placeholder holding the TeX (a `math` / `mathBlock` token on the AST path). It is tokenized first, so `_` and `*` inside a formula no longer become emphasis, and smartypants leaves its quotes and dashes alone. Single dollars follow Pandoc's rule, so prices stay prices ("$5 and $10", "$5-$10"), and `\[…\]`/`\(…\)` count only around something that reads as TeX, so escaped brackets like "\[1\]" stay brackets. MathML elements (`<math>` or `<mml:math>`) are matched whole, emitted with their prefixes removed, and kept away from markdown, so pretty-printed formulas don't turn into code blocks or emphasis. On by default; `enableMath: false` turns it off.
  - **ng-markdown:** `MarkdownService.RenderMath(container)` typesets the placeholders with KaTeX as MathML, which browsers lay out natively, so hosts need no KaTeX stylesheet or fonts. KaTeX is loaded on first use, like Mermaid, so documents without math never download it. `<mj-markdown>` calls it after render (new `EnableMath` input). TeX that KaTeX can't parse, or that defines macros, stays visible as source; user sizes are capped. The sanitizer now allows MathML (DOMPurify's MathML profile, plus `columnalign`/`columnspacing`, which its list misspells or lacks). Chrome ignores MathML's `mathvariant` and `columnalign`, so styled letters are spelled with Unicode math characters (\mathbf{E} as 𝐄, \mathbb{R} as ℝ) and the stylesheet aligns `aligned`/`cases` columns.
  - **ng-chat:** typesets math in its messages (`RenderMath` after `parse()`).
  - **mobile-app:** shows math as its source, without delimiters, until mobile has a typesetter.

- Updated dependencies [ae0a662]
  - @memberjunction/markdown-core@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- @memberjunction/markdown-core@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- @memberjunction/markdown-core@6.2.0-edge.2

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

- Updated dependencies [80905a1]
  - @memberjunction/markdown-core@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- @memberjunction/markdown-core@6.2.0-edge.0

## 6.1.0

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- b895f92: Angular DOM unit-testing — Phase 4 (gates, guardrails & spec hygiene). Dev-only; no runtime change.
  - **`test:types` spec type-check gate**: each DOM-testing package gains a
    `"test:types": "tsc --noEmit -p tsconfig.spec.json"` script, run as a cached turbo task in CI
    before the vitest suite (both the affected and full-suite paths). Closes the Phase-3 hole where
    vitest/esbuild's transpile-only path let real spec type errors (broken `import type` paths,
    `Subject`-vs-`EventEmitter`) ride green until the `ngc` build failed.
  - **DOM-spec placement guard** (`scripts/check-dom-spec-placement.mjs`, fast pre-build CI step):
    fails when a `*.dom.test.ts` sits inside `__tests__/`, where a dual-preset package silently runs
    it in neither vitest project. Its one real finding — `ng-markdown`'s service DOM spec — was
    relocated next to its source (test-file move only).
  - Fixes the pre-existing latent 2-args-of-3 `MCPDashboardComponent` constructor call in the
    dashboards node test (the gate's prerequisite).
  - **Anti-pattern lint** (`scripts/check-spec-antipatterns.mjs`, CI): bans vacuous assertions,
    skipped specs, blanket schemas, and `any`/`as never` casts in `*.dom.test.ts`. Enabling it drove
    the spec-hygiene cleanup across `ng-agent-requests` / `ng-query-viewer` / `ng-scheduling` /
    `ng-agents` / `ng-record-changes` (blanket schemas → explicit child stubs; `as never` → typed
    doubles) and the Explorer specs (real DOM clicks instead of handler calls, SVG prototype-patch
    teardown, typed context doubles).
  - **Explorer DOM coverage gate**: `classify-explorer-components.mjs --min 85` in CI — a testable
    Explorer component shipped without a DOM spec now fails the PR.

- e93f221: The mermaid engine loads when a diagram exists, not on every render.

  `markdown.service.ts` imported `mermaid` statically and ran `initializeMermaid()` _before_ the block-count check, so every markdown render in every host paid for a diagram engine most documents never use. Both guards already existed — the component gates on `enableMermaid && hasMermaid`, and `renderMermaid()` already early-returned on zero blocks — the engine was simply being loaded above both of them. It now finds the blocks first and imports the engine only if there are any.

  Measured with esbuild `--splitting --format=esm` over the built `dist/public-api.js`, walking the metafile graph from the entry and counting only chunks reachable by **static** edges:

  |                   | before   | after                 |
  | ----------------- | -------- | --------------------- |
  | eager, raw        | 2.421 MB | **1.439 MB** (−40.6%) |
  | eager, gzipped    | 0.509 MB | **0.313 MB** (−38.5%) |
  | eager chunk count | 18       | 2                     |

  Both remaining eager chunks contain zero mermaid-family inputs. Nothing was removed — the deferred half grows by the same amount, plus 2 KB for one extra chunk boundary.

  A failed chunk load never degrades silently: it logs the cause, tags every block it was going to render with `.mermaid-error`, and shows the existing red box (built from `--mj-status-error` tokens) captioned "Diagram engine failed to load", with the diagram source still readable underneath. A per-diagram render failure routes through the same helper with a distinct message, because a missing chunk and an unparseable diagram are different problems. `loadMermaid()` clears its cached promise and rethrows, so a later render retries.

  `MarkdownService`'s public surface is unchanged — only private members moved.

- 10cbc60: Markdown renderer: close the cross-site scripting vectors found by the first full CodeQL scan, with sanitization moved to the service so every consumer gets it.
  - **Sanitization now happens in `MarkdownService.parse()`**, with DOMPurify (HTML + SVG profiles), unless `enableJavaScript` opts out. Previously only the component sanitized, with a hand-written deny-list that missed `</script >`-style end tags, unlisted `on*` handlers and `data:` URLs. Any consumer that binds `parse()` output to `innerHTML` directly is now covered too; `sanitizeHtml()` is public for consumers that build HTML themselves.
  - **What survives, deliberately**: structural HTML, inline styles, data attributes, inline SVG, a leading `<style>` block, heading ids (including ones like `title` or `location` that DOMPurify's DOM-clobbering guard would otherwise strip), `target` on links (with `rel="noopener noreferrer"` enforced), and same-document `<use href="#id">` sprite references. **What does not**: `<script>`, `on*` handlers, `javascript:`/`vbscript:`/`data:` link and script URLs, `<iframe>`, `<object>`, `<embed>`, `<base>`, `<foreignObject>`, external `<use>` references, and SMIL `<animate>`/`<set>` (they can rewrite `href`).
  - **Code-block unwrapping is inert.** With `enableHtml`, HTML that marked miscoded into a code block was rebuilt by assigning `innerHTML` on an element of the live document, which fires image error handlers before any sanitizer runs. The nodes are now built in a `<template>` of the inert parser document, which also keeps a leading `<style>`.
  - **The post-render SVG sanitizer** removes every `on*` attribute, blocks `javascript:`, `vbscript:` and `data:` on all URL attributes after stripping the characters browsers ignore, and keeps only same-document `<use>` references.
  - Where no DOM is available, passthrough markup is escaped to text rather than trusted.

  New dependency: `dompurify ^3.3.0`.

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [2197110]
  - @memberjunction/markdown-core@6.1.0

## 6.1.0-edge.7

### Patch Changes

- @memberjunction/markdown-core@6.1.0-edge.7

## 6.1.0-edge.6

### Patch Changes

- b915983: Align the Angular toolchain on the current 21.x patch line: framework packages 21.1.3 → 21.2.22,
  CLI/builders 21.1.3 → 21.2.23, CDK 21.1.3 → 21.2.14, ng-packagr → 21.2.7, PrimeNG 21.1.1 → 21.1.9.

  This is a patch-level move inside the supported Angular 21 LTS line, not a framework migration.
  It closes every open Angular security advisory on the repository — fifteen distinct GHSAs
  (i18n and template-sanitizer XSS bypasses, service-worker header leakage and credential
  stripping, HttpTransferCache cross-request leakage, and formatDate/number-format DoS), all fixed
  in 21.2.19 or earlier — which together accounted for 438 of the 749 open Dependabot alerts.

  Every published `@memberjunction/ng-*` package's `@angular/*` peer range moves from `^21.1.3`
  (or `^21.0.0`) to `^21.2.22`, so consumers must be on at least that patch. The era-6 platform
  manifest in `release-lines.json` records the new pin; era 5 (the certified 5.51 line) is
  unchanged.

  Also moves the exact `@angular/*` runtime pins that 23 libraries carried in `dependencies`
  into caret `peerDependencies` (adding the missing peers on `ng-react`), so a consumer on any
  in-range Angular 21.2.x build gets a single Angular copy instead of a nested second runtime, and
  drops the unused `primeng` peer from `ng-base-forms` (nothing in the repo imports PrimeNG).

- 10cbc60: Markdown renderer: close the cross-site scripting vectors found by the first full CodeQL scan, with sanitization moved to the service so every consumer gets it.
  - **Sanitization now happens in `MarkdownService.parse()`**, with DOMPurify (HTML + SVG profiles), unless `enableJavaScript` opts out. Previously only the component sanitized, with a hand-written deny-list that missed `</script >`-style end tags, unlisted `on*` handlers and `data:` URLs. Any consumer that binds `parse()` output to `innerHTML` directly is now covered too; `sanitizeHtml()` is public for consumers that build HTML themselves.
  - **What survives, deliberately**: structural HTML, inline styles, data attributes, inline SVG, a leading `<style>` block, heading ids (including ones like `title` or `location` that DOMPurify's DOM-clobbering guard would otherwise strip), `target` on links (with `rel="noopener noreferrer"` enforced), and same-document `<use href="#id">` sprite references. **What does not**: `<script>`, `on*` handlers, `javascript:`/`vbscript:`/`data:` link and script URLs, `<iframe>`, `<object>`, `<embed>`, `<base>`, `<foreignObject>`, external `<use>` references, and SMIL `<animate>`/`<set>` (they can rewrite `href`).
  - **Code-block unwrapping is inert.** With `enableHtml`, HTML that marked miscoded into a code block was rebuilt by assigning `innerHTML` on an element of the live document, which fires image error handlers before any sanitizer runs. The nodes are now built in a `<template>` of the inert parser document, which also keeps a leading `<style>`.
  - **The post-render SVG sanitizer** removes every `on*` attribute, blocks `javascript:`, `vbscript:` and `data:` on all URL attributes after stripping the characters browsers ignore, and keeps only same-document `<use>` references.
  - Where no DOM is available, passthrough markup is escaped to text rather than trusted.

  New dependency: `dompurify ^3.3.0`.
  - @memberjunction/markdown-core@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- e93f221: The mermaid engine loads when a diagram exists, not on every render.

  `markdown.service.ts` imported `mermaid` statically and ran `initializeMermaid()` _before_ the block-count check, so every markdown render in every host paid for a diagram engine most documents never use. Both guards already existed — the component gates on `enableMermaid && hasMermaid`, and `renderMermaid()` already early-returned on zero blocks — the engine was simply being loaded above both of them. It now finds the blocks first and imports the engine only if there are any.

  Measured with esbuild `--splitting --format=esm` over the built `dist/public-api.js`, walking the metafile graph from the entry and counting only chunks reachable by **static** edges:

  |                   | before   | after                 |
  | ----------------- | -------- | --------------------- |
  | eager, raw        | 2.421 MB | **1.439 MB** (−40.6%) |
  | eager, gzipped    | 0.509 MB | **0.313 MB** (−38.5%) |
  | eager chunk count | 18       | 2                     |

  Both remaining eager chunks contain zero mermaid-family inputs. Nothing was removed — the deferred half grows by the same amount, plus 2 KB for one extra chunk boundary.

  A failed chunk load never degrades silently: it logs the cause, tags every block it was going to render with `.mermaid-error`, and shows the existing red box (built from `--mj-status-error` tokens) captioned "Diagram engine failed to load", with the diagram source still readable underneath. A per-diagram render failure routes through the same helper with a distinct message, because a missing chunk and an unparseable diagram are different problems. `loadMermaid()` clears its cached promise and rethrows, so a later render retries.

  `MarkdownService`'s public surface is unchanged — only private members moved.

- Updated dependencies [2197110]
  - @memberjunction/markdown-core@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- @memberjunction/markdown-core@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- @memberjunction/markdown-core@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- @memberjunction/markdown-core@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
  - @memberjunction/markdown-core@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- b895f92: Angular DOM unit-testing — Phase 4 (gates, guardrails & spec hygiene). Dev-only; no runtime change.
  - **`test:types` spec type-check gate**: each DOM-testing package gains a
    `"test:types": "tsc --noEmit -p tsconfig.spec.json"` script, run as a cached turbo task in CI
    before the vitest suite (both the affected and full-suite paths). Closes the Phase-3 hole where
    vitest/esbuild's transpile-only path let real spec type errors (broken `import type` paths,
    `Subject`-vs-`EventEmitter`) ride green until the `ngc` build failed.
  - **DOM-spec placement guard** (`scripts/check-dom-spec-placement.mjs`, fast pre-build CI step):
    fails when a `*.dom.test.ts` sits inside `__tests__/`, where a dual-preset package silently runs
    it in neither vitest project. Its one real finding — `ng-markdown`'s service DOM spec — was
    relocated next to its source (test-file move only).
  - Fixes the pre-existing latent 2-args-of-3 `MCPDashboardComponent` constructor call in the
    dashboards node test (the gate's prerequisite).
  - **Anti-pattern lint** (`scripts/check-spec-antipatterns.mjs`, CI): bans vacuous assertions,
    skipped specs, blanket schemas, and `any`/`as never` casts in `*.dom.test.ts`. Enabling it drove
    the spec-hygiene cleanup across `ng-agent-requests` / `ng-query-viewer` / `ng-scheduling` /
    `ng-agents` / `ng-record-changes` (blanket schemas → explicit child stubs; `as never` → typed
    doubles) and the Explorer specs (real DOM clicks instead of handler calls, SVG prototype-patch
    teardown, typed context doubles).
  - **Explorer DOM coverage gate**: `classify-explorer-components.mjs --min 85` in CI — a testable
    Explorer component shipped without a DOM spec now fails the PR.
  - @memberjunction/markdown-core@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/markdown-core@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/markdown-core@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/markdown-core@5.50.0

## 5.49.0

### Patch Changes

- @memberjunction/markdown-core@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [a101255]
  - @memberjunction/markdown-core@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/markdown-core@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/markdown-core@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/markdown-core@5.45.1

## 5.45.0

### Patch Changes

- @memberjunction/markdown-core@5.45.0

## 5.44.0

## 5.43.0

## 5.42.0

## 5.41.0

## 5.40.2

## 5.40.1

## 5.40.0

## 5.39.0

### Patch Changes

- 5b4102c: Fix raw HTML blocks split by a blank line rendering as an escaped code block.

  Embedded raw HTML in markdown (e.g. a Skip PRD `## Mockup` section) is meant to be a single HTML block, but CommonMark ends an HTML block at the first blank line; the following indented (4+ space) markup is then tokenized as an indented code block and shown as escaped text — a "black box" of raw markup (often a leading `<!-- ... -->` comment) instead of the intended HTML.

  `MarkdownService` now applies a `marked` `processAllTokens` hook (`createHtmlBlockRepairExtension`) that reclassifies the misparsed `code` token back to an `html` token. It only fires when the token is an indented code block (no language — fenced ` ``` ` examples are untouched), starts with an HTML tag/comment, and is adjacent to an `html` token (the signature of a split HTML block), so prose, fenced code examples, and standalone indented code render unchanged.

## 5.38.0

## 5.37.0

## 5.36.0

## 5.35.0

## 5.34.1

## 5.34.0

### Patch Changes

- b03bfb4: Replace hardcoded colors with semantic design tokens across Angular components and shared styles, restoring correct dark-mode behavior and enabling white-labeling. Also maps the System Diagnostics PerfMon chrome (background, borders, text, controls) to MJ semantic tokens so the panel adapts to the active theme; series colors stay categorical.
- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.

## 5.33.0

## 5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes

## 5.30.1

## 5.30.0

## 5.29.0

## 5.28.0

## 5.27.1

## 5.27.0

## 5.26.0

## 5.25.0

## 5.24.0

## 5.23.0

## 5.22.0

## 5.21.0

## 5.20.0

## 5.19.0

## 5.18.0

### Patch Changes

- de310bc: markdown darkmode fix

## 5.17.0

## 5.16.0

## 5.15.0

## 5.14.0

## 5.13.0

## 5.12.0

### Patch Changes

- a57b8d5: Migrate all hardcoded CSS colors to design tokens for dark mode and white-label support. Introduces `--mj-*` semantic CSS custom properties in `_tokens.scss` with full `[data-theme="dark"]` overrides. Migrates 1,544 of 1,659 hardcoded hex values (93%) across 72+ CSS files to semantic tokens. Adds logo token system (`--mj-logo-mark`, `--mj-logo-color`) for themeable branding. Fixes dark mode theming for CodeMirror, AG Grid v35, and Kendo popups. No API or behavioral changes — CSS only.
- e87d153: design tokens phase 1

## 5.11.0

## 5.10.1

## 5.10.0

## 5.9.0

## 5.8.0

## 5.7.0

## 5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes

## 5.4.1

## 5.4.0

## 5.3.1

## 5.3.0

## 5.2.0

## 5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

## 4.4.0

## 4.3.1

## 4.3.0

## 4.2.0

## 4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

## 3.4.0

## 3.3.0

## 3.2.0

## 3.1.1

## 3.0.0

## 2.133.0

## 2.132.0

## 2.131.0

## 2.130.1

### Patch Changes

- 0dcb9cb: no migration

## 2.130.0

## 2.129.0

## 2.128.0

### Patch Changes

- 0863f85: no migration

## 2.127.0

## 2.126.1

## 2.126.0

### Minor Changes

- 389183e: migration
