# MJ Diagrams — Whiteboard & Knowledge Graph Synergy Guide

This guide documents the cross-surface synergy architecture connecting **MJ Diagrams** (`@memberjunction/diagram-core`, `@memberjunction/ng-diagram-studio`), **MJ Whiteboard** (`@memberjunction/whiteboard-core`, `@memberjunction/ng-whiteboard`), and **Knowledge Hub Semantic Graphs** (`@memberjunction/display-core`, `@memberjunction/ng-graph-view`, `@memberjunction/ng-dashboards`).

All capabilities ship with **zero database schema migrations**, strict **L0 → L1 → L2 → L3 → L4** layering, semantic `--mj-*` design tokens (light and dark safe), and viewer-scoped authorization on every read, embed, freeze, and artifact creation path.

---

## 1. Native Whiteboard Diagram & Workflow Widgets

### L0 Data Model & Broker (`@memberjunction/whiteboard-core`)

- **`WhiteboardArtifactItem`** (`Kind: 'artifact'`) extends `WhiteboardItemBase` with `ArtifactID`, `ArtifactType` (`'Diagram' | 'Workflow'`), `Mode` (`'Live' | 'Frozen'`), optional `VersionID`, `PageID`, `Title`, verified block reference, and finite `X`, `Y`, `W`, `H`.
- Every kind switch (`ItemBounds`, `compact`, `describe`, JSON validation, parse/save/restore, copy, patch/translate/resize, page operations, selection deltas, tool roster, HTML/SVG export, and `@memberjunction/artifacts-core`'s `document-whiteboard.ts` normalization) handles `Kind: 'artifact'` explicitly and never falls back to generic HTML.
- **`WhiteboardWidgetBroker`** registers native factories keyed by trusted leaf type (`Diagram` / `Workflow`) via `WhiteboardWidgetTarget`, reusing `RequestMount`, `Send`, `OnMounted`, `OnReady`, `OnActions`, `OnState`, `OnReply`, `OnContentReloading`, `OnUnmounted`, `ReleaseMount`, and `Dispose`.
- Bounded protocol enforcement caps widget state at 4,000 characters, replies at 8,000 characters, and 5 steps, exposing only authorized structural actions (`fit`, `focusElement`, `goToPage`, `open`, `refresh`, explicit `freeze`/`edit`).

### L2A / L3A Board & Conversations Mounting

- **`<mj-whiteboard-board>`** (`@memberjunction/ng-whiteboard`) accepts a native widget template slot and emits host intent — zero authenticated content or privileges ever enter the sandboxed HTML `<iframe>` bridge.
- **`WhiteboardArtifactSessionService`** & **`WhiteboardDiagramWidgetComponent`** (`@memberjunction/ng-conversations`) provide viewer-scoped subscriptions deduplicated by `(Provider, Viewer, ArtifactID, VersionID, PageID)` with reference counting and immediate teardown on permission revocation.
- Frozen or explicitly enabled fallbacks verify host-bound signatures (`BuildBlockIdentityBinding`) and mask all live data cards (`"Restricted card"`).
- Card-to-card connectors and drag snapping delegate to `@memberjunction/diagram-core` (`ResolveEndpoint`, obstacle-aware orthogonal routing, `ComputeAlignmentGuides`), producing identical `PathD` and final arrow tangents in both live DOM and SVG export.

---

## 2. Knowledge Graph 1-Click "Send Subgraph to MJ Diagram"

### Strict Layering Boundary

| Layer | Package | Responsibility |
|---|---|---|
| **L0** | `@memberjunction/display-core` | Pure `SanitizeAuthorizedGraphNode`, `SanitizeAuthorizedGraphEdge`, `ExtractAuthorizedGraphSubset`, and `ConvertGraphSubsetToDiagram` (deterministic ID collision remapping, semantic cluster groups with `--mj-*` accent tokens, collision detection & cluster-aware `ComputeHierarchicalLayout` fallback for tight force/circular/hierarchy coordinates, `AutoSizeDiagramGroups`, `NormalizeDiagramDocument`). |
| **L1** | `@memberjunction/display-core/dom` | `MJGraphController` keyboard (`Shift+Space`, `Ctrl/Cmd+A`, `Escape`) and pointer (`Shift/Ctrl/Cmd+Click`) multiselect plus keyboard-focusable SVG edge selection (roving `tabindex`, Arrow navigation, `Enter`/`Space` activation, `BeforeGraphEdgeSelect` / `AfterGraphEdgeSelect`). |
| **L1A** | `@memberjunction/ng-graph-view` | `<mj-graph-view>` opt-in `[EnableSendToDiagram]` toolbar trigger, accessible scope preview dialog (`role="dialog"`) with title-input autofocus on open and trigger-focus restoration on Escape/Cancel, showing scope, editable title, node/edge/cluster counts, and cancelable `(BeforeSendToDiagram)` / `(SendToDiagramRequested)` events carrying strictly allowlisted DTOs. Zero MJ runtime or `ng-conversations` imports. |
| **L2A** | `@memberjunction/ng-data-viewer` | `<mj-graph-data-renderer>` keeps `[EnableSendToDiagram]` **opt-in** (`false` by default) and preserves multi-selection across `SelectedKeys` updates while forwarding `SelectionChange`. |
| **L4A** | `@memberjunction/ng-dashboards` | `SemanticGraphExplorerComponent` & `GraphDiagramCreationService` reauthorize the selected graph, concepts, edges, and synthetic chunk/grounding endpoints (UUID or non-UUID) under `ProviderToUse.CurrentUser` (failing closed on query errors before persisting), notify the user when created counts differ from the preview, invoke `LibraryCreationService.CreateCustomTextArtifact` with scoped `CollectionID` & `EnvironmentID`, coalesce concurrent double-clicks, and deep-link explicitly to the `'Library'` nav item via `NavigationService` with safe navigation retries. |

### Selection Scope Precedence

1. **Multi-selection (≥ 2 visible nodes)** — selected visible nodes plus their visible induced edges only.
2. **Selected edge (visible endpoints)** — both endpoints and that single edge.
3. **Single selected node** — its visible 1-hop neighborhood.
4. **No selection** — all `FilteredNodes` and `VisibleEdges` matching current search and category filters.

### Security & Provenance Guarantees

- **Closed allowlist:** Only `ID`, `Label`, `Category`, approved visible `ParentID`, finite `X`/`Y`, `SourceID`, `TargetID`, direction/line style, and edge labels cross into `@memberjunction/display-core`. Raw `Data`, `ProvenanceChunks`, `Groundings`, `Conflicts`, `Specification`, and `Description` are never copied.
- **Reauthorization at creation:** For persisted `MJ: Graphs` records, `GraphDiagramCreationService` re-queries `MJ: Graphs`, `MJ: Graph Concepts`, and `MJ: Graph Edges` as `ProviderToUse.CurrentUser` before building the Diagram JSON. Revoked graphs fail closed (`GraphDiagramAuthorizationError`), and individually revoked concepts/edges are stripped before cluster auto-sizing and serialization.
- **Idempotent navigation retry:** Double-clicks coalesce onto one in-flight creation promise. If `NavigationService` fails to open Library after persistence succeeds, the UI retains the created `ArtifactID` and `VersionNumber` so **"Retry Open in Library"** reopens the exact same artifact without creating a duplicate.
