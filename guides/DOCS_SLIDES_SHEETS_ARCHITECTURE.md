# MemberJunction Docs, Sheets, Slides, Diagrams, Version Compare & Library Architecture Guide

This guide is the canonical architectural reference for MemberJunction's **4-pillar collaborative office suite (`MJ Docs · MJ Sheets · MJ Slides · MJ Diagrams`)** — plus specialized **Workflow Studio** and **MJ Media** — built on one shared Yjs CRDT, permission, live-block, and Library workspace foundation:

- **Real-Time Yjs CRDT Collaboration Core** (`MJ: Artifact Working States`, `ArtifactCollaborationServer` with leaf `RoomKind: 'text' | 'deck' | 'workbook' | 'workflow' | 'diagram'`, 30s idle TTL & server-enforced locks, `InMemoryYjsRoomRelay` / `RedisYjsRoomRelay`, distributed `RedisTicketReplayStore`, single-writer compaction lease, and delegated permission enforcement via `ArtifactPermissionEngine`)
- **Hierarchical Collection ACL & Guest External Sharing (`NW-1`, `NW-2`)** (Cycle-safe `ParentID` collection ACL inheritance with `'Defer'`, `MJ: Artifact Guest Share Links` linked to `MJ: Magic Link Invites` (`Kind: 'resource-share'`, `IdentityMode: 'anonymous'`), `/magic-link/redeem` → `/guest/artifact#token=<jwt>`, `ResolveGuestArtifactSnapshot`, viewer `DriverClass` allowlist + `FrozenProvenance` server verification, and Live-vs-Frozen drift banner)
- **Viewer-Scoped Live MJ Blocks & MS OLE Inline Artifacts** (`DocumentLiveBlockEngine`, `O5` freeze confirmation, and inline `Whiteboard` / cross-artifact `Sheet` chart embedding)
- **MJ Docs (`Markdown Document`)** with progressive-disclosure formatting chrome, in-place **WYSIWYG `<ins>`/`<del>` Suggesting Redlines** (`ComputeWordLevelDiff`, **Suggesting View / Clean Preview** toggle, paired Thread + Suggestion margin cards, granular hunk Accept/Reject, responsive drawer collapse), Yjs-backed `suggestions` proposals, anchored `DocBlock` threads (`NW-3`), and `.md` / `.docx` / `.pdf` import/export
- **MJ Slides (`Presentation`)** with a **fixed-coordinate logical slide canvas (`1280×720` 16:9 / `960×720` 4:3)** scaled uniformly via `ObserveStage` across Studio, 680px Explorer Slideover Drawer (auto-collapsed compact bottom miniature strip), Presenter View, Audience Popout, Offline HTML, Print/PDF, and 1:1 `9,525 EMU/px` `.pptx`; **16 editorial layouts**; **WCAG AA+ Brand Kit v2** tokens and surface-matched logos; **virtualized real miniature thumbnails**; **3-tier content fitting & overflow pagination**; per-slide Yjs CRDT co-editing; `O6` Presenter View freeze; **stage redlines & manual Suggest Edit composer**; anchored `SlideRegion` threads/suggestions (`NW-3`); and standards-compliant OpenXML `.pptx` export including native DrawingML charts (`ppt/charts/chartN.xml`) and external hyperlinks (`a:hlinkClick`)
- **MJ Sheets (`Excel Spreadsheet`)** with stable `RowID`/`ColumnID` formula compilation (`@RANGE`), **100+ function headless evaluator** including 2D dynamic arrays (`FILTER`, `UNIQUE`, `SORT`, `SORTBY`, `SEQUENCE`, `LET`, `LAMBDA`) with `#SPILL!` collision detection, merged cells (`MergeRanges`), conditional formatting, data validation, named ranges (`NW-4`), **in-cell `<del>`/`<ins>` suggestions with numeric delta badges & formula bar hint**, viewer-scoped `=MJ.QUERY` / `=MJ.VIEW` & `=MJ.AI` AST evaluation, native `.xlsx` DrawingML charts (`xl/charts/chartN.xml`), and Microsoft Excel Add-In custom functions
- **MJ Diagrams (`Diagram`, `application/vnd.mj.diagram+json`) & Unified Workflow Studio (`Workflow`, `ParentID: Diagram`)** — the 4th core office pillar powered by `@memberjunction/diagram-core` (`SchemaVersion: 2`, multi-page/multi-layer, shared `BuildDiagramScene`, vector SVG/PDF, `@memberjunction/diagram-core/formats` for `.vsdx`/`.drawio`/`.lucid`/5 Mermaid dialects/SVG), browser `@2x` PNG & module layout worker, standalone L2A `<mj-diagram-studio>` (`@memberjunction/ng-diagram-studio`), keyed `Y.Map` CRDT (`RoomKind: 'diagram'`) with deterministic `MaterializeDiagram` repair & selective undo, `DiagramToolLibrary` with opt-in immediate-parent inheritance & typed `Mutates`/`Permission` gates, masked frozen embed scenes (`ProjectDiagramForFreeze`, constant `"Restricted card"`, zero guest share), `Diagram Builder` AI skill + Realtime `ArtifactWorkspace` presence, and unified Workflow Studio visual overlays (`AIAgent.TypeConfiguration.diagram` TB layouts, shaded phases, callout notes, crisp 2–5 word edge pills, and zero execution drift; see [Diagram Core Guide](DIAGRAM_CORE_GUIDE.md))
- **Git-Style Visual Version Compare (`<mj-artifact-version-compare>`)** across Documents, Spreadsheets, Presentations, Interactive `ComponentSpec` artifacts, SQL Queries, and structured JSON/text
- **MJ Media (`Image Production`, `Video Production`, `Audio Production`)** — the 5th pillar of the MJ Docs Suite (`JSON -> Media -> { Image, Video, Audio Production }`), backed by generic **`MJ: Artifact Renditions`** (`FileID -> MJ: Files`, zero base64 in SQL), pure Yjs CRDT keyed `Y.Map` collaboration (`MediaProjectSpec`, integer tick timebase, fractional `OrderKey`, `<512 KiB`), Brand Kit `0/1/N/pinned` resolution policy, `ImageRegion` & `TimelineRange` `@Agent` comments + Suggesting View, `MediaToolLibrary` agent tools, standalone zero-Chromium FFmpeg `AudioBriefingRenderer`, `ImageProductionEngine`, reusable L2 `<mj-media-studio>`, and playable Docs/Slides inline embeds (see [MJ Media Studio Guide](MJ_MEDIA_STUDIO_GUIDE.md))
- **Top-Level `Library` Application, Stateless Connected Cloud Drives, & Bidirectional `ArtifactWorkspace` (`NW-6`)** (`Hub` + `Power Navigator` + `Full-Canvas Studio`, 7 AI Agent Client Tools, zero-`MJ: Files` remote drive browsing, Linked Drive Push/Pull/ETag sync, Multi-Artifact Synthesis, `Chat -> Library` & `Agent Activity` scoping)

---

## 1. End-to-End System Architecture

```mermaid
flowchart TD
    subgraph Explorer["MJ Explorer & Public Routes (@memberjunction/ng-explorer-core & @memberjunction/ng-conversations)"]
        LibApp["LibraryResource + LibraryWorkspaceComponent (Hub | Navigator | Full-Canvas Studio)"]
        RemoteDrive["LibraryRemoteDrivePaneComponent (Stateless Zero-MJ:Files Cloud Drives)"]
        ChatAct["ChatTasksResource ('Agent Activity' — Agent/Conversation Scoped)"]
        GuestComp["PublicArtifactGuestComponent (/guest/artifact — Magic Link Standalone Route)"]
    end

    subgraph Browser["Artifact Viewers, Collaboration & Diff (@memberjunction/ng-artifacts & @memberjunction/ng-conversations)"]
        Panel["ArtifactViewerPanelComponent (Toolbar, Save to Collection, Share, Compare)"]
        ShareModal["ArtifactShareModalComponent (Internal ACL + Guest Share Links)"]
        VerComp["ArtifactVersionCompareComponent (Visual | JSON-Tree | Unified | Split)"]
        Docs["MarkdownArtifactViewerComponent (MJ Docs + Word-Level Redlines + Suggest-Mode)"]
        Slides["SlideDeckArtifactViewerComponent (MJ Slides 16:9 Studio + Presenter)"]
        Sheets["SpreadsheetArtifactViewerComponent (MJ Sheets Multi-Tab + Dynamic Arrays + CF/Validation)"]
        CollabSvc["DocumentCollaborationService (Yjs CRDT + Awareness + Suggestions)"]
        PluginHost["ArtifactTypePluginViewerComponent (MS OLE Host)"]
        WbPlugin["WhiteboardArtifactViewerComponent (SupportsInlineEdit = true)"]
        WorkspaceCh["ArtifactWorkspaceChannel (Bidirectional Realtime Voice Surface)"]
    end

    subgraph Server["MJServer (@memberjunction/server)"]
        CollabSrv["ArtifactCollaborationServer (/collaboration/yjs — 30s TTL, Locks, CompactionQueue)"]
        Relay["IYjsRoomRelay + RedisTicketReplayStore (InMemory | Redis Cluster + Compaction Lease)"]
        GqlRes["DocumentCollaborationResolver & PublicGuestShareResolver (@Public)"]
        RestGuest["PublicGuestShareHandler (POST /guest-share/resolve)"]
        FileRes["ArtifactFileResolver (ArtifactPermissionEngine + FileStorageEngine Gate)"]
    end

    subgraph Core["Shared Engines & Agent Tool Libraries (@memberjunction/core-entities & @memberjunction/ai-agents)"]
        PermEng["ArtifactPermissionEngine (Collection Ancestry + Defer + ParentArtifactPermissionDelegate)"]
        LiveEng["DocumentLiveBlockEngine (Viewer RLS/FLS + IsServerSet Strip + O5 HMAC Freeze)"]
        SlideEng["SlideDeckEngine + SlideDeckPptxEngine (Layouts, Themes, O6 Freeze, .pptx + Charts)"]
        SheetEng["SpreadsheetEngine (100+ Formulas, Dynamic Arrays/#SPILL!, CF/Validation/Merges, .xlsx)"]
        Tools["13 BaseArtifactToolLibrary Subclasses + ArtifactToolManager + GovernedArtifactService"]
    end

    subgraph Database["SQL Server / PostgreSQL + Redis + MJStorage"]
        Art["MJ: Artifacts (DelegateEntityID, DelegateRecordID)"]
        Ver["MJ: Artifact Versions (Immutable Version Checkpoints)"]
        Work["MJ: Artifact Working States (YjsState VARBINARY(MAX) — API Locked Down)"]
        GuestTbl["MJ: Artifact Guest Share Links (TokenHash, ExpiresAt, RevokedAt — API Locked Down)"]
        Conv["MJ: Conversations (AnchorType = DocBlock | SlideRegion | SheetRange)"]
        Cloud["External Cloud Drives (GDrive, SharePoint/OneDrive, Dropbox, Box, S3, Azure)"]
    end

    LibApp --> Panel
    LibApp --> RemoteDrive
    RemoteDrive <-->|"GraphQLFileStorageClient (No MJ: Files rows)"| Cloud
    Panel --> ShareModal
    Panel --> VerComp
    Panel --> Docs & Slides & Sheets
    WorkspaceCh --> Panel
    Docs & Slides & Sheets --> CollabSvc
    Docs & Slides & Sheets --> PluginHost
    PluginHost --> WbPlugin
    CollabSvc <-->|"y-protocols/sync + awareness"| CollabSrv
    CollabSrv <--> Relay
    CollabSrv --> PermEng & Work & Ver
    GuestComp <-->|"Pre-Auth Token Resolve"| RestGuest & GqlRes
    RestGuest & GqlRes --> GuestTbl & LiveEng
    FileRes --> PermEng
    Tools --> LiveEng & SlideEng & SheetEng & WorkspaceCh
    PermEng --> Art
    Docs & Slides & Sheets --> Conv
```

---

## 2. Schema, Metadata & Permission Foundation (`O1`, `O2`, `O4`, `NW-1`, `NW-2`)

1. **`MJ: Artifact Working States` (`__mj.ArtifactWorkingState`) & `MJ: Artifact Guest Share Links` (`__mj.ArtifactGuestShareLink`) API Lockdown**:
   - Configured in `metadata/entities/.artifact-working-states-api-exclusion.json` with **`IncludeInAPI: true` (`1`)** so CodeGen generates strongly-typed `MJArtifactWorkingStateEntity` / `MJArtifactGuestShareLinkEntity` subclasses, GraphQL server schema entries, and Angular Explorer form components in lockstep — `.github/scripts/check-codegen-tail.mjs` requires **`subclasses === server === forms`** (`entity_subclasses.ts`, `generated.ts`, and `generated-forms.module.ts`), so forms **are** generated for CodeGen-tail parity rather than suppressed.
   - All five public row/CRUD API flags are disabled (`AllowAllRowsAPI: false` / `0`, `AllowCreateAPI: false` / `0`, `AllowUpdateAPI: false` / `0`, `AllowDeleteAPI: false` / `0`, `AllowUserSearchAPI: false` / `0`), alongside `AllowCaching: false`, `TrustServerCacheCompletely: false`, `TrackRecordChanges: false`, and `EntityRelationships` `DisplayInForm: false` / `BundleInAPI: false`.
   - `EntityPermission` for the `UI` role is **`0, 0, 0, 0`** (`CanRead`, `CanCreate`, `CanUpdate`, `CanDelete` all `false`), with `Developer`/`Integration` holding server-internal permissions only.
   - At runtime, `RegisterArtifactPostRunViewProtectedEntities()` (`packages/MJServer/src/generic/RegisterArtifactProtectedEntities.ts`) registers `RegisterPostRunViewProtectedEntity` (`ClientClauseScreen.AssertUnscopedRead` protection) and `EnsureArtifactWorkingStateReadHookRegistered` / `EnsureArtifactGuestShareLinkReadHookRegistered`, paired with `MJArtifactWorkingStateEntityServer`, `MJArtifactGuestShareLinkEntityServer`, and `ResolverBase` stored-row ACL checks. Working CRDT states persist exclusively through `ArtifactCollaborationServer` under the server `SystemUser` (`LastModifiedByUserID` tracking the editing user), and guest share records persist exclusively through `ArtifactGuestShareServerOperations` (`Artifact.CreateGuestShareLink` / `Artifact.RevokeGuestShareLink` / `Artifact.ResolveGuestShareLink`).
2. **Delegated Host Entity Permissions (`MJ: Artifacts.DelegateEntityID` + `DelegateRecordID`, `O4`) & Hierarchical Collection ACL (`NW-2`)**:
   - Enforced physically by `CK_Artifact_DelegateBinding`, guarded server-side by `MJArtifactEntityServer`, and decorated with `EntityField.EntityIDFieldName = "DelegateEntityID"` in `metadata/entities/.polymorphic-fk-entity-fields.json`.
   - Evaluated via `ArtifactPermissionEngine.Instance.ResolvePermissions(provider, artifactId, user)` (`packages/MJCoreEntities/src/engines/artifact-permission-engine.ts`), supporting:
     - **Direct & Delegated ACL (`MAX_DELEGATE_DEPTH = 8`)**: Evaluates owner rights, explicit `MJ: Artifact Permissions` grants, and `IArtifactPermissionDelegate` subclasses (`ParentArtifactPermissionDelegate` cascades host Docs/Slides/Sheets permissions to inline OLE children).
     - **Hierarchical Collection Ancestry (`ResolveCollectionAncestryPermissions`, `BuildReadableArtifactIdSet`, `NW-2`)**: Walks upward through `MJ: Collections.ParentID` with visited-set cycle detection so child collections inherit ancestor grants cleanly. Supports **`'Defer'`** permission delegation so collections or shares can defer resolution to parent/host rules without overriding higher-priority grants.
3. **API Scopes (`metadata/api-scopes/.artifact-scopes.json`)**:
   - Enforces granular scopes across server resolvers and collaboration routes: `artifact`, `artifact:read`, `artifact:edit`, `artifact:comment`, and **`artifact:share`** (required for internal permission updates and guest share link creation/revocation).
4. **Artifact Type Metadata (`metadata/artifact-types/.artifact-types.json`)**:

   | Artifact Type | `ContentType` | Viewer Plugin (`DriverClass`) | Agent Tool Library (`ToolLibraryClass`) |
   |---|---|---|---|
   | `Markdown Document` | `text/markdown` | `MarkdownArtifactViewerPlugin` | `DocumentToolLibrary` |
   | `Presentation` | `application/vnd.mj.presentation+json` | `SlideDeckArtifactViewerPlugin` | `SlideDeckToolLibrary` |
   | `Excel Spreadsheet` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | `SpreadsheetArtifactViewerPlugin` | `SpreadsheetToolLibrary` |
   | `Diagram` | `application/vnd.mj.diagram+json` | `DiagramArtifactViewerPlugin` | `DiagramToolLibrary` |
   | `Whiteboard` | `application/json` | `WhiteboardArtifactViewerPlugin` | `WhiteboardToolLibrary` |

---

## 3. Real-Time Yjs Collaboration Service (`ArtifactCollaborationServer`, `O2`, `O3`, `NW-5`)

Located in `packages/MJServer/src/collaboration/`:

- **`ArtifactCollaborationServer.ts`**:
  - Handles WebSocket upgrades on `ApiRoute('/collaboration/yjs')` (`?artifactId=<uuid>&ticket=<nonce>`).
  - Authenticates connections with single-use HMAC-SHA256 tickets (`MJ_ARTIFACT_COLLAB_HMAC_SECRET >= 32 bytes`, failing closed if unset), Origin checks, and `artifact:read`/`artifact:edit` scope validation. Browser clients remain read-only until remote `syncStep2` finishes (`HasCompletedInitialSync`).
  - **Idle Room TTL (`DEFAULT_IDLE_ROOM_TTL_MS = 30_000`) & Lock Retention**: Idle rooms are evicted after **30 seconds** (`30_000 ms`) once empty, **unless `Room.HasActiveLocks` is `true`**, keeping active region-lock metadata (`set_lock` / `release_lock`) alive across brief reconnects.
  - **Binary Frame Read-Only & Lock Enforcement**: Read-only clients (`CanEdit === false`) cannot mutate `room.Doc`. Client WebSocket updates attempting to mutate server-protected `meta` map entries (such as lock tables) are rejected server-side so region locks set by agents or owners are enforced authoritatively.
  - **Serialized Compaction (`CompactionQueue`)**: Each room executes version checkpoints sequentially through a per-room `CompactionQueue` so concurrent last-client disconnect, explicit checkpoint save, and server-side agent mutation compactions never race or lose updates.
  - **Spoof-Proof Live Agent Presence (`C3`)**: Server-reserved client IDs (`[0x70000000, 0x7fffffff]`, tracked in `ProtectedAgentClientIDs`) emit `enter -> working -> settled -> exit` awareness states (150 ms coalesce, 8 s working->settled decay, 60 s expiry). Client attempts to spoof `isAgent: true` or protected IDs are stripped/dropped server-side.
- **Distributed Multi-Instance Scaling (`YjsRoomRelay.ts`, `NW-5`)**:
  - **Tenant-Scoped Room Keys**: Rooms key by `${providerKey}::${NormalizeUUID(artifactId)}` so multi-tenant or multi-provider deployments never collide.
  - **`RedisTicketReplayStore` (`packages/MJServer/src/index.ts`)**: When a shared Redis cache is configured, `ArtifactCollaborationServer.Instance.SetTicketReplayStore(new RedisTicketReplayStore(sharedCache))` enforces atomic single-use ticket redemption (`SET ... PX ... NX`) across all MJAPI cluster nodes (no sticky-session assumption required for ticket verification).
  - **`RedisYjsRoomRelay`**: Relays binary Yjs sync/awareness frames, tracks live cluster peers via **Redis ZSETs (`HasRoomPeers`)**, and acquires a **single-writer Redis compaction lease** before flushing checkpoints so duplicate compactions cannot run across pods.

---

## 4. Live MJ Blocks, Freeze Semantics & Guest External Sharing (`O5`, `NW-1`)

### 4.1 Viewer-Scoped Live MJ Blocks (`DocumentLiveBlockEngine`)

Located in `packages/MJCoreEntities/src/custom/DocumentLiveBlockEngine.ts`:

- Supports 5 `BaseDocumentBlock` handlers: `EntityView`, `SavedQuery`, `DashboardPart`, `InteractiveComponent`, and `Artifact`.
- **Zero-Trust Execution**: Evaluates `RunView` / `RunQuery` under the viewing user's `UserInfo`, strips `IsServerSet` and `SERVER_ONLY_RUN_QUERY_PARAMS` parameters (`StripServerOnlyRunQueryParams`), and enforces Field-Level Security (`ProjectEntityValueRowsForUser`).
- **HMAC-Signed Frozen Snapshots (`FreezeBlock`)**: Freezes `Mode: 'Frozen'` snapshots with `MJ_FROZEN_BLOCK_HMAC_SECRET` (`>= 32` bytes), stamping `FrozenAt`, `FrozenByUserID`, `FrozenByUserName`, `SecurityWarningAcknowledged: true`, and `SnapshotContentHash: 'hmac-sha256:<hex>'`. Verification runs strictly server-side via `VerifyFrozenBlockSnapshot`.

**Configuration and export**

Document synthesis keeps an existing H1 anywhere in the body, even after introductory text. It ignores headings inside code fences and block directives. When needed, it inserts the title after frontmatter.

The live block tool validates the source before insertion. Dashboard parts require both a dashboard ID and a part ID. Docs and Slides preserve both IDs. The generic frame requires a verified snapshot for a dashboard part. Sheets rejects dashboard parts as live table sources.

Configure compares the dialog with its opening values and applies only edited fields to the latest descriptor. Confirming an unchanged dialog leaves concurrent edits alone. Conflicting source edits require reopening the dialog. The workbook picker validates sheet and chart choices against the pinned version until the operator switches to latest. Switching workbooks clears the previous pin and selections. Changing a saved query in Docs or Sheets clears the old query ID and parameters. Changing the title keeps the original query parameters, chart settings, pinned version, sheet selection, dashboard part and frozen state. Changing the source invalidates the old snapshot. Inline spreadsheets and whiteboards have distinct artifact types.

`RunDocumentExportPreflight` treats unverified frozen snapshots and denied or failed executions as errors. Strict Markdown, printable HTML and Word exports reject duplicate block identifiers and require execution results for live data and inline embeds. Strict export checks the execution’s `DescriptorFingerprint` or equivalent source fields, including filters and query parameters. A link needs no data execution. The viewer binds results to the current descriptor, viewer, provider and request. It reads inline ranges, charts and whiteboards from the authorized artifact version. If a block shows two rows from a result of 357, print and Word disclose both counts. Strict export rejects the sample unless `AllowSampledData` is set, in which case preflight reports a warning.

Each export verifies frozen data and captures the reader's projection before preflight, independent of cached live results. Word uses that same projection for tables, charts, block metadata and matching descriptors in comments and revisions. Document, block and selection copies use the Markdown download projection. Outside fenced examples, malformed directives fail strict export. Permissive export replaces the entire directive with a notice, through end of file if necessary. A signature alone cannot authorize access to entity fields. Blocked data is omitted from custom properties and Markdown downloads. Non-strict Word and print show the reason in place of the unavailable data.

Library transfer also projects frozen blocks for Markdown, DOCX and ODT. When it detects snapshot data in the document or original archive, it regenerates the document so old rows and images cannot pass through from the archive. Regeneration can change formatting. Clean exports remove historical comments and revisions. Markup exports project both sides of each revision and the text of comments before generating new review parts.

### 4.2 Guest External Sharing (`NW-1`, Unified on MJ Magic Link Auth)

Allows authorized owners/editors (`CanShare` + `artifact:share` scope) to share read-only **Frozen** artifact links with external recipients through native MJ Magic Link (`Kind: 'resource-share'`, `IdentityMode: 'anonymous'`):

- **Server Operations (`packages/MJServer/src/operations/ArtifactGuestShareServerOperations.ts`)**:
  - Delegates opaque link issuance, expiration, revocation, `MaxUses`, and per-redemption audit telemetry (`MJ: Magic Link Redemptions`) to `MagicLinkService` (`MJ: Magic Link Invites` scoped to `'Magic Link Baseline'`, `'Artifacts'` resource type, and `ResourceID = ArtifactID`).
  - Stores only an immutable binding row in `MJ: Artifact Guest Share Links` (`ID`, `MagicLinkInviteID`, `ArtifactID`, `ArtifactVersionID`, `CreatedByUserID`, `Label`) pinning the exact shared `ArtifactVersionID`.
  - **Frozen-Only & Allowlist Invariant**: Validates that the artifact's `DriverClass` is on `SAFE_GUEST_SHARE_DRIVER_CLASSES` (excluding executable `ComponentArtifactViewerPlugin` and binary `File` mode) and verifies all document live blocks, slide regions, spreadsheet `LiveTables`, `=MJ.*` formulas, and dual-field `EmbeddedArtifacts` (`FrozenSnapshot` + `InlineContentJSON`) are strictly Frozen before creating or resolving a share link. Returns `ShareUrlPath` pointing to `/magic-link/redeem?token=...`.
- **Magic Link Redemption & Scoped GraphQL Resolution**:
  - **Magic Link Redemption (`/magic-link/redeem`)**: Validates and consumes one use of the opaque link, mints a short-lived RS256 session JWT (`mj_magic_link: true`, `mj_identity_mode: 'anonymous'`, `mj_scopes: [{ inviteId, kind: 'resource-share', resourceType: 'Artifacts', resourceId }]`), and 302-redirects to `/guest/artifact#token=<sessionJwt>` (or `/guest/artifact?mlError=<code>`).
  - **Authenticated GraphQL (`packages/MJServer/src/resolvers/PublicGuestShareResolver.ts`)**: `ResolveGuestArtifactSnapshot: PublicArtifactGuestShareResult!` (requires a valid Magic Link `anonymous` `resource-share` JWT scoped to `Artifacts`; checks invite status/expiry, active inviter status, version pin, viewer allowlist, and `FrozenProvenance` server verification via `MJ_FROZEN_BLOCK_HMAC_SECRET`).
  - **Owner Listing (`ListArtifactGuestShareLinks`)**: Enforces `CheckAPIKeyScopeAuthorization('artifact:read', ...)` and `CanShare || CanDelete`, joining active link bindings with their backing `MJ: Magic Link Invites`.
- **Standalone Frontend Route & Drift Detection**:
  - `STANDALONE_ROUTE_PATHS` (`packages/Angular/Explorer/explorer-app/src/lib/standalone-routes.ts`) registers `/guest/artifact` so `MJMagicLinkProvider` ingests `#token=<jwt>` into `sessionStorage`, strips the hash fragment from the URL, and mounts `PublicArtifactGuestComponent` (`packages/Angular/Explorer/explorer-core/src/lib/public-guest/public-artifact-guest.component.ts`) over the Magic-Link-authenticated `ResolveGuestArtifactSnapshot` query without an OAuth redirect or token-in-path exposure.
  - Binds `[DriverClass]` and `[PreVerifiedFrozenSnapshots]` on `<mj-artifact-viewer-panel>` / `<mj-artifact-type-plugin-viewer>` (`ComponentArtifactViewerComponent` fails closed when `GuestSnapshotMode === true`) so verified frozen blocks display **HMAC Verified Snapshot** provenance badges, while unverified snapshots fail closed (`[data-testid="unverified-snapshot-banner"]`) alongside a **Live vs. Frozen drift banner** when the artifact has newer versions.
  - `<mj-artifact-share-modal>` (`ArtifactShareModalComponent` in `@memberjunction/ng-conversations`) surfaces internal user/role grants and Magic-Link-backed guest share creation/revocation.

### 4.3 Compliance Audit Logging (`Artifact.LogComplianceAudit`)

- **Remote Operation & Server Helper (`packages/MJCoreEntities/src/custom/operations/ArtifactComplianceAuditOperation.ts`, `packages/MJServer/src/operations/ArtifactComplianceAuditHelper.ts`)**:
  - `ArtifactComplianceAuditServerOperation` (`'Artifact.LogComplianceAudit'`) and `WriteArtifactComplianceAudit` record immutable `MJ: Audit Logs` entries linked to `EntityID = MJ: Artifacts`, `RecordID = ArtifactID`, and authoritative `artifactVersionId` inside `Details` JSON.
  - Server operations log block freezes, guest share creation/revocation, and exports internally; direct client callers are restricted to allowlisted types (`'Artifact Exported'` requiring `'Read'`, `'Artifact Guest Share Link'` requiring `'Share'`, `'Artifact Connected Drive Sync'` requiring `'Edit'`) with bounded `Summary` (`<= 1000` chars) and `Details` (`<= 16_384` bytes).

---

## 5. "MS OLE" Inline Artifact Blocks & Whiteboard Inline Editing

- `BaseArtifactViewerPluginComponent` (`@memberjunction/ng-artifacts`) exposes `SupportsInlineEdit: boolean` (default `false`) and `@Output() ContentCommitted = new EventEmitter<string>()`.
- `WhiteboardArtifactViewerComponent` (`@memberjunction/ng-conversations`) sets `SupportsInlineEdit = true`, rendering `<mj-whiteboard-snapshot>` in read-only mode and mounting `<mj-realtime-whiteboard-host [State]="EditableBoardState" [ShowFocusToggle]="false">` in-place when editing inline, committing JSON via `ContentCommitted`.
- Inline child artifacts automatically attach `DelegateEntityID` (`MJ: Artifacts`) and `DelegateRecordID` (`hostArtifact.ID`) so ACL stays locked to the host artifact.

---

## 6. Server-Side Agent Tool Libraries & Realtime `ArtifactWorkspace` (`NW-3`, `NW-4`, `NW-6`)

Located in `packages/AI/Agents/src/artifact-tools/`, **13 registered `BaseArtifactToolLibrary` subclasses** register on `MJGlobal.Instance.ClassFactory`. Every invocation receives `ArtifactToolExecutionContext` (`contextUser`, `actorUserId`, `ownerUserId`, `isEditor`, `provider`, `artifactId`, `agentRunId`, `agentName`, `resolveArtifactId`, `resolveVersionId`), serializes through `GovernedArtifactService.Instance.WithArtifactLock`, validates `expectedRevisionHash` optimistic concurrency, enforces ReDoS-safe regex guards (`CompileSafeUserRegex`, `ExecuteSafeRegexBatchWithRecovery`), and respects server-enforced `set_lock` / `release_lock` region locks.

`ArtifactToolManager` exposes 6 workspace tools (`create_artifact`, `open_artifact`, `list_workspace_artifacts`, `create_synthesized_artifact`, `refresh_and_snapshot_artifact`, `reload_artifact`) regardless of whether initial `inputArtifacts` was empty, and records touched collaborative artifacts in `ExecuteAgentResult.touchedArtifacts`.

| Library Class | Artifact Type | Tools | Highlights |
|---|---|---|---|
| `DocumentToolLibrary` | `Markdown Document` | 30 | `get_full`, structural blocks/sections/tables, `insert_live_block`, `embed_artifact_block`, `mutate_markdown_table`, `upsert_frontmatter`, `set_lock`/`release_lock`, NW-3 comments & `propose_suggestion`/`review_suggestion`/`list_suggestions` |
| `SlideDeckToolLibrary` | `Presentation` | 29 | `get_full`, slides/regions/speaker notes/themes, `generate_deck_from_markdown`, `duplicate_region`, `align_distribute_regions`, `batch_mutate_slides`, `set_lock`/`release_lock`, NW-3 comments & suggestions (`list_suggestions`) |
| `SpreadsheetToolLibrary` | `Excel Spreadsheet` | 47 | `get_full`, workbook/range/row/col/sheet CRUD, `upsert_live_table`, `refresh_live_tables`, `upsert_chart`, `embed_artifact`, `sort_and_filter`, **NW-4** `merge_cells`/`unmerge_cells`, `upsert_conditional_format`/`delete_conditional_format`, `upsert_validation_rule`/`delete_validation_rule`, `upsert_named_range`/`delete_named_range`, `set_lock`/`release_lock`, NW-3 comments & suggestions (`list_suggestions`) |
| `WhiteboardToolLibrary` | `Whiteboard` | 8 | `get_full`, `get_board_summary`, `list_elements`, `upsert_nodes`, `connect_nodes`, `add_sticky_notes`, `delete_elements`, `auto_layout` |
| *9 Additional File/Data Libraries* | Snapshot, `.docx`, `.xlsx`, PDF, CSV, JSON, Search, Text, Binary | 2–9 each | `DataSnapshotToolLibrary` (9), `DocxToolLibrary` (6), `ExcelToolLibrary` (6), `PDFToolLibrary` (5), `CSVToolLibrary` (4), `JSONToolLibrary` (5), `SearchResultSetToolLibrary` (6, RLS on `followSourceLink`), `TextToolLibrary` (3), `GenericBinaryToolLibrary` (2) |

*(See [`packages/AI/Agents/docs/ARTIFACT_TOOLS_GUIDE.md`](../packages/AI/Agents/docs/ARTIFACT_TOOLS_GUIDE.md) for every exact tool name and parameter schema.)*

**Synthesis and tool validation**

Document synthesis keeps the design preset in leading YAML frontmatter and inserts the heading below it. Spreadsheet links must match the supplied source catalog, including worksheet, chart and range. Only verified chart links count toward `LinkedChartCount`. Check `Warnings` for stripped references or unstructured fallback text.

Sheets accepts header/row input or structured worksheets with typed cells, styles, charts, names, merges, pane settings, sizing, validation and conditional formatting. Inspect warnings for rejected live bindings, `MJ.*` calls, malformed values and formula errors. To bind live data, use the governed tools. `insert_live_block` rejects unsupported display and chart types. `upsert_chart` rejects unsupported types or ranges without a usable dataset.

### 6.1 Bidirectional `ArtifactWorkspace` & Atomic Live Sheets (`NW-6`)

- **`ArtifactWorkspaceChannel` (`@memberjunction/ng-conversations`) & `ArtifactWorkspaceChannelServer` (`@memberjunction/ai-agents`)**:
  - Realtime voice/co-agents operate Docs, Slides, Sheets, and Whiteboards beside the call via `open`, `focus`, `show_version`, `refresh`, `close`, **`navigate_to_anchor`** (`{ artifactId?, sheet?, range?, slideNumber?, elementId?, heading?, blockId?, highlightMs? }`), and **`set_view_mode`** (`{ artifactId?, mode: 'edit' | 'suggest' | 'diff' | 'present' }`), wired directly between `<mj-realtime-artifact-workspace-surface>` and `<mj-artifact-viewer-panel>` (`[viewMode]`, `[navigationAnchor]`, `(selectionChanged)` -> `ReportSelectionAnchor` -> `OnUserSelectionChanged` -> `EmitSelectionDelta` -> `selection_changed`, plus `version_changed` notifications).
- **Atomic `v1` Live Sheets (`packages/Angular/Explorer/dashboards/src/shared/live-sheet-client-tool.helper.ts`)**:
  - `CreateLiveSheetFromQuery`, `AppendQueryToLiveSheet`, and `CreateLiveSheetFromView` (in Query Browser and Data Explorer) materialize bound live tables immediately as atomic `v1` `Excel Spreadsheet` artifacts (passing `InitialOperations` to `__CreateGovernedArtifact`) — computing headers, `rowCount`, and `BoundingRange` (`=SUM(...)` ready) and focusing the sheet inside `ArtifactWorkspace` when a realtime call is active.

### 6.2 Scheduled Living Reports (`Refresh and Snapshot Artifact`, GraphQL Schedule UI & `P0-16` Digest Stability)

- **`RefreshAndSnapshotArtifactAction` (`__RefreshAndSnapshotArtifact` in `packages/Actions/CoreActions/src/custom/utilities/refresh-and-snapshot-artifact.action.ts`, metadata `.refresh-and-snapshot-artifact.json`) -> `GovernedArtifactService.Instance.RefreshAndSnapshotArtifact(...)`**:
  - Acquires the artifact lock (`WithArtifactLock`), hydrates active Yjs room state if open, re-evaluates live `DocumentLiveBlockEngine` blocks, `SpreadsheetEngine.RefreshLiveTables`, and `=MJ.*` custom functions (`FreezeRefreshedBlocks`, `ForceRefreshFrozen`, `ForceSaveIfUnchanged`), and compares the refreshed payload against the baseline digest.
  - Only persists a new `MJ: Artifact Versions` checkpoint (and `.xlsx` binary when `ContentMode === 'File'`) if content or evaluated data actually changed (or `ForceSaveIfUnchanged: true`), optionally posting a summary to an owned `MJ: Conversations` thread (`PostToConversation` + `verifyConversationOwnership`).
  - **`P0-16` Digest Stability**: `canonicalizeWorkbookForDigest` (using `SpreadsheetEngine.Instance.SerializeWorkbook(wb, { preserveTimestamps: true })` and zeroing `UpdatedAt` and `LiveTables[*].LastRefreshedAt`) and `canonicalizeDeckForDigest` (zeroing `UpdatedAt` across deck and slides) ensure unchanged Sheets, Decks, and Docs deterministically return `changed: false` (`NO_CHANGES`) with zero spurious timestamp-churn versions.
- **Browser Living Report Refresh & Scheduling (`DocumentCollaborationResolver`, `LivingReportScheduleHelpers`, `ActionScheduledJobDriver`, `<mj-artifact-viewer-panel>`)**:
  - Because `UI` roles hold read-only entity access on `MJ: Scheduled Jobs`, editable Docs, Slides, and Sheets surface toolbar **Refresh Live Data** (`RefreshLivingArtifact`) and **Living Report Schedule** (`GetArtifactLivingReportSchedule`, `UpsertArtifactLivingReportSchedule`, `DeleteArtifactLivingReportSchedule`) controls backed by server-enforced `ArtifactPermissionEngine` (`CanEdit` / `CanRead`) checks.
  - Server schedule helpers (`packages/MJServer/src/collaboration/LivingReportScheduleHelpers.ts`) resolve `ActionScheduledJobDriver` (`3B94DD43-E961-4D85-B7F4-B6783D748766`) and `__RefreshAndSnapshotArtifact` (`A4D18C20-5B3E-4C1A-9E8F-100000000001`), validate canonical IANA timezones (via `Intl.supportedValuesOf('timeZone')`) and `cron-parser` cadence (`CronExpressionHelper.GetMinIntervalMs(..., 128) >= 5 minutes`, rejecting infinite/impossible crons and expressions `> 120` chars), permit `ValueType: 'Static'` parameters exclusively without duplicate `ArtifactID` bindings, enforce strict schedule-owner isolation (including null-`OwnerUserID` rejection; exposing `IsCallerScheduleOwner` & `CanDelete`), and hardcode `FreezeRefreshedBlocks: false` / `ForceRefreshFrozen: false` to keep the interactive human freeze boundary intact.
  - Background scheduled Action execution (`BaseScheduledJob.resolveScheduleOwnerUser` shared by both `ActionScheduledJobDriver` and `AgentScheduledJobDriver`) resolves `Schedule.OwnerUserID` via `UserCache` and runs `ActionEngineServer.Instance.RunAction` (`__RefreshAndSnapshotArtifact`) strictly under that owner's security context, failing closed if the owner user is missing or inactive (`IsActive === false`).

---

## 7. MJ Slides — Collaborative Presentation Studio v2 (`NW-4` + Fixed-Coordinate Canvas Overhaul)

MJ Slides uses a **single-source L0/L1/L3A presentation architecture** anchored on a fixed-coordinate logical slide canvas (`1280×720` for 16:9, `960×720` for 4:3) so every presentation surface — Desktop Studio, 680px Explorer Slideover Drawer, Fullscreen Present, Presenter View, Audience Popout, Offline HTML, Print/PDF, and PowerPoint `.pptx` — renders the exact same slide composition with zero reflow and zero footer/notes collision.

### 7.1 Shared L0 Geometry, Editorial Design System & WCAG AA+ Brand Kit v2 (`@memberjunction/artifacts-core`)

- **Canonical 16-Layout Geometry Registry (`slide-geometry.ts`, `slide-scene-renderer.ts`)**:
  - Exhaustive `LayoutRegistry` covering all **16 layouts** (`Title`, `SectionHeader`, `TitleAndBody`, `TwoColumn`, `Comparison`, `KpiStrip`, `BigNumber`, `LiveDataSlide`, `ChartAndText`, `Timeline`, `BentoGrid`, `Quadrant`, `MetricComparison`, `Quote`, `FullBleedImage`, `Blank`) in both **16:9 (`1280×720`)** and **4:3 (`960×720`)**.
  - Editorial treatments include full-bleed Hero Covers with ambient glows and geometric accents, Section Dividers with smart ordinal deduplication, 3- and 4-card `KpiStrip` financial scorecards (`tabular-nums`), executive `.mj-financial-table` styling (right-aligned numeric columns, subtle hairlines, highlighted subtotals), signed-domain SVG charts (`slide-chart-model.ts`, honoring `XColumn`, `YColumns`, `DisplayState.dateBucket`, combo aggregation, and genuine `null` gaps), and connected `Timeline` tracks.
  - Shared Markdown pipeline (`slide-markdown.ts` on `@memberjunction/markdown-core`) powers HTML, density scoring, PPTX runs, and lossless editable round-trips (`Parse -> Render -> Edit -> Serialize`).
- **Brand Kit v2 Contrast & Surface-Matched Logos (`slide-visual-tokens.ts`)**:
  - `ResolveSlideTokens` and `SelectReadableInk` enforce WCAG AA+ contrast (`>= 4.5:1` body/labels, `>= 3.0:1` display/accents, plus guaranteed composited scrims on `FullBleedImage` headers and captions) across all 8 built-in themes and custom Brand Kits, with independent light/dark `Theme.LogoVariants` selection.
- **L1 Browser Stage & Fit Controllers (`@memberjunction/artifacts-core/dom`)**:
  - `ObserveStage` (`slide-stage-viewport.ts`) drives uniform `transform: scale(s)` inside a clipping viewport shell (`overflow: clip; contain: layout paint`) via `ResizeObserver` + `requestAnimationFrame` outside Angular change detection, isolating slide transition motion from stage scaling and allowing edge-to-edge fullscreen upscaling (`> 1×`).
  - `ToLogicalCoordinates` maps pointer/laser interactions accurately across arbitrary host scales (including `(0, 0)` origin).
  - `FitSlideSceneGroups` (`slide-fit-controller.ts`) applies group-scoped measured fitting (`100% -> 92% -> 85% -> 78%`) while honoring `FitPolicy: 'fixed'` and sharing measured scales across active stage, miniatures, and Audience Popout.
  - `CreateThumbnailVisibilityObserver` (`slide-miniature.ts`) virtualizes miniature rendering via `IntersectionObserver` so 30–100 slide decks stay responsive.

### 7.2 Responsive Studio, 680px Slideover Drawer, Real Miniatures & Presenter View (`@memberjunction/ng-artifacts`)

- **Fixed-Coordinate Studio & Auto-Compact Drawer Chrome (`SlideDeckArtifactViewerComponent`, `SlideMiniatureComponent`)**:
  - Desktop Studio renders a 224px virtualized filmstrip of **real scaled miniature compositions** (`inert`, `aria-hidden="true"`, zero `contenteditable`, zero live embeds), active logical stage with hover-only floating region controls, calm telemetry strip, and collapsible Speaker Notes strictly outside the clipping viewport.
  - At narrow host widths (`@container slides (max-width: 900px)`, including the 680px Explorer Artifact Slideover Drawer), the filmstrip auto-collapses into a compact docked horizontal miniature strip (`+129%` more usable stage area), right inspectors overlay cleanly without crushing the canvas, and Speaker Notes remain structurally separated below.
  - **3-Tier Content Fitting & Zero-Overflow Guard (`slide-density.ts`, `slide-overflow.ts`)**: Combines L0 composition budgets (`AnalyzeSlideDensity`), L1 measured group fitting, and editor-only one-click repairs (`Auto-Fit`, `Move Detail to Notes`, `Split Slide`) executed inside scoped Yjs CRDT transactions with isolated undo boundaries (`StopUndoCapture`) and full downstream lock validation.
  - **Presenter View & Audience Popout (`audience-stage.ts`)**: Freezes live MJ blocks (`O6`) and renders the current slide alongside a **live scaled Next Slide miniature**, elapsed timer, Speaker Notes cockpit, logical laser projection, and a matching scaled Audience window. Version comparison (`SlidesVersionDiffComponent`) renders canonical scaled Base/Target previews with snapshot-payload redaction in redlines.

![MJ Slides Studio mode rendering the 30-slide ICF Consolidated Multi-Company Executive Board Pack Hero Cover with real scaled miniature filmstrip and separated Speaker Notes](./images/mj-slides/slides-studio-hero-cover.png)

![MJ Slides inside a 680px Explorer Artifact Slideover Drawer showing auto-collapsed bottom miniature strip, crisp 16:9 scaled financial table, and zero Speaker Notes collision](./images/mj-slides/slides-drawer-680px.png)

![MJ Slides Brand Kit v2 4-card KpiStrip financial scorecard with real ICF logo, tabular numerals, and WCAG AA+ verified contrast](./images/mj-slides/slides-kpi-strip-brand-kit.png)

![MJ Slides Dark Keynote SectionHeader divider with full-bleed ambient surface and editorial hierarchy](./images/mj-slides/slides-section-divider.png)

![MJ Slides Presenter View with frozen live-data banner, scaled current slide, live scaled Next Slide miniature preview, elapsed timer, and Speaker Notes cockpit](./images/mj-slides/slides-presenter-view.png)

![MJ Slides Comparison layout contrasting two strategic models with Brand Kit v2 tinted cards and structured bullets](./images/mj-slides/slides-comparison-layout.png)

### 7.3 Shared-Geometry `.pptx`, PDF, Offline HTML & Smart AI Composer

- **1:1 PowerPoint (`9,525 EMU/px`), PDF & Standalone Offline HTML (`SlideDeckPptxEngine`, `slide-deck-export.util.ts`, `SlideDeckExportService`, `MJExportEngine`)**:
  - Maps logical `1280×720` (`12,192,000 × 6,858,000 EMU`) and `960×720` (`9,144,000 × 6,858,000 EMU`) placements directly into editable DrawingML shapes (independent KPI label/value/delta/narrative shapes, native `ppt/charts/chartN.xml` charts with signed domains and null gaps, validated `a:hlinkClick` external hyperlinks, aspect-preserved light/dark brand logos, and readable `>= 10pt` paginated continuation tables).
  - Preserves imported Office formatting via persistent slide-part & semantic-shape patching (`pptx-patch-adapter.ts`).
  - Unifies Slides PDF (`960pt × 540pt` / `720pt × 540pt`, slides-only by default with optional Presenter Handout PDF), Standalone Offline HTML (strict zero-network option + real miniature Overview grid), and server attachment exports under one viewer-scoped FLS/HMAC verification and overflow-safe pagination pipeline (`ExpandSlidesForOverflowSafeOutput`).
- **Smart AI Deck Composer (`ArtifactSynthesisEngine`, `SlideDeckToolLibrary`, `multi-artifact-synthesis.template.md`)**:
  - Preserves all **16 layouts** and all **7 region kinds** with catalog-verified chart tuples, neutral non-demo authoring defaults (`SlideCreationPurpose`), prose-preserving 3- and 4-metric `BeautifySlide`, cover deduplication, `AnalyzeDeckComposition` pacing checks, and lock-safe agent tools (`analyze_deck_design`, `split_slide`, `move_detail_to_notes`).

---

**Slide polish and locks**

Polish passes the actor, owner and editor context into the engine. Deck polish skips slides the actor cannot change, including protected regions. Metric extraction retains the surrounding prose when converting three metric bullets.

## 8. MJ Sheets — Formulas, Dynamic Arrays & Excel Add-In (`NW-4`)

The headless engine lives in [artifacts-core](../packages/UI/artifacts-core/src/sheets/spreadsheet-engine.ts). [The MemberJunction wrapper](../packages/MJCoreEntities/src/custom/SpreadsheetEngine.ts) supplies the viewer, provider and host operations.

- **Formulas and layout**. Stable `@CELL` and `@RANGE` references follow row and column IDs through collaborative edits. Dynamic arrays report `#SPILL!` on collision. Sheets supports merges, conditional comparisons (`gt`, `lt`, `eq`, `between`, `contains`) and three validation rules (`list`, `numberRange`, `notEmpty`).
- **Live tables**. Refresh executes under the current viewer and stays local. Saving, seeding a Yjs room and editing shared cells use the workbook projection that removes generated rows, live function values, their spills and dependent results. Shrinking, moving or deleting a table invalidates formulas, spills and AI answers reachable from the previous generated cells, including across sheets. Viewer-specific execution errors and row counts stay local. A move preserves protected cells and rejects destinations containing values, formulas, notes or formatting. Renaming a table keeps its in-flight refresh valid. Moving one table during Refresh All leaves the remaining tables in the queue. Freeze is an explicit operation with a security acknowledgement. Calculated column overrides follow column identity when columns move. Drift comparison requires a freshly verified viewer projection and checks column names and types even for empty results. It also compares ordered rows and totals, and labels incomplete comparisons as partial. A failed check has no live count or delta.
- **Charts**. Bar, line and area charts preserve signed values and gaps. A real zero differs from an empty cell or formula error. For example, `($25)` means −25 and `12%` means 0.12. Slides uses the same numeric parser to infer measures and accepts both `CategoryField`/`ValueFields` and `XColumn`/`YColumns`. The viewer warns about negative pie data. XLSX and Word chart images use signed bars for that case. The engine resolves every segment against the original sheet dimensions and rejects combined or padded grids above 200,000 cells before reading them. The editor checks the final range and selectors before saving. Explicit selectors must be in bounds after orientation and each selected series needs numeric data. Numeric caches omit missing points. Native references follow the selected series, header setting and orientation.
- **XLSX**. Native `definedNames` use quoted worksheet names and absolute addresses. `SheetID` identifies the target worksheet. Optional `ScopeSheetID` restricts the name to a worksheet via `localSheetId`. Excel's native names take precedence over metadata, including deletions. Scope indexes count hidden metadata sheets. Changes to names, chart settings or evaluated chart data trigger regeneration with a fidelity warning during archive transfer. Synthesis reports unresolved references and XLSX export rejects them with the sheet, cell and missing name. Validation follows spill (`#`) and implicit intersection (`@`) references, worksheet scopes and local LET and LAMBDA bindings. Unparseable formulas produce a diagnostic with the worksheet and cell. Worksheet-owned names default to local scope. Duplicate worksheet IDs are rejected before synthesis writes cells.
- **CSV**. The viewer and Office transfer use `ExportToCsv` for the active worksheet. Transfer validates and normalizes workbook JSON before recalculating formulas in isolation. Transfer rejects malformed cell maps, invalid coordinates and non-object cell records before normalization. The exporter quotes commas, quotes and line breaks. It uses the entire populated rectangle, including distant cells, and rejects grids over `MAX_EXPORT_CSV_CELLS` (500,000 cells) with an explicit error.
- **AI formulas**. `RunAiFormulas` evaluates up to 50 pending cells per run. Static answers persist with an input hash. A change anywhere in the referenced rectangle invalidates the cached answer, including after reopening. Direct and named references share the same hash of dimensions and ordered populated coordinates. Small ranges use direct cell lookups. Failed context evaluation prevents both model calls and cache reuse. Denial checks visit populated cells across the full range. A late response is discarded when the workbook, source binding, formula or input hash changes. The prompt receives up to 500 cells across arguments with `ContextTruncated`, `IncludedCells` and `TotalReferencedCells`. The banner reports skipped cells, denials and truncation.
- **Viewer-scoped functions**
    - `=MJ.QUERY` and `=MJ.VIEW` run through the host adapter under the viewer's permissions and spill multi-row results into the grid.
    - **`=MJ.IMPORTRANGE(artifact, range, [versionNumber])`** (`SpreadsheetEngine.executeImportRangeFunction`): Resolves the target `MJ: Artifacts` row by UUID or `Name`, enforces `ArtifactPermissionEngine.Instance.ResolvePermissions(...).CanRead` for the viewing `contextUser`, reads either inline workbook JSON or `ContentMode = 'File'` `.xlsx` bytes (`DocumentLiveBlockEngine.Instance.LoadArtifactFileBytes`), parses `'Sheet Name'!A1:D20` / `A1:D20` (`ParseSheetAndRangeSpecifier`), refreshes nested live tables/`=MJ.*` formulas recursively, prevents cycles with **`ImportRangeDepth` capped at `3`**, and caches per viewer (60s).
- **Microsoft Excel Add-In (`packages/OfficeAddins/Excel`)**: Ships `MJ.QUERY` and `MJ.VIEW` custom functions with matching RLS/FLS enforcement and 2D spill matrix projection.

### 8.1 Core L0/L1 Charts & Pivot Table Elevation + Docs & Sheets Studio Experience

All analytical surfaces across MemberJunction — Data Explorer, Entity Views, Query Viewer, Dashboards, Docs, Sheets, Slides, and React — automatically inherit the L0/L1 chart and pivot architecture in `@memberjunction/display-core`, `@memberjunction/viewing-core`, `@memberjunction/ng-charts`, `@memberjunction/ng-pivot`, `@memberjunction/ng-data-viewer`, and `@memberjunction/display-react`:

- **Core L0/L1 Charts (`MJChartController`, `ChartSeriesEngine`)**:
  - WCAG-verified semantic and Brand Kit-aware palettes, signed negative domains with zero-relative bars and independent positive/negative stacks, grouped month/year x-axes with zero bottom-bar clipping, explicit-over-schema format precedence (`$326.14K`, `364.85`, `$2.88M`), dual-axis combo charts with white-haloed markers, dashed average/benchmark lines, direct peak callouts, collision-managed SVG data labels, bounded scrollable legends, and overflow-safe drilldown identity.
- **Core L0/L1 Pivot Table (`MJPivotController`, `PivotAggregatorEngine`)**:
  - Measured multi-row sticky header offsets and non-sticky multi-metric `Total` column groups eliminating sticky text overlap across horizontal and vertical scroll, financial `tabular-nums`, negative value accents, refined `Plain | Heatmap | Data Bars` contrast in Light & Dark themes, and `HideToolbarTitle` / `HideEmptyRows` card controls.
- **Unified `48px` Chrome & Container-Responsive Split Drawers (`@container` + `ResizeObserver`)**:
  - `ArtifactViewerPanelComponent`, `MJArtifactSlideoverComponent`, and `LibraryWorkspaceComponent` consolidate duplicate stacked headers into one calm `48px` header with single-line title truncation, version selector, `Export ▾`, and consumer-gated `⋯` overflow actions.
  - Inside `680px`–`702px` Split Drawers, MJ Docs auto-collapses both `Document Outline` and `Comments & Suggestions` into backdrop-dimmed overlay drawers (`650px` editorial page width, zero toolbar overflow), while MJ Sheets auto-collapses its right-docked chart panel into a compact `Charts (N)` pill so 12+ rows remain immediately visible.
- **MJ Docs Editorial & Live ↔ Frozen Fidelity**:
  - Unified fence/directive-aware tokenizer (`document-tokenizer.ts`) preserves standalone HTML authoring markers atomically across edits, renders fenced `svg` brand mastheads visually in both Read and Write modes, and reconciles Outline and Footer reading statistics identically.
  - Independent `Paper: Light / Dark` isolation re-declares both `--mj-*` and `--mj-display-*` tokens at the paper boundary so embedded charts and pivots remain crisp on white paper inside Dark Explorer chrome.
  - Single-row `● Live` (`FLS Verified`, generation-tracked viewer reload) and `❄ Frozen Snapshot` (`HMAC-SHA256 Signed`, verified attribution, honest schema/identity/completeness guards) block framing eliminates visual noise and prevents incomplete partial totals.
- **MJ Sheets Right-Docked `Charts & Model Insights` & Financial Grid Polish**:
  - Replaces the vertical-crushing bottom chart strip with a collapsible `376px` right-docked `Charts & Model Insights` panel backed directly by Core L0/L1 `@memberjunction/ng-charts` (leaving 21 visible rows in Studio).
  - Delivers higher-contrast Light & Dark gridlines, accounting parentheses with style-aware numeric parsing (`ParseSpreadsheetScalarInput`), subtotal and double-rule grand-total styling, formatted inline cell suggestions (`C6`), human-readable cross-sheet formulas paired with an accuracy-checked `Stable Ref ✓` chip, and a sleek `28px` bound-region `● Live` ↔ `❄ Frozen Snapshot` freshness strip with atomic Go Live rollback.

![MJ Docs Full Studio Light showing ICF Brand Kit SVG masthead, unified 48px chrome, reconciled reading stats, and Review rail](./images/mj-docs-sheets/docs-studio-light.png)

![MJ Docs Live Combo Chart embed powered by Core L0/L1 Charts with peak callouts, dashed benchmark line, grouped month/year axis, and FLS Verified footer](./images/mj-docs-sheets/docs-studio-live-combo-chart.png)

![MJ Docs Live Pivot Heatmap embed powered by Core L0/L1 Pivot Table with collision-free headers, tabular numerals, and negative value accents](./images/mj-docs-sheets/docs-studio-live-pivot-heatmap.png)

![MJ Docs Write mode rendering the Brand Kit SVG masthead visually with zero exposed raw SVG XML or HTML comment markers](./images/mj-docs-sheets/docs-write-mode-svg-masthead.png)

![MJ Docs Frozen Snapshot block displaying HMAC-SHA256 Signed verification and honest partial-dataset completeness protection](./images/mj-docs-sheets/docs-frozen-snapshot.png)

![MJ Docs Studio in Dark Explorer chrome with isolated white editorial paper and high-contrast embedded Core Combo Chart](./images/mj-docs-sheets/docs-studio-dark-embed.png)

![MJ Docs inside a 702px Library Split Drawer recovering 650px editorial reading width with auto-collapsed Outline and Review overlay buttons](./images/mj-docs-sheets/docs-split-drawer-702px.png)

![MJ Sheets Full Studio Light showing 21 visible rows, 376px right-docked Core horizontal grouped bar chart, Stable Ref chip, and formatted C6 inline suggestion](./images/mj-docs-sheets/sheets-studio-light.png)

![MJ Sheets Full Studio Dark showing crisp visible gridlines, accounting rules, formatted C6 inline suggestion, and unclipped right-docked Core chart](./images/mj-docs-sheets/sheets-studio-dark.png)

![MJ Sheets inside a 702px Library Split Drawer displaying all 11 budget rows with Charts collapsed into a compact toolbar pill](./images/mj-docs-sheets/sheets-split-drawer-702px.png)

![Standard MemberJunction Data Explorer Entity View automatically inheriting Core L0/L1 Combo Chart elevations](./images/mj-docs-sheets/core-explorer-combo-chart.png)

![Standard MemberJunction Data Explorer Entity View automatically inheriting Core L0/L1 Pivot Heatmap elevations](./images/mj-docs-sheets/core-explorer-pivot-heatmap.png)

---

## 9. Collaborative Suggest-Mode, Comments, WYSIWYG & Agent Execution (`NW-3`)

All three collaborative artifact viewers share one unified commenting, inline track-changes, resolution-sync, and `@Agent` execution architecture powered by `<mj-comment-composer>` / `<mj-comment-mention-text>` (`@memberjunction/ng-base-forms`), `artifact-comment-sync.util.ts` (`@memberjunction/ng-artifacts`), and `CommentAgentResolver` (`@memberjunction/server`).

### 9.1 Shared Yjs Suggestions Bridge & Unified Resolution Sync

- **Tooling & Yjs Bridge**: `DocumentToolLibrary`, `SlideDeckToolLibrary`, and `SpreadsheetToolLibrary` share `list_comments`, `add_comment`, `reply_comment`, `resolve_comment`, `list_suggestions`, `propose_suggestion`, and `review_suggestion`. Live suggestions reside in `Y.Doc.getMap<string>('suggestions')` (keyed by `SuggestionID`, sorted deterministically by `CreatedAt` then `SuggestionID`) without altering canonical content until accepted. `ArtifactCollaborationServer` and `GovernedArtifactService` / `ArtifactToolManager` keep `Y.Map('suggestions')` synchronized with `MJ: Artifact Versions.Configuration.suggestions` across hydration, out-of-band agent mutations, restores, rollbacks, and compaction checkpoints. `DocumentCollaborationResolver.persistStructuredSuggestion` persists structured suggestions generated from anchored agent mentions alongside thread replies when `CanEdit` holds.
- **Unified `IsResolved` + `AnchorMetadata.status` Sync (`packages/Angular/Generic/artifacts/src/lib/utils/artifact-comment-sync.util.ts`)**:
  - `ParseAnchorMetadataRecord` safely parses `MJConversationEntity.AnchorMetadata` into a plain record without throwing on null or malformed JSON.
  - `ReadThreadResolvedState(conv, meta)` returns `true` whenever `conv.IsResolved`, `conv.IsArchived`, or `meta['status'] === 'Resolved'`.
  - `ApplyThreadResolvedState(conv, isResolved)` updates **both** `conv.IsResolved` and `AnchorMetadata.status` (`'Resolved' | 'Open'`) in lockstep while preserving every other metadata key (including FLS `restrictedFields`).
  - `BuildArtifactSuggestionCardSummary` computes normalized `Insert` / `Delete` / `Replace` / `No change` single-line previews shared by Docs, Sheets, and Slides cards.
- **Collaborator Resolve/Reopen Authorization (`MJConversationEntityServer.server.ts`)**: Non-owner collaborators holding `CanEdit` on a linked `MJ: Artifacts` / `MJ: Conversation Artifacts` record (or `CanUpdate` + RLS on a linked entity record) may resolve or reopen plain anchored threads (`userCanResolveAnchoredComment`), strictly restricted to dirtying `IsResolved`, `ResolvedByUserID`, `ResolvedAt`, and `AnchorMetadata.status` while leaving all anchor bindings and `restrictedFields` immutable.

### 9.2 In-Place WYSIWYG Track-Changes & Floating Margin Cards

- **MJ Docs (`MarkdownArtifactViewerComponent`)**:
  - Renders in-place `<ins class="mj-docs-wysiwyg-ins">` / `<del class="mj-docs-wysiwyg-del">` prose redlines computed via `ComputeWordLevelDiff`, paired with warm highlights (`mark.mj-docs-wysiwyg-anchor-hl`) on open quoted comments.
  - Toolbar **Suggesting View / Clean Preview** toggle (`ShowInlineRedlines`, `data-testid="docs-redlines-toggle"`) switches cleanly between inline track-changes and uncluttered reading preview.
  - **Paired Margin Rail (`DocsMarginCardGroup`)**: Renders each comment thread card directly above its paired suggestion card with `@User` / `@Agent` mention pills (`<mj-comment-mention-text>`), `<mj-comment-composer>`, and calm shimmer working pills (`thread-working-pill-*`). Multi-edit suggestions expand granular word/phrase hunks (`wordDiff.Hunks`) for individual per-hunk Accept/Reject.
  - **Responsive layout**. The 320px review rail shares space with the editor. At 767px and below the two areas stack vertically.

![MJ Docs in-place WYSIWYG inline track-changes with floating margin comment thread and paired suggestion card](./images/docs-comments/docs-wysiwyg-margin.png)

![Calm @Agent working state in MJ Docs showing shimmer working pill and anchored paragraph ring](./images/docs-comments/docs-agent-working.png)

- **MJ Sheets (`SpreadsheetArtifactViewerComponent`)**:
  - Displays in-cell `<del>` / `<ins>` suggestion stacks (`sheet-cell-suggestion-*`) with **numeric delta badges** (`GetSuggestionNumericDeltaBadge`), an active-cell **formula bar suggestion hint** (`sheet-formula-suggestion-hint`), and a **Suggesting / Clean Preview** toggle (`ShowInlineSuggestions`, `data-testid="sheets-redlines-toggle"`).
  - Right anchored `SheetRange` margin card rail groups suggestions and comment threads with `All` / `Open` / `Resolved` status filters, `<mj-comment-composer>`, and `sheet-agent-working-*` shimmer pills.

![MJ Sheets in-cell WYSIWYG suggestion diffs with delta badges, formula bar hint, and anchored Forecast!C2:C3 margin thread](./images/docs-comments/sheets-incell-suggestion.png)

- **MJ Slides (`SlideDeckArtifactViewerComponent`)**:
  - Renders in-place `<ins>` / `<del>` **16:9 stage redlines** on both slide titles (`slide-title-inline-redline`) and content regions (`region-inline-redline-*`) via `ComputeWordLevelDiff`, complete with direct on-stage Accept/Reject buttons (`stage-accept-*` / `stage-reject-*`).
  - Includes a **Suggesting View / Clean Preview** toggle (`ShowInlineRedlines`, `data-testid="slides-redlines-toggle"`) and a manual **Suggest Edit** composer (`region-suggest-composer-*` with draft text and optional rationale) so humans can propose stage edits alongside agents.

![MJ Slides three-column 16:9 stage with in-place Pillar 2 redline and right-rail suggestion card](./images/docs-comments/slides-stage-redline.png)

### 9.3 Unified Fire-and-Forget `@Agent` Comment Execution (`InvokeAgentInCommentThread`)

All three artifact viewers (and entity record forms) invoke AI agents inside anchored threads through one GraphQL mutation, **`InvokeAgentInCommentThread`** (`packages/MJServer/src/resolvers/CommentAgentResolver.ts`):

- **Synchronous Security Gate (Before Returning `Status: 'Started'`)**:
  - Decorated with `@RefuseScopeLimitedPrincipals()` and rejects anonymous/scoped Magic Link sessions.
  - Authorizes artifact targets via `CheckAPIKeyScopeAuthorization('artifact:edit' | 'artifact:comment')` and `ArtifactPermissionEngine.Instance.ResolvePermissions` (`CanEdit` for `edit` mode, `CanRead` otherwise).
  - Authorizes agent selection via `CheckAPIKeyScopeAuthorization('agent:execute')` and `aiEngine.CanUserRunAgent(agentId, user)` against `Active` agents.
- **Ephemeral Progress & Single Clean Final Reply**:
  - Runs `AgentRunner.RunAgent` in the background while keeping the thread free of intermediate step noise (`AgentRunner.RunAgentInConversation` also exposes `persistProgressToDetail: false` for conversation-scoped callers).
  - Streams live progress over PubSub via **`StartLivenessPulse`** + **`AgentRunStatusPublisher`** and emits server-reserved Yjs collaboration presence (`enter -> working -> settled -> exit`).
  - Clients subscribe with **`SubscribeCommentAgentCompletion`** (`document-collaboration.service.ts`), rendering a calm shimmer working pill until completion refreshes the thread.
  - Persists exactly one concise `Role = 'AI'` reply marked with A19 **`MarkServerAuthoredReply()`** (shared across artifact comment tools via `SaveCommentReplyDetail` in `packages/AI/Agents/src/artifact-tools/artifact-comment-reply-writer.ts`).

### 9.4 Unified `<mj-context-menu>` & Anchor Deep-Links

- **Unified `<mj-context-menu>` (`@memberjunction/ng-artifacts`)**: Docs, Slides, and Sheets surface domain-specific right-click context menus (`MjContextMenuComponent` + domain menu helpers). *(Note: Inline Ask AI context-menu actions remain gated off via `ARTIFACT_AI_ASSISTANT_ENABLED = false` in `artifact-ai-assistant-bridge.ts`.)*
- **End-to-End Comment Deep-Links (`ArtifactResource` + `artifact-navigation-anchor.ts`)**: `BuildArtifactNavigationAnchor` parses `blockId`, `heading`, `sheet`, `range`, `slideId`, `elementId`, `slideNumber`, `conversationId`, `conversationDetailId`, `suggestionId`, `anchorType`, and `anchorKey` (handling bare `A1:B5` ranges and `SlideID:ElementID` keys), sets `OpenComments: true`, and passes `[NavigationAnchor]` into `<mj-artifact-viewer-panel>` across `OnQueryParamsChanged` and `RebindTabId` — including `NavigationService.OpenArtifact` open-tab deduplication with `queryParams`. See [Anchored Conversations & Record Comments §4.4](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md#44-dedicated-comment-mention-notifications--end-to-end-anchor-deep-links) for the notification routing contract.

---

## 10. Git-Style Visual Version Compare (`<mj-artifact-version-compare>`)

Located in `packages/Angular/Generic/artifacts/src/lib/components/version-diff/` and powered by `ArtifactVersionDiffService`:

- Unified **Base (`vA`) <-> Target (`vB`)** chrome, swap (`⇄`), commit history timeline rail, `+N / -M / ~K` summary badges, and 4 modes (**Visual**, **JSON Tree**, **Unified**, **Side-by-Side**).
- **6 Specialized Renderers**: `DocsVersionDiffComponent`, `SpreadsheetVersionDiffComponent`, `SlidesVersionDiffComponent`, `ComponentVersionDiffComponent`, `QueryVersionDiffComponent`, and `GitDiffLinesViewComponent`.

---

## 11. Top-Level `Library` Application, Stateless Connected Drives & Scoped `Agent Activity`

### 11.1 Top-Bar Pinned `Library` Application (`LibraryResource` & `<mj-library-workspace>`)

- **Application Metadata (`metadata/applications/.library-application.json`)**: Top-level **`Library`** application (`ID: DB6B9D62-CB8E-417D-8A04-4CBC5F65CD9A`, `DefaultForNewUser: true`, `DefaultSequence: 2`), keeping `File Browser` (`EB07016C-AE35-4EF9-804B-91563529A08A`) separate.
- **3 Progressive Workspace Modes (`LibraryWorkspaceComponent`)**: **Hub Mode** (Create New, Continue Working, Collections, Cloud Drives, Multi-Artifact Synthesis via `Artifact.SynthesizeFromSources`), **Power Navigator Mode** (split-pane collections + connected cloud drives, `MJFilterPanelComponent`, server-side preferences via `UserInfoEngine.Instance`), and **Full-Canvas Studio Mode** (`<mj-artifact-viewer-panel>`, Save to Collection, Export to Connected Drive, Linked Drive Pull/Push/ETag sync, Share, Compare Versions).
- **Deep-Link Round-Trip & 7 AI Agent Client Tools**: `LibraryResource` syncs `mode`, `tab`, `section`, `collectionId`, `driveId`, `folder`, `artifactId`, `version`, `canvas`, and `q` with `NavigationService` and registers 7 client tools (`SwitchLibrarySection`, `SwitchLibraryViewMode`, `OpenArtifactInStudio`, `OpenCollection`, `BrowseConnectedDrive`, `CreateBlankOfficeArtifact`, `FilterLibraryItems`).

### 11.2 Stateless Connected Cloud Drives & Bidirectional Linked-Drive Sync

`LibraryRemoteDrivePaneComponent` connects via `GraphQLFileStorageClient` to configured `MJStorage` accounts (Google Drive, SharePoint/OneDrive, Dropbox, Box, S3, Azure Blob) **without creating `MJ: Files` shadow rows**, supporting live browsing/search/upload/move/copy/delete plus **Import to MJ Library**, **Export to Drive**, and **Push/Pull ETag-checked sync** (`ConnectedDriveSyncRequested`) for linked `.md`/`.docx`/`.xlsx`/`.pptx`/`.csv` artifacts.

### 11.3 Dual-Layer Binary Artifact Permission Gate (`ArtifactFileResolver`)

For binary artifacts (`ContentMode = 'File'`), `packages/MJServer/src/resolvers/ArtifactFileResolver.ts` evaluates `ArtifactPermissionEngine.Instance.ResolvePermissions` ahead of `FileStorageEngine.Instance.ResolveFileObject`.

### 11.4 `Chat -> Library` & `Agent Activity` Navigation

- In `metadata/applications/.chat-application.json` (`7A873E1A-692E-43FA-97F8-57D8161A985C`), `Chat` exposes **`Conversations`**, **`Library`** (`DriverClass: "ChatCollectionsResource"`, opening `<mj-library-workspace>`), and **`Agent Activity`** (`DriverClass: "ChatTasksResource"`), with `MOVED_NAV_ITEMS` redirecting legacy `Chat -> Collections` and `Chat -> Tasks` links/pins automatically.
- `ChatTasksResource` scopes `MJ: Tasks` to the signed-in user's tasks and conversation-linked tasks while hiding non-agent human deliverables, gating an **All Users** switcher behind `Agent Activity: View All Users` or the `Owner` role.

---

## 12. Automated Testing & Verification Matrix

| Layer | Package / Location | What It Verifies |
|---|---|---|
| **Core Engine Unit Tests** | `packages/MJCoreEntities/src/__tests__/` (`DocsLiveBlocksAndPermissions.test.ts`, `SlideDeckEngine.test.ts`, `SpreadsheetEngine.test.ts`, `SpreadsheetAndSlideNextWave.test.ts`) | `ArtifactPermissionEngine` + hierarchical `ParentID`/`Defer` (`NW-2`), `DocumentLiveBlockEngine` RLS/FLS/`O5` HMAC freeze, `SlideDeckEngine`/`SlideDeckPptxEngine` native `.pptx` charts (`NW-4`), `SpreadsheetEngine` 100+ formulas, 2D dynamic arrays + `#SPILL!`, `MergeRanges`/CF/validation, `=MJ.*` AST, and `.xlsx` native DrawingML charts |
| **Server Collaboration, Guest Share, Living Schedules & File Gate Tests** | `packages/MJServer/src/__tests__/` (`ArtifactCollaborationServer.test.ts`, `ArtifactFileResolver.permissions.test.ts`, `ArtifactNextHorizonsServer.test.ts`, `living-report-schedule.test.ts`) | Yjs WebSocket auth, 30s TTL + lock retention, server-enforced locks, `RedisTicketReplayStore`, `RedisYjsRoomRelay` ZSET peers + compaction lease (`NW-5`), Magic-Link guest share resolution + drift + Frozen invariant (`NW-1`), Living Report cron/timezone/IDOR schedule security, and `ArtifactFileResolver` pre-download ACL |
| **Agent Tool Library & Channel Tests** | `packages/AI/Agents/src/__tests__/` (`DocumentAndWhiteboardToolLibraries.test.ts`, `realtime-delegated-governed-artifacts.test.ts`) | All tool libraries, NW-3 comment/suggestion + NW-4 spreadsheet tools, ReDoS bounds, `expectedRevisionHash`, workspace tools, and `ArtifactWorkspaceChannelServer` |
| **Angular UI, Guest Route & Channel Tests** | `packages/Angular/Generic/artifacts`, `packages/Angular/Generic/conversations`, `packages/Angular/Explorer/explorer-core`, `packages/Angular/Explorer/dashboards` | Word-level Suggesting redlines, 6 visual diffs, `<mj-context-menu>`, `Y.UndoManager` scoped undo, `ArtifactWorkspaceChannel` (`navigate_to_anchor`, `set_view_mode`, `EmitSelectionDelta`), `PublicArtifactGuestComponent` (`/guest/artifact` Magic Link flow), Living Report toolbar & schedule modal, `ArtifactShareModalComponent`, `LibraryWorkspaceComponent`, Linked Drive sync, and live-sheet client tools |
| **Playwright Explorer Browser E2E** | `e2e/specs/library-docs-slides-sheets.spec.ts` | Live MJ Explorer journeys: Hub/Navigator/Full-Canvas Library, 2-context Yjs convergence + isolated Undo/Redo, Sheets formulas/merges/named-ranges/fill-handle/resize/TSV-paste/IMPORTRANGE, Slides filmstrip drag-reorder, Cross-Artifact `Update from Source Workbook`, Living Reports refresh & scheduling, External Guest Share + revocation, and Multi-Artifact AI Synthesis |
| **Tier-2 Live DB & Wire Integration Suites** | `packages/TestingFramework/integration-test-suite/src/checks/docs-slides-sheets-library.checks.ts` | Live SQL Server / PostgreSQL constraints, API lockdown enforcement, live permission cascades, tool library execution, and GraphQL + WebSocket ACL enforcement |

---

## 13. Docs in the Semantic Graph

A saved MJ Doc is indexed into the Content Pipeline and the "Library Knowledge" graph with no extra
step: its passages attach to concepts, durable record-mention links (inserted via `[[` autocomplete
using `ConversationUtility.CreateRecordLink`) become `LinksTo` Record Links, and docs that
share concepts become related. Visibility follows the doc's own sharing; nothing in the graph shows a
reader text from a doc they cannot open. Full path, seeds and access rules:
[Canon & Semantic Graphs — MJ Docs in the Graph](CANON_AND_SEMANTIC_GRAPHS_GUIDE.md#mj-docs-in-the-graph).

**In the viewer.** `<mj-artifact-viewer-panel>` shows a **Related** tab when an active graph projects
document relations. The tab hosts `<mj-artifact-related-panel>` (standalone, L2, in
`@memberjunction/ng-artifacts`), which lists *Links to*, *Linked from* and *Related by concepts*, and
loads on first open. Picking a related artifact emits `OpenArtifactRequested` from the viewer panel; if
nothing subscribes, the viewer switches to that artifact in place. Picking any other record emits
`OpenEntityRecord`.

Not built yet: links to concepts, inline Canon-check comments, and a Library inbox of unconnected docs.

---

## 14. Office OpenXML, OpenDocument and Library transfer

Library transfer supports Microsoft OpenXML (`.docx`, `.xlsx`, `.pptx`) and OpenDocument (`.odt`, `.ods`, `.odp`). Fidelity depends on the format, source archive and edits. A regenerated file can differ from a patched archive. Review the fidelity report and reopen the result to check formatting and data.

1. **Headless adapters** in [artifacts-core](../packages/UI/artifacts-core/src/office/)
   - `office-zip-util.ts` validates archive paths, CRCs and decompression limits.
   - `DocxOpenXmlAdapter` imports Markdown, paragraph mappings, revisions, comments and custom properties. During cleanup, XML events distinguish paragraph-mark deletions from deleted text runs. The adapter validates each changed XML part before reporting a lossless patch. Editing a paragraph may lose inline formatting or links.
   - `XlsxCommentSyncAdapter` (integrated into `SpreadsheetEngine.ts`): bidirectional native Excel comment sync covering both legacy `xl/commentsN.xml` and modern `xl/threadedComments/threadedCommentN.xml` + `xl/persons/person.xml` alongside existing `PatchXlsxBytes`.
   - `PptxPatchAdapter` (integrated into `SlideDeckEngine.ts` via `PatchDeckPptxBytes` / `ImportDeckCommentsFromPptxBytes`): preserves slide masters, layouts, themes, media, animations (`<p:timing>`), and charts byte-for-byte while patching edited text shapes, speaker notes, slide visibility, and `ppt/comments/commentN.xml` + `ppt/commentAuthors.xml`.
   - `OdfOpenDocumentAdapter` provides import, export and patch paths for ODT, ODS and ODP. ODT is text-oriented. Markdown tables and MJ blocks do not become equivalent native interactive structures.
2. **Source Archive Preservation (`Configuration.sourceArchive`)**:
   - On import, original binary archives are stored in `MJStorage` (`MJ: Files` referenced via `Configuration.sourceArchive.FileID`) when a default storage account is configured, falling back to bounded inline base64 (`<= 10 MiB`) inside `MJ: Artifact Versions.Configuration.sourceArchive` — requiring **zero new SQL migrations**.
3. **4 Typed `MJ: Remote Operations` (`metadata/remote-operations/.artifact-remote-operations.json`)**:
   - `Artifact.ImportDocument` (`Sync`, `artifact:edit`) · `Artifact.ExportDocument` (`Sync`, `artifact:read`)
   - `Library.ExportCollection` (`LongRunning` with live `RemoteOperationProgress`, `artifact:read`) · `Library.ImportFolder` (`LongRunning` with live `RemoteOperationProgress`, `artifact:edit`)
   - Implemented in `@memberjunction/server` by `OfficeArchiveRoundTripEngine`, `LibraryTransferEngine`, and `OfficeTransferServerOperations.ts` (all refusing Magic Link principals and enforcing `ArtifactPermissionEngine` per item).
4. **Drop-In L2 Angular UI Wrappers (`@memberjunction/ng-artifacts`)**:
   - `<mj-library-transfer-panel>` and `<mj-artifact-transfer-dialog>` (zero `@angular/router`, 100% `--mj-*` tokens, `OnPush`, `mjButton`) support drag-and-drop & `webkitdirectory` folder trees, format badge chips, conflict policies (`NewVersion` / `Rename` / `Skip`), Clean vs Markup export mode, live progress bars, and fidelity reports.
   - Wired thinly into **Library Workspace** (`Import Folder` / `Export`) and **Artifact Viewer Panel** (`Lossless Transfer` menu options).

![Library Import Files or Folder dialog showing nested folder tree preview, Office/ODF format chips, conflict policy, native comment preservation, and fidelity summary](./images/office-transfer/library-import-folder-dialog.png)

![Library Export OpenXML / ODF Archive dialog showing folder scope, format pickers, Clean vs With Comments & Tracked Changes mode, and archive readiness summary](./images/office-transfer/library-export-archive-dialog.png)

![Single-artifact Lossless OpenXML / ODF Export dialog showing tailored Presentation format cards and byte-for-byte preservation summary](./images/office-transfer/artifact-roundtrip-export-dialog.png)

---

## 15. MJ Diagrams & Unified Workflow Studio (4th Office Pillar)

**MJ Diagrams** completes MemberJunction's four core collaborative office pillars (**MJ Docs · MJ Sheets · MJ Slides · MJ Diagrams**) while unifying **Workflow Studio** on the same L0/L1 authoring engine (`@memberjunction/diagram-core`) with strict model separation, full **Angular + React 19 parity**, and **zero database schema migrations**. For the complete walkthrough and developer reference, see the dedicated **[MJ Diagrams Guide](MJ_DIAGRAMS_GUIDE.md)**.

### 15.1 Sovereign JSON + Yjs CRDT Storage inside `MJ: Artifacts`

- **Artifact Type Hierarchy (`metadata/artifact-types/.artifact-types.json`)**: `JSON -> Diagram (application/vnd.mj.diagram+json, DiagramArtifactViewerPlugin, DiagramToolLibrary) -> Workflow (WorkflowArtifactViewerPlugin, WorkflowToolLibrary)`. Leaf precedence resolves the exact driver before walking parents; anonymous guest sharing stays closed for both `Diagram` and `Workflow`.
- **Leaf Room Isolation (`RoomKind: 'diagram'` & `'workflow'`)**: `ArtifactCollaborationServer` persists live edits inside API-locked `MJ: Artifact Working States` with exclusive allowed keyed `Y.Map` roots (`diagramMeta`, `pages`, `layers`, `nodes`, `edges`, `groups`, `annotations` for Diagrams; `workflowDraft` with the five lifted optional visual maps `VisualNodesByID`, `VisualEdgesByID`, `VisualGroupsByID`, `VisualAnnotationsByID`, `VisualSettings` for Workflows). `MaterializeDiagram` deterministically repairs concurrent deletes/cycles without client-side repair writes, scoped `Y.UndoManager` isolates per-user undo, and compaction runs under a single-writer lease into immutable `MJ: Artifact Versions` with full **RBAC, Collection ACL, FLS/RLS, and `MJ: Record Changes` / `MJ: Audit Logs`** governance.
- **Frozen Embed FLS Masking (`ProjectDiagramForFreeze`)**: Diagrams and Workflows embed cleanly in MJ Docs (`DocumentBlockSpec.Kind='Artifact'`), MJ Sheets (`EmbeddedArtifacts`), MJ Slides (`SlideRegionSpec.Kind='mj-block'`), and MJ Whiteboard (`WhiteboardArtifactItem`). Before HMAC-SHA256 signing, `DocumentLiveBlockEngine.FreezeBlock` projects both leaves into a closed concrete scene with all live data cards masked as `"Restricted card"` and all Workflow prompts/mappings/conditions/annotations stripped — preventing cross-viewer leakage in shared host documents.

### 15.2 Distinct Geometric Stencils, Per-Document Canvas Grid & Review Modes

- **Rich Geometric Stencil Library**: Dedicated shapes (`start-end` stadium pill, `process`, `decision` diamond, `subprocess` double-border, `data`, `database` cylinder, `document` wavy card, `actor`, `manual-operation`, `note`, `lifeline`, `table`, `swimlane`, `group`, `sticky`, `callout`, `page-reference`, `card`) paired with A\* obstacle-avoiding orthogonal routing (`ComputeOrthogonalRoute`), Web Worker Dagre auto-layout, multi-page tabs, layers, minimap, and semantic `--mj-*` Light/Dark tokens.
- **Per-Document Canvas Grid Toggle**: Toggle the background dot grid from the Studio toolbar **`Grid`** button or Inspector **`Canvas Grid: Visible | Hidden`** setting, persisted per document alongside snap-to-grid and magnetic alignment guides.
- **Edit / Suggest / Clean Preview Modes (`DiagramStudioViewMode`)**: Switch seamlessly between full authoring (**Edit**), non-destructive visual proposals & anchored comments (**Suggest**), and uncluttered stakeholder presentation (**Clean Preview**), plus Git-style visual version diffing (`diff`).

![MJ Diagrams Studio in Dark Mode showing distinct geometric stencils on an Order Fulfillment Pipeline, Canvas Grid Visible, Edit/Suggest/Clean Preview modes, + Add Live Data, and Inspector panel](./images/mj-diagrams/01-order-fulfillment-stencils-grid-on-dark.webp)

![MJ Diagrams Studio in Dark Mode with the per-document Canvas Grid toggled to Hidden cleanly in the toolbar and Inspector](./images/mj-diagrams/02-order-fulfillment-grid-off-dark.webp)

![MJ Diagrams Studio in Light Mode rendering the ICF World Cheese Cup 2026 End-to-End Operations and Judging Flow across 4 swimlanes with linked artifact callouts and offline collaboration sync protection](./images/mj-diagrams/03-icf-cheese-cup-studio-light.webp)

### 15.3 Live Data-Bound Diagrams (`+ Add Live Data`, Editable ERDs & Live FLS Org Charts)

- **Editable Custom ERDs (`Preset: 'erd'`)**: Promote any live schema view from **Entity Admin**, **Database Designer**, or an **Entity Form ERD** into a decoupled Library Diagram without ever mutating SQL tables or foreign keys. **`+ Add from Schema / Entities`** auto-wires authorized crow's-foot FKs with **Incremental Layout Protection** (`ComputeIncrementalErdLayout`, 0px drift on pinned cards/zones/notes), while `DiffErdSchemaDrift` surfaces non-blocking schema drift banners with undoable refresh.
- **Live FLS-Enforced Org Charts & Data Groups (`+ Add Live Data`)**: Two-layer architecture combining a transient viewer-scoped **Layer 1 Live Data Layer** (resolved via `ResolveDiagramLiveBinding` → `DiagramLiveDataService` with strict viewer **RLS**, server-enforced **FLS** `Restricted` masks, anti-oracle filter/order/cluster guards, per-user cache isolation, and **`Live (RunView)` ↔ `Frozen Snapshot`** switching) with a durable **Layer 2 User Decoration Layer** keyed by `EntityName::RecordID` (preserving user pins, shaded zones, callouts, and dotted-line informal relationships across reorgs). See [Editable Custom ERDs & Live Data-Bound Diagrams Guide](EDITABLE_ERD_AND_LIVE_DATA_DIAGRAMS_GUIDE.md).

![ICF Core Domain Editable ERD in Dark Mode with + Add from Schema / Entities picker, Incremental Layout Protection, shaded schema zones, crow-foot FKs, and non-blocking schema drift banner](./images/mj-diagrams/04-icf-editable-erd-studio-dark.webp)

![ICF Leadership and Standards Committee Live Org Chart in Dark Mode showing Live Data RLS Active, FLS Guard Active with server-masked Phone Restricted fields, Two-Layer Binding sidebar, and dotted-line relationships](./images/mj-diagrams/05-icf-live-org-chart-fls-dark.webp)

### 15.4 AI-Native Two-Way Diagramming, L0/L1 Parity & Unified Workflow Studio

- **Typed `DiagramToolLibrary` & Two-Way AI Collaboration**: Every `ArtifactToolDefinition` declares required `Mutates: boolean` and `Permission`. Agents inspect (`get_full`, `get_diagram_summary`, `list_elements`, `validate_diagram`), edit atomically or in `batch` (`expectedRevisionHash`), propose visual suggestions (`propose_suggestion`), respond to `@Agent` comments (`InvokeAgentInCommentThread`), and co-edit in Realtime `ArtifactWorkspace`. `Workflow` exposes only safe visual inspection/export tools via `ProjectWorkflowToDiagram({ SafeLabelsOnly: true })` and restricts draft/visual mutations to authenticated editors.
- **L0/L1 (`@memberjunction/diagram-core`) Angular + React 19 Parity**: Angular (`<mj-diagram-studio>` in `@memberjunction/ng-diagram-studio`) and React 19 (`<MJDiagramStudio />` in `@memberjunction/diagram-react`) share the exact same L0 scene/routing/reconciliation engine and L1 `MJDiagramCanvasController` DOM/SVG canvas.
- **Library Four-Pillar Workspace, Multi-Format Transfer & Shipped Core Flows**: Library Create surfaces **MJ Docs, MJ Sheets, MJ Slides, and MJ Diagrams** together, supports `pageId`/`elementId` deep-link navigation, converts `.vsdx`/`.drawio`/`.lucid`/5 Mermaid dialects/SVG via `DiagramTransferEngine`, and powers all 15 shipped MJ Core Flow agents (C1–C8 Core Workflows plus templates) with validated TB `TypeConfiguration.diagram` overlays. See [MJ Diagrams Guide](MJ_DIAGRAMS_GUIDE.md), [Diagram Core Guide](DIAGRAM_CORE_GUIDE.md), and [Workflows for Business Users](WORKFLOWS_FOR_BUSINESS_USERS.md).

---

## 16. MJ Media — Unified Image, Video & Audio Production Suite

MJ Media extends the collaborative office stack into a complete **5-pillar Docs Suite (`Docs · Sheets · Slides · Diagrams · Media`)** built on the exact same Yjs CRDT room, Library, permission, and `ArtifactWorkspace` foundation:

- **Artifact Type Hierarchy**: `JSON -> Media -> { Image Production, Video Production, Audio Production }` (preserving `Video Production` UUID `2E23F219-E790-4A77-9C86-CB19C711B71E`).
- **Generic `MJ: Artifact Renditions` Table**: Dual-platform SQL Server + PostgreSQL table linking `SourceArtifactVersionID` to rendered binaries in `MJ: Files` (zero base64 in SQL or Yjs), deduplicated by `(SourceArtifactVersionID, RecipeKey, InputDigest)`, with optional `OutputArtifactVersionID` for 1-click governed publishing and fail-closed Restricted-Data Entitlement Guards.
- **Pure Yjs CRDT `MediaProjectSpec`**: Keyed `*ById` maps with fractional `OrderKey`, integer tick timebase (`1000 ticks/s`), `ComputeMediaMasterTimeline`, strict `512 KiB` payload hygiene, `ImageRegion` / `TimelineRange` `@Agent` comments, and Brand Kit `0/1/N/pinned` policy.
- **Frontier Agents & Standalone Engines**: `MediaToolLibrary` (superseding `JSONToolLibrary` with spend-safe `request_rendition`), declarative `Media Producer` AI skill, per-beat slotted `MJVideo.OnFrame(t)` + deterministic `CompileScene` templates, zero-Chromium FFmpeg `AudioBriefingRenderer` (`-16 LUFS`, 900s cap), `ImageProductionEngine`, and `ArtifactSynthesisEngine` `'image' | 'video' | 'audio'` targets.
- **L2 `<mj-media-studio>` & Docs/Slides Interop**: Unified Image/Video/Audio studio component converged with the Explorer **Media Studio** application (`/app/media-studio`), Library preview cards & creation starters, 1-click Render CTAs with truthful status badges, and playable inline Media embeds inside MJ Docs and MJ Slides.

See the complete **[MJ Media Studio Guide](MJ_MEDIA_STUDIO_GUIDE.md)** for full architecture diagrams, schemas, security guarantees, and live screenshots.

---

## Related Guides & Package References

- [MJ Diagrams Guide](MJ_DIAGRAMS_GUIDE.md) — Featured guide to sovereign `MJ: Artifacts` JSON + CRDT diagrams, geometric stencils, per-document Canvas Grid, Edit/Suggest/Clean Preview modes, Live Data-Bound ERDs & FLS Org Charts, AI-native two-way diagramming, and L0/L1 Angular + React 19 parity
- [Diagram Core (`@memberjunction/diagram-core`) Guide](DIAGRAM_CORE_GUIDE.md) — L0/L1/L2A/L3A diagramming engine, multi-format codecs, scene/PDF/PNG renderers, and Studio integration
- [Editable Custom ERDs & Live Data-Bound Diagrams Guide](EDITABLE_ERD_AND_LIVE_DATA_DIAGRAMS_GUIDE.md) — Feature A (Editable ERDs), Feature B (Live FLS-Enforced Org Charts & Data Groups), and React 19 parity
- [Workflows for Business Users](WORKFLOWS_FOR_BUSINESS_USERS.md) — Unified Workflow Studio authoring, decorative annotation palette, and Shipped Workflow Visual Quality SOP
- [MJ Docs, Comments, and Notes Guide](MJ_DOCS_COMMENTS_AND_NOTES_GUIDE.md) — End-to-end doc authoring, comments, notes, and delegation contract
- [Anchored Conversations and Record Comments Guide](ANCHORED_CONVERSATIONS_AND_RECORD_COMMENTS_GUIDE.md) — Inline/anchored threads and `@User`/`@Agent` mention tokens
- [Unified Permissions Guide](UNIFIED_PERMISSIONS_GUIDE.md) — Resource sharing and delegate permission resolution
- [Magic Link Guide](MAGIC_LINK_GUIDE.md) — External share links and guest access to documents
- [Realtime Channels Guide](REALTIME_CHANNELS_GUIDE.md) — Live multi-user presence and collaborative sync channels
- [Excel Add-In Guide](EXCEL_ADDIN_GUIDE.md) — Companion spreadsheet integration for MJ data
- [`packages/Angular/Generic/artifacts/README.md`](../packages/Angular/Generic/artifacts/README.md) — Artifact viewer, editor, and related-links panel
- [`packages/AI/Agents/README.md`](../packages/AI/Agents/README.md) — AI agent integration for drafting and reviewing artifacts
