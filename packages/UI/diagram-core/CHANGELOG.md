# @memberjunction/diagram-core

## 6.3.0-edge.8

### Minor Changes

- 71c6988: Add Editable Custom ERDs (Feature A) and Live Data-Bound Entity & Org-Chart Diagrams (Feature B) on v2 Library Diagrams (`application/vnd.mj.diagram+json`, zero new DB tables):
  - Pure-L0 `@memberjunction/diagram-core` ERD capture, zero-movement `ComputeIncrementalErdLayout`, `DiffErdSchemaDrift`, undoable `ApplyErdSchemaRefreshToDocument`, two-layer `ReconcileLiveDataBinding`, shared `BuildProjectedLiveDiagramDocument`, crow's-foot edge markers, PNG export, and dedicated frozen-scene renderer.
  - React 19 (`@memberjunction/diagram-react`) L1R/L2R parity (`<MJDiagramStudio />`, `<SchemaEntityPicker />`, `<SchemaDriftBanner />`, `<LiveRecordPreviewCard />`, `<LiveBindingPicker />`, `useLiveDiagramBindings`, `useErdSchemaDrift`).
  - Angular L2A–L4A (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts` `DiagramArtifactViewerPlugin`, `@memberjunction/ng-entity-relationship-diagram` `Save as Editable Diagram`, wired across Entity Admin, Database Designer, and Entity Form ERD).
  - Strict viewer-scoped RLS + FLS + anti-oracle server resolver (`DiagramLiveDataService` & GraphQL `ResolveDiagramLiveBinding` / `ResolveDiagramErdMetadata`), Yjs CRDT live-row smuggling guards, HMAC-signed frozen snapshot redaction in `DocumentLiveBlockEngine`, canonical `Diagram` artifact type metadata, dual-platform SQL/PG integration tests, and core guides powered by ICF (`more-cheese`) examples.

### Patch Changes

- 40bc8ae: Extract the Visio/Lucidchart obstacle-avoiding orthogonal routing engine, label-aware hierarchical auto-layout, viewport fit math, and deep-cloning undo/redo history from `@memberjunction/ng-flow-editor` into the new framework-agnostic L0/L1 `@memberjunction/diagram-core` package (`@memberjunction/diagram-core` + `@memberjunction/diagram-core/dom` + semantic token `diagram-canvas.css`), adding curved/straight routers, spatial route caching, alignment/distribution/snap guides, swimlanes/groups, and SVG/Mermaid/JSON export. Expose a generic `<mj-diagram-canvas>` Angular wrapper in `@memberjunction/ng-flow-editor` and delegate all flow-editor routing, layout, viewport, and history services cleanly to `@memberjunction/diagram-core`.
- Updated dependencies [e1a17be]
- Updated dependencies [5460078]
- Updated dependencies [be9072d]
- Updated dependencies [7d98275]
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
