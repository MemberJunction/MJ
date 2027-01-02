# @memberjunction/ai-diagrams

## 6.3.0-edge.9

### Minor Changes

- ca5e5af: Introduce the MJ Diagrams 4th office pillar and unify Workflow Studio visual overlays across MemberJunction with zero database schema migrations:
  - **L0/L1 Diagram Engine & Isolated Multi-Format Codecs (`@memberjunction/diagram-core`, `./formats`, `./dom`)**: Schema version 2 multi-page/multi-layer `DiagramDocument`, shared immutable `BuildDiagramScene` and concrete palette resolver (`ResolveDiagramExportTheme`), deterministic vector SVG and multi-page vector PDF writers, browser `@2x` Canvas 2D PNG export (`PNG_BROWSER_ONLY` server guard), cancellable module Web Worker layout runner, and XXE/ZIP-bomb-hardened `.vsdx`, `.drawio`, `.lucid`, 5-dialect Mermaid, and SVG import/export.
  - **CRDT Collaboration, Frozen FLS Projection & Opt-In Tool Inheritance (`@memberjunction/artifacts-core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/server`, `@memberjunction/ai-agents`, `@memberjunction/ai-core-plus`)**: Leaf `RoomKind: 'diagram' | 'workflow'` rooms with keyed `Y.Map` roots, deterministic `MaterializeDiagram` repair, selective undo, `ProjectDiagramForFreeze` card masking (`"Restricted card"`) and Workflow secret stripping, typed `Mutates`/`Permission` tool definitions, `DiagramToolLibrary`, opt-in immediate-parent inheritance (`JSON -> Diagram -> Workflow`), and `Diagram Builder` AI skill + Realtime `ArtifactWorkspace` presence.
  - **Standalone Studio, 4-Pillar Library & Unified Workflow Studio (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-workflow-studio`, `@memberjunction/ng-flow-editor`, `@memberjunction/ng-conversations`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-core-entity-forms`, `@memberjunction/workflow-studio-core`)**: New L2A `<mj-diagram-studio>`, registered `DiagramArtifactViewerPlugin`, 4-pillar Library Create (`Docs · Sheets · Slides · Diagrams`) and connected-drive transfer, Workflow lifted visual overlays (`AIAgent.TypeConfiguration.diagram`), decorative annotation palette, concise 2–5 word connector pills (`EdgesByPathID[*].Label`), and refreshed class-registration manifests.
  - **All 15 Shipped MJ Core Flow Agents & Documentation (`metadata/agents/`, `metadata/CLAUDE.md`, `guides/`)**: Upgraded all 8 C1–C8 Core Workflows and all existing shipped Flow agents with TB vertical layouts, shaded phase zones, decision diamonds, callout annotations, crisp connector pills, and 100% compiler equivalence (preserving User Onboarding's unreachable `Permission Denied - Employees` baseline), plus permanent Shipped Workflow Visual Quality SOP and updated guides.

### Patch Changes

- Updated dependencies [2109c11]
- Updated dependencies [a043941]
- Updated dependencies [a753621]
- Updated dependencies [ca5e5af]
- Updated dependencies [2fb1a39]
- Updated dependencies [9dac291]
  - @memberjunction/diagram-core@6.3.0-edge.9

## 6.3.0-edge.8

## 6.3.0-edge.7

## 6.3.0-edge.6

## 6.3.0-edge.5

## 6.3.0-edge.4

## 6.3.0-edge.3

## 6.3.0-edge.2

## 6.3.0-edge.1

## 6.3.0-edge.0

## 6.2.0

### Minor Changes

- 56d7614: Follow-up improvements for interactive architecture diagrams (`@memberjunction/ai-diagrams` and `@memberjunction/ng-markdown`):
  - Keep the diagram stage at full width when the side inspector opens (`scroll-padding-right` + `::after` spacer) and scroll clicked or jumped-to nodes and edges into view so the panel never covers the selected element.
  - Render edges underneath nodes with a roving `tabindex` (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`), scope lit marker IDs per diagram instance in Light DOM, and animate comet flow and node arrival glows on user selection or trace (stopping on clear for WCAG 2.2.2 compliance, while respecting sequence message order, upstream + downstream traces, and disconnected cycles).
  - Repair smartypants-mangled CSS custom properties inside `<svg><style>`, provide SVG presentation fallbacks, and deduplicate `DIAGRAM_CSS`.
  - Support `mj-diagram` JSON code fences in `<mj-markdown>` with deferred `@memberjunction/ai-diagrams` loading, chunk-load error guards, and async render/destroy race guards, and register `Render Architecture Diagram` and `Get Architecture Diagram Reference` on `Sage` and `Infographic Agent`.
- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.

### Patch Changes

- 62857b4: Tests: raise the wall-clock ceiling on the two "rejects pathological input quickly" checks from 250 ms to 2000 ms. They guard against quadratic comparison, not machine speed, and failed the v6.2.0-edge.8 publish gate at 807 ms on a CI runner.

## 6.2.0-edge.8

### Minor Changes

- 56d7614: Follow-up improvements for interactive architecture diagrams (`@memberjunction/ai-diagrams` and `@memberjunction/ng-markdown`):
  - Keep the diagram stage at full width when the side inspector opens (`scroll-padding-right` + `::after` spacer) and scroll clicked or jumped-to nodes and edges into view so the panel never covers the selected element.
  - Render edges underneath nodes with a roving `tabindex` (`ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`), scope lit marker IDs per diagram instance in Light DOM, and animate comet flow and node arrival glows on user selection or trace (stopping on clear for WCAG 2.2.2 compliance, while respecting sequence message order, upstream + downstream traces, and disconnected cycles).
  - Repair smartypants-mangled CSS custom properties inside `<svg><style>`, provide SVG presentation fallbacks, and deduplicate `DIAGRAM_CSS`.
  - Support `mj-diagram` JSON code fences in `<mj-markdown>` with deferred `@memberjunction/ai-diagrams` loading, chunk-load error guards, and async render/destroy race guards, and register `Render Architecture Diagram` and `Get Architecture Diagram Reference` on `Sage` and `Infographic Agent`.
- e69634e: Add interactive architecture diagrams. `@memberjunction/ai-diagrams` validates an MJ Diagram spec (workflow, lifecycle, sequence, dataflow), renders a self-contained SVG whose colors come from `--mj-*` design tokens, and mounts a click-to-inspect viewer with path tracing. New CoreActions `Render Architecture Diagram` and `Get Architecture Diagram Reference`, with `Data Visualization` skill and `Research Report Writer` agent metadata. `@memberjunction/ng-markdown` upgrades embedded diagrams in place, and the `@memberjunction/ng-artifacts` SVG viewer shows every SVG artifact sanitized with `MarkdownService.SanitizeHtml` and inside a shadow root, so the artifact's own CSS stays in the preview. The viewer's `SafeSvgContent` property is removed.

### Patch Changes

- 62857b4: Tests: raise the wall-clock ceiling on the two "rejects pathological input quickly" checks from 250 ms to 2000 ms. They guard against quadratic comparison, not machine speed, and failed the v6.2.0-edge.8 publish gate at 807 ms on a CI runner.
