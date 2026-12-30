# @memberjunction/ng-diagram-studio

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
