# @memberjunction/ng-diagram-studio

## 6.3.0-edge.9

### Minor Changes

- ca5e5af: Introduce the MJ Diagrams 4th office pillar and unify Workflow Studio visual overlays across MemberJunction with zero database schema migrations:
  - **L0/L1 Diagram Engine & Isolated Multi-Format Codecs (`@memberjunction/diagram-core`, `./formats`, `./dom`)**: Schema version 2 multi-page/multi-layer `DiagramDocument`, shared immutable `BuildDiagramScene` and concrete palette resolver (`ResolveDiagramExportTheme`), deterministic vector SVG and multi-page vector PDF writers, browser `@2x` Canvas 2D PNG export (`PNG_BROWSER_ONLY` server guard), cancellable module Web Worker layout runner, and XXE/ZIP-bomb-hardened `.vsdx`, `.drawio`, `.lucid`, 5-dialect Mermaid, and SVG import/export.
  - **CRDT Collaboration, Frozen FLS Projection & Opt-In Tool Inheritance (`@memberjunction/artifacts-core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/server`, `@memberjunction/ai-agents`, `@memberjunction/ai-core-plus`)**: Leaf `RoomKind: 'diagram' | 'workflow'` rooms with keyed `Y.Map` roots, deterministic `MaterializeDiagram` repair, selective undo, `ProjectDiagramForFreeze` card masking (`"Restricted card"`) and Workflow secret stripping, typed `Mutates`/`Permission` tool definitions, `DiagramToolLibrary`, opt-in immediate-parent inheritance (`JSON -> Diagram -> Workflow`), and `Diagram Builder` AI skill + Realtime `ArtifactWorkspace` presence.
  - **Standalone Studio, 4-Pillar Library & Unified Workflow Studio (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-workflow-studio`, `@memberjunction/ng-flow-editor`, `@memberjunction/ng-conversations`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-core-entity-forms`, `@memberjunction/workflow-studio-core`)**: New L2A `<mj-diagram-studio>`, registered `DiagramArtifactViewerPlugin`, 4-pillar Library Create (`Docs · Sheets · Slides · Diagrams`) and connected-drive transfer, Workflow lifted visual overlays (`AIAgent.TypeConfiguration.diagram`), decorative annotation palette, concise 2–5 word connector pills (`EdgesByPathID[*].Label`), and refreshed class-registration manifests.
  - **All 15 Shipped MJ Core Flow Agents & Documentation (`metadata/agents/`, `metadata/CLAUDE.md`, `guides/`)**: Upgraded all 8 C1–C8 Core Workflows and all existing shipped Flow agents with TB vertical layouts, shaded phase zones, decision diamonds, callout annotations, crisp connector pills, and 100% compiler equivalence (preserving User Onboarding's unreachable `Permission Denied - Employees` baseline), plus permanent Shipped Workflow Visual Quality SOP and updated guides.

### Patch Changes

- 2fb1a39: Add distinct 16x16 SVG geometric shape icons for every diagram stencil and annotation across L0/L1/Angular/React palettes, deduplicate built-in Sticky Note and Callout entries so they appear exclusively under Annotations, refine canvas dot-grid contrast with semantic design tokens, and add a per-document `ShowGrid` canvas toggle persisted inside the Diagram JSON document, CRDT metadata, and frozen scene projections.
- 08f9c75: Add MJ Diagrams Studio (`<mj-diagram-studio>`), scoped Diagram CRDT presence, pure leaf capability and preview/messaging adapters, opt-in agent authorization policies, Explorer layout worker bootstrap, review/import/card/diff panels, and registered `DiagramArtifactViewerPlugin` with Workflow fallback precedence.
- Updated dependencies [2109c11]
- Updated dependencies [a043941]
- Updated dependencies [a753621]
- Updated dependencies [ca5e5af]
- Updated dependencies [2fb1a39]
- Updated dependencies [9dac291]
- Updated dependencies [ff885d9]
  - @memberjunction/diagram-core@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 71c6988: Add Editable Custom ERDs (Feature A) and Live Data-Bound Entity & Org-Chart Diagrams (Feature B) on v2 Library Diagrams (`application/vnd.mj.diagram+json`, zero new DB tables):
  - Pure-L0 `@memberjunction/diagram-core` ERD capture, zero-movement `ComputeIncrementalErdLayout`, `DiffErdSchemaDrift`, undoable `ApplyErdSchemaRefreshToDocument`, two-layer `ReconcileLiveDataBinding`, shared `BuildProjectedLiveDiagramDocument`, crow's-foot edge markers, PNG export, and dedicated frozen-scene renderer.
  - React 19 (`@memberjunction/diagram-react`) L1R/L2R parity (`<MJDiagramStudio />`, `<SchemaEntityPicker />`, `<SchemaDriftBanner />`, `<LiveRecordPreviewCard />`, `<LiveBindingPicker />`, `useLiveDiagramBindings`, `useErdSchemaDrift`).
  - Angular L2A–L4A (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts` `DiagramArtifactViewerPlugin`, `@memberjunction/ng-entity-relationship-diagram` `Save as Editable Diagram`, wired across Entity Admin, Database Designer, and Entity Form ERD).
  - Strict viewer-scoped RLS + FLS + anti-oracle server resolver (`DiagramLiveDataService` & GraphQL `ResolveDiagramLiveBinding` / `ResolveDiagramErdMetadata`), Yjs CRDT live-row smuggling guards, HMAC-signed frozen snapshot redaction in `DocumentLiveBlockEngine`, canonical `Diagram` artifact type metadata, dual-platform SQL/PG integration tests, and core guides powered by ICF (`more-cheese`) examples.

### Patch Changes

- Updated dependencies [40bc8ae]
- Updated dependencies [71c6988]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [9be51bb]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [a7c4ce5]
- Updated dependencies [02ec209]
- Updated dependencies [7d98275]
  - @memberjunction/diagram-core@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
