# @memberjunction/ng-whiteboard

## 6.3.0-edge.9

### Minor Changes

- ca5e5af: Introduce the MJ Diagrams 4th office pillar and unify Workflow Studio visual overlays across MemberJunction with zero database schema migrations:
  - **L0/L1 Diagram Engine & Isolated Multi-Format Codecs (`@memberjunction/diagram-core`, `./formats`, `./dom`)**: Schema version 2 multi-page/multi-layer `DiagramDocument`, shared immutable `BuildDiagramScene` and concrete palette resolver (`ResolveDiagramExportTheme`), deterministic vector SVG and multi-page vector PDF writers, browser `@2x` Canvas 2D PNG export (`PNG_BROWSER_ONLY` server guard), cancellable module Web Worker layout runner, and XXE/ZIP-bomb-hardened `.vsdx`, `.drawio`, `.lucid`, 5-dialect Mermaid, and SVG import/export.
  - **CRDT Collaboration, Frozen FLS Projection & Opt-In Tool Inheritance (`@memberjunction/artifacts-core`, `@memberjunction/core-entities`, `@memberjunction/core-entities-server`, `@memberjunction/server`, `@memberjunction/ai-agents`, `@memberjunction/ai-core-plus`)**: Leaf `RoomKind: 'diagram' | 'workflow'` rooms with keyed `Y.Map` roots, deterministic `MaterializeDiagram` repair, selective undo, `ProjectDiagramForFreeze` card masking (`"Restricted card"`) and Workflow secret stripping, typed `Mutates`/`Permission` tool definitions, `DiagramToolLibrary`, opt-in immediate-parent inheritance (`JSON -> Diagram -> Workflow`), and `Diagram Builder` AI skill + Realtime `ArtifactWorkspace` presence.
  - **Standalone Studio, 4-Pillar Library & Unified Workflow Studio (`@memberjunction/ng-diagram-studio`, `@memberjunction/ng-artifacts`, `@memberjunction/ng-workflow-studio`, `@memberjunction/ng-flow-editor`, `@memberjunction/ng-conversations`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-core-entity-forms`, `@memberjunction/workflow-studio-core`)**: New L2A `<mj-diagram-studio>`, registered `DiagramArtifactViewerPlugin`, 4-pillar Library Create (`Docs · Sheets · Slides · Diagrams`) and connected-drive transfer, Workflow lifted visual overlays (`AIAgent.TypeConfiguration.diagram`), decorative annotation palette, concise 2–5 word connector pills (`EdgesByPathID[*].Label`), and refreshed class-registration manifests.
  - **All 15 Shipped MJ Core Flow Agents & Documentation (`metadata/agents/`, `metadata/CLAUDE.md`, `guides/`)**: Upgraded all 8 C1–C8 Core Workflows and all existing shipped Flow agents with TB vertical layouts, shaded phase zones, decision diamonds, callout annotations, crisp connector pills, and 100% compiler equivalence (preserving User Onboarding's unreachable `Permission Denied - Employees` baseline), plus permanent Shipped Workflow Visual Quality SOP and updated guides.

### Patch Changes

- b744825: Add MJ Whiteboard native Diagram & Workflow embedded widgets (with slot-bound signed frozen fallbacks, shared orthogonal obstacle-avoiding card connectors, and alignment snap guides) and Knowledge Hub 1-click "Send Subgraph to MJ Diagram" (accessible keyboard/pointer multiselect, scope preview, allowlisted DTO conversion, creation-time reauthorization, single-flight double-click protection, and Library deep-link retry).
- Updated dependencies [2109c11]
- Updated dependencies [a043941]
- Updated dependencies [a753621]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [2fb1a39]
- Updated dependencies [9dac291]
- Updated dependencies [ff885d9]
- Updated dependencies [ff750f8]
  - @memberjunction/diagram-core@6.3.0-edge.9
  - @memberjunction/whiteboard-core@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-code-editor@6.3.0-edge.9
  - @memberjunction/ng-markdown@6.3.0-edge.9

## 6.3.0-edge.8

### Patch Changes

- 49c01cc: Fix async state transition and concurrency races across Explorer shell, tab container, component cache, server connectivity, entity viewer and grid pagination/kanban/auto-save, document collaboration sessions, slide deck version checkpoints, workspace layout journaling, org-governed application loading, form coordinators and foreign-key fields, and whiteboard widget reload and scene delta tracking (along with DesktopApp and MobileApp Explorer hook state race fixes).
- 7f52fcb: Wave 0 true lift-and-shift salvage (superseding closed #8277): extract framework-agnostic `@memberjunction/html-editor-core` (L0 + `./dom` engine), `@memberjunction/whiteboard-core` (L0 state/tools/export/widget core), and `@memberjunction/artifacts-core` (`line-diff` L0 + `html-sandbox` `./dom` L1) with full Angular consumer delegation and deletion of duplicated Angular code/tests, declare `"mjUILayer": "L0"` on `@memberjunction/markdown-core`, and codify + enforce the True Lift-and-Shift / Zero Parallel Clone consumer-adoption rule in `ui-layers` (`@memberjunction/standards`) and UI layering documentation.
- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- 0341f03: Move the whiteboard Pen, Text, and Shape toolbar flyouts out of their trigger `<button>` elements into sibling containers, replace clickable swatch `<span>` elements with accessible `<button type="button">` controls (`aria-label` and `aria-pressed`) inside labelled `role="toolbar"` groups, and add keyboard arrow-key navigation, `Enter`/`Space` selection, and `Escape` dismissal with focus restoration to the tool trigger button.
- Updated dependencies [d0ba4d4]
- Updated dependencies [e778978]
- Updated dependencies [077e75d]
- Updated dependencies [49c01cc]
- Updated dependencies [37c534b]
- Updated dependencies [40bc8ae]
- Updated dependencies [bdff0b8]
- Updated dependencies [71607a5]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [9be51bb]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [fd45e9d]
- Updated dependencies [b801051]
- Updated dependencies [a7c4ce5]
- Updated dependencies [9400d64]
- Updated dependencies [02ec209]
- Updated dependencies [a9aeb09]
- Updated dependencies [7d98275]
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/whiteboard-core@6.3.0-edge.8
  - @memberjunction/ng-code-editor@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/ng-markdown@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 5b7ece6: Reduce realtime voice/screen-share token burn and initial mint prompt size:
  - Lower `DEFAULT_SCREEN_MAX_DIMENSION` from `1280` to `768` px (~64% fewer pixels per frame; on-demand vision planning remains at `1280` px) and lower the default screen-share sampling rate to `1/3` fps (1 frame every 3 seconds, clamped by provider `InboundVideoRate` and configurable via `ScreenCaptureRate` / `ScreenMaxDimension`).
  - Add unchanged-frame deduplication for screen-share captures with a configurable 18s keepalive (`ScreenKeepaliveIntervalMs`), plus `OnFrameSkipped` activity signaling so idle screens do not trip the stall watchdog.
  - Expose `CaptureNow()` on `FrameSampler` / `IRealtimeFrameSampler` and `ForceSendScreenFrame()` on `RealtimeCaptures` / `RealtimeSessionRuntime` so callers can push one fresh screen frame immediately after an action completes.
  - Tighten redundant prose in `Whiteboard_*`, `browser_*`, and `Media_*` tool definitions and omit empty duplicated parameter descriptions in `RealtimeClientSessionService.mapActionToToolDefinition`, trimming 9,548 serialized JSON chars (~2.4K estimated tokens, 37.2% reduction across those 37 tools) from the session mint payload without removing tools or safety guidance.

- Updated dependencies [a9792ef]
- Updated dependencies [1e799b1]
- Updated dependencies [735d927]
- Updated dependencies [19cfc3a]
- Updated dependencies [15b8d88]
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-code-editor@6.3.0-edge.7
  - @memberjunction/ng-markdown@6.3.0-edge.7

## 6.3.0-edge.6

### Minor Changes

- 4763f00: MJ Meet 2.0 redesign. Meet's tabs are now `Meetings` and `Library` (the Conversation Console and Operations resources stay registered for Contact Center / Telephony Operations).
  - `@memberjunction/livekit-room-core`: one local-timezone meeting timestamp formatter (`FormatMeetingTimestamp`, `FormatMeetingRange`, `FormatMeetingElapsed`), honest artifact readiness (`Video + Recap` / `Notes only` / `No recording`; replay only with playable media), AI co-host behavior presets (`On Cue` / `Silent Scribe` / `Co-Host` mapped onto turn-taking), a single overlay/drawer coordinator reducer, and the whiteboard↔meeting association convention.
  - `@memberjunction/ng-whiteboard` / `@memberjunction/ng-livekit-room`: full-bleed stage with a floating top bar, one dock, one coordinated right drawer (AI Memory / People & AI / Chat), an AI presence tile, Studio whiteboard mode, and `lkDrawerMemory` / `lkDrawerPeopleAi` / `lkMoreMenu` projection slots.
  - `@memberjunction/ng-mj-livekit-room`: the room binding drives the one overlay coordinator (`DispatchOverlay`), renders the real Invite People dialog (`InviteSender`), projects the AI Memory drawer (linked records, proposed actions, live notes) and People & AI (add agent with behavior + collapsible model/voice tuning, pause, tune, remove), explains recording availability (`RecordingAvailability`), forwards `ShowExplorerBack` / `ExplorerBackRequested` and `BehaviorMode`, and saves whiteboards linked to their `MeetingID`. Adds the green room, unified schedule/edit form, notes-only aware recap, and pure Meet Home row builders (`BuildMeetAgendaRows`, `BuildMeetMemoryRows`, `LoadMeetRecordingFlags`).
  - `@memberjunction/ng-base-application`: `MeetActiveSessionService` enforces single-call ownership: `RegisterSession(info, ownerToken, callbacks)` refuses a second owner, and `UpdateSession` / `SetImmersive` / `UnregisterSession` are no-ops for anyone but the owner (`ForceClearSession` on sign-out; `CreateMeetSessionOwnerToken` mints tokens). Also `ImmersiveModeActive$`, `ReturnToCall` (`RestoreCall` callback), and `AiAgentStatus` / `StageMode` on the snapshot. `StartSession` / `ClearSession` / `SetImmersiveModeActive` are replaced by the owner-scoped methods.
  - `@memberjunction/ng-ui-components`: `MJMenuTriggerDirective` exposes `IsOpen` and `Close()` so hosts can coordinate a menu with other overlays.
  - `@memberjunction/ng-realtime-media`: `<mj-media-controls>` emits `ShareMenuOpened` / `ShareMenuClosed` and offers `CloseShareMenu()`.
  - `@memberjunction/server` / `@memberjunction/graphql-dataprovider`: `StartMeeting` accepts optional `StartMeetingInput` (`AgentTurnMode` / `AgentTurnAddressing`, default `Active` / `Auto`); `UpdateMeeting` fails before removing agents when any participant save fails; recording-segment lookup failures propagate instead of reading as "no recording"; `StartLiveKitAgentRoomSession` returns the started bot's `AgentIdentity`.
  - `@memberjunction/ng-explorer-core` / `@memberjunction/ng-explorer-app`: immersive mode collapses the shell header and tab strip and suppresses the floating chat FAB during an on-screen call; the floating PiP is a compact audio-first pill (or compact video card); Meet Home has one launch bar (Start meeting → Green Room, Schedule, meeting code → Green Room), Today's Agenda and Recent Meeting Memory, a filterable Library, a schedule confirmation that never forces the Green Room, `← Explorer` minimize-to-PiP, and the post-call recap on leave.

  Reliability and honesty fixes:
  - `@memberjunction/core`: the Meet app's `Library` nav item now uses its own `MeetLibraryResource` driver class (`metadata/applications/.meet-application.json`).
  - `@memberjunction/server` / `@memberjunction/graphql-dataprovider`: `UpdateMeetingInput.RemoveAgentIDs` removes a replaced or cleared scheduled AI co-host; `CreateMeetingGuestInviteResult.EmailSent` reports whether the guest invite email was actually delivered.
  - `@memberjunction/ng-shared`: `NavigationService.ObserveTabActive(tabId)` and `FindNavItemByLabel` (with `LEGACY_NAV_ITEM_LABEL_ALIASES`, so saved `Meet Home` references land on `Meetings`).
  - `@memberjunction/livekit-room-core`: one exclusive overlay surface (`ReturnDrawer` restores the displaced drawer), `MJ_WHITEBOARD_ARTIFACT_TYPE_ID` + `IsWhiteboardArtifactForMeeting`, `CheckWallClockInTimeZone` (DST gap/overlap), `ResolveMeetPublicBaseUrl`, a `recording` error kind, and the honest `Voice muted` presence status.
  - `@memberjunction/ng-livekit-room` / `@memberjunction/ng-whiteboard`: `ShortcutsActive` (background/minimized rooms ignore Space/M/V and release push-to-talk on minimize, tab switch, blur and destroy), a room-owned `WhiteboardState` that survives Stage ↔ Whiteboard, `WhiteboardDirty`, local agent voice muting (`Muted` on participant audio, Silent Scribe muted), a single People & AI roster (`ProjectedAgentKeys`), floating top bar/dock and a full-width drawer sheet under 768px, token-only colours and a contrast-safe AI badge.
  - `@memberjunction/ng-mj-livekit-room`: no fake success — approval requires an executor's acknowledgement, the recap's Ask box requires an `AskAgentHandler`; inline agent Tune with a real restart; recording stop/pause resolves the server's active egress and never disconnects on failure; debounced whiteboard auto-save into one artifact with a flush before leave/end; invite dialog stale-match guard and honest delivery states; playable-only recap media with lookup-error and `loadedmetadata` autoplay; `Transcript Highlights` labelling; Library rows open board/chat-only meetings; schedule form agent reconciliation, DST validation and timer cleanup.
  - `@memberjunction/ng-explorer-core` / `@memberjunction/ng-base-application`: an immutable connected-call snapshot (`ConnectedCall`) so browsing never retargets the live room, join-attempt cancellation, unused instant meetings ended on abandonment, foreground-gated shortcuts, `MeetLibraryResource`, exact-tab PiP Return (`SourceTabId`), Green Room invite, `phase=schedule&meetingId` edit deep links, absolute shared links, `.ics` kept after edits, a real proposed-action executor (`MJ: Tasks`) and recap Ask handler.

### Patch Changes

- 72c6915: Whiteboard host chrome inputs and per-item protection (#7079). Six `Show*` inputs on the host (`ShowHeader`, `ShowStatusBar`, `ShowPageStrip`, `ShowMinimap`, `ShowShortcutHints`, `ShowAuthorship`, all default `true`) remove those pieces of chrome from the DOM, with pass-throughs on the board, zoom and snapshot components. A new `ItemProtection` input (declarative rules matched by `Kind`, `Author` and `Tag`, with an `Allow` list defaulting to move + reorder) keeps the user from editing, restyling, resizing, duplicating or deleting matched items through any board gesture: the context menu, editors, widget header buttons, resize handles, drag, eraser, Delete key, highlight dismissal, toolbar style picks, page deletion and Undo / Redo. Deleting an item moves any connector attached to it, so a delete is refused when such a connector is protected against moving, and a delete the user can make is always one they can undo. Protection is a UX guard, not an access control. The engine is not gated, so agent tools and embedder code still change protected items. New read-only engine helpers back this (`AllItems`, `GetPageItems`, `PeekUndoItems`, `PeekRedoItems`), plus `MoveItemsBy` (the capture-bounds-first group move that `MoveSelectedBy` now delegates to). Toolbar tool buttons are now named by their title (`aria-label`) with `aria-keyshortcuts`, and a read-only board no longer opens the inline editor on double-click. Defaults are unchanged.
- Updated dependencies [4763f00]
- Updated dependencies [910f3e1]
- Updated dependencies [608ba57]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ng-markdown@6.3.0-edge.6
  - @memberjunction/ng-code-editor@6.3.0-edge.6

## 6.3.0-edge.5

### Patch Changes

- Updated dependencies [0d6674c]
- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [30e7f45]
- Updated dependencies [7ef1ce4]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [7ba0ca6]
- Updated dependencies [3d22d7c]
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/ng-ui-components@6.3.0-edge.5
  - @memberjunction/ng-code-editor@6.3.0-edge.5
  - @memberjunction/ng-markdown@6.3.0-edge.5

## 6.3.0-edge.4

### Patch Changes

- Updated dependencies [480934f]
- Updated dependencies [d0fb2e8]
- Updated dependencies [6c35549]
- Updated dependencies [a337cd9]
  - @memberjunction/ng-ui-components@6.3.0-edge.4
  - @memberjunction/ng-markdown@6.3.0-edge.4
  - @memberjunction/ng-code-editor@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [00cb061]
- Updated dependencies [09041a8]
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/ng-code-editor@6.3.0-edge.3
  - @memberjunction/ng-markdown@6.3.0-edge.3
  - @memberjunction/ng-ui-components@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- Updated dependencies [d635ec5]
- Updated dependencies [6e740d7]
- Updated dependencies [3d5adab]
- Updated dependencies [66258b1]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/ng-ui-components@6.3.0-edge.2
  - @memberjunction/ng-markdown@6.3.0-edge.2
  - @memberjunction/ng-code-editor@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- 346a8d6: Content parsers read their input in linear time (CodeQL js/polynomial-redos, part of #5571). SKILL.md frontmatter, pipeline `{{ }}` templates, ContextCrush signature and whitespace passes, sentence and cell-range parsing, Loop templates, RSS/Atom item and permalink-guid extraction, vector template fields, Component Studio headings, realtime transcript markdown, whiteboard markdown export, SVG detection, React runtime error context and rgb() parsing, and connection-string redaction no longer use regexes that take quadratic time on crafted input. Results for well-formed input are unchanged.
- 2b4969f: Replace backtracking regexes (CodeQL `js/polynomial-redos`) with linear scans: new `TrimTrailingChars`, `TrimLeadingChars`, `TrimChars` and `IsEmailShaped` helpers in `@memberjunction/global`, used for URL, path and base64 trims and email-shape checks, plus index scans for Markdown fences and Slack link conversion. Results are unchanged for every input.
- Updated dependencies [2d938cf]
- Updated dependencies [44b885a]
- Updated dependencies [f53f828]
- Updated dependencies [2b4969f]
- Updated dependencies [6ea73e6]
- Updated dependencies [44f7869]
- Updated dependencies [ce32cbf]
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ng-markdown@6.3.0-edge.1
  - @memberjunction/ng-code-editor@6.3.0-edge.1
  - @memberjunction/ng-ui-components@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- d22c60f: Whiteboard item `Color` must be a hex color (`#rgb` / `#rrggbb`). Loading a saved board drops any other `Color` (ink falls back to the first pen color), and the HTML and SVG exports write only hex colors. `WHITEBOARD_PEN_COLORS` now lives in `whiteboard-state.ts` (still exported from the package).
- Updated dependencies [03bb8b6]
- Updated dependencies [1b282a0]
- Updated dependencies [4884a47]
- Updated dependencies [31cc053]
- Updated dependencies [6fd9fb7]
- Updated dependencies [5c4fa7c]
- Updated dependencies [7ace3ee]
- Updated dependencies [c889b72]
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/ng-ui-components@6.3.0-edge.0
  - @memberjunction/ng-code-editor@6.3.0-edge.0
  - @memberjunction/ng-markdown@6.3.0-edge.0

## 6.2.0

### Patch Changes

- f78fd63: Ctrl/Cmd+/ opens the command palette, and the whiteboard's Sees dropdown closes on an
  outside click.

  Two components declared the same host event twice, silently disabling a handler. Angular
  collects host listeners into an object keyed by event name, so a second `@HostListener`
  for the same event **replaces** the first — no build error, no warning.
  - `ShellComponent` declared `document:keydown` twice; the surviving handler did not
    handle the command-palette chord, so Ctrl/Cmd+/ never fired for the entire life of
    the feature.
  - `RealtimeWhiteboardHostComponent` had the same bug for `document:click`, killing the
    Sees dropdown's outside-click dismissal.

  Both packages get a source-level guard test, because a behavioural test can only observe
  the surviving handler — it cannot see that a second declaration clobbered the first.

  With the chord live, Ctrl/Cmd+/ no longer collides with places that already used it:
  - The shell leaves the chord to an element that already handled it, so Ctrl/Cmd+/ in a
    code editor toggles a comment without also opening the palette.
  - Component Studio's shortcuts panel opens with `?` only, and Data Explorer's `/` filter
    shortcut ignores Ctrl/Cmd+/.

  The palette could not be opened before, so two of its own bugs are fixed with it:
  - It lists only the user's own apps — the same list Home, the app switcher and the
    omnibar show — instead of every app in the system.
  - Its search row, now "Search everything", opens Search Results; nothing handled its
    event before. It shows only while the chrome shows search (`Shell.SearchBar.Enabled`),
    like the header search.

- dae1d31: Omnibus Core, AI/MCP/Agent & Angular Performance & Resource Optimization (Waves 1–3):
  - **Wave 1 (Core Data Access, Server Resolvers & Caching)**:
    - `MJ-CORE-6`: Collapse multi-query `RunView` execution (`viewSQL`, `countSQL`, `aggregateSQL`) into a single `ExecuteSQLBatch` call in `GenericDatabaseProvider`.
    - `MJ-CORE-9`: Resolve `UserView` metadata through `UserViewEngine.Instance` in `ResolverBase` / `RunViewResolver`, pass pre-resolved `ViewEntity` into `RunViewParams`, and reuse a single `Metadata` instance across `ArrayFilterEncryptedFieldsForAPI`.
    - `MJ-CORE-5`: Parallelize `BaseEngine` dataset item entity hydration (`Promise.all`), maintain `_datasetItemMappings` for in-place `AutoRefresh` on dataset-loaded configs, enable `AutoRefresh: true` on `TemplateEngineBase`, and validate Nunjucks compiled template cache against `sourceText`.
  - **Wave 2 (AI, Agents, Prompts, Vectors, MCP & A2A)**:
    - `MJ-AI-5` / `MJ-AI-6`: Replace dynamic `await import('stream')` with static `Readable` import in `MCPServer`, cache compiled `ToolConfig` entries and Zod schemas across sessions (`GetOrBuildCompiledToolConfigs` / `ClearCompiledToolCache`), and route tool handlers through the active request's `SessionContext`.
    - `MJ-AI-7`: Default `EntityVectorSyncer` `delayTimeMS` to `0`, parallelize `saveEntityRecordDocument` with bounded concurrency (`10`), and use `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-8`: Thread `provider?: IMetadataProvider` through `RerankObservabilityOptions` and save observability PromptRuns with `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-9`: Support single-INSERT pre-completed `AIPromptRun` steps (`completed` option on `createStepEntity`) and coalesce streaming progress chunks at 35ms intervals.
    - `MJ-AI-10` / `MJ-AI-11`: Parallelize `AgentPreExecutionRAG` scope searches (`Promise.all`), isolate `AgentRunWatchdog` sweeps per run (`{ provider, contextUser }`), and pause the watchdog interval when zero runs are active.
    - `MJ-AI-12` / `MJ-AI-13`: Replace 500ms SSE polling in `A2AServer` with event-driven `TaskStore.Subscribe` / `Notify`, cache the discovery `AgentCard`, and wire `TaskStore.CancelTask` (`AbortController`) to `AgentOperations.executeAgent()`.
    - `MJ-AI-14`: Short-circuit `ActionEngineServer.SnapshotInputParams` in $O(1)$ when execution logging is disabled and reuse a single `ClassFactory` action instance per `RunAction` lifecycle.
  - **Wave 3 (Angular Change Detection, Leaks & Algorithmic Hotspots)**:
    - `MJ-NG-4`: Add `ChangeDetectionStrategy.OnPush` and explicit `ChangeDetectorRef.markForCheck()` across `JoinGridComponent`, `SearchSuggestComponent`, `ArtifactTypePluginViewerComponent`, `ActionFormComponent`, `AIPromptFormComponent`, and Explorer AI/Communication dashboards (`AutotaggingPipelineResourceComponent`, `ExecutionMonitoringComponent`, `ModelPromptPriorityMatrixComponent`, `TagsResourceComponent`, `CommunicationMonitorResourceComponent`, `CommunicationLogsResourceComponent`, `CommunicationRunsResourceComponent`).
    - `MJ-NG-5`: Fix timer/listener/subject leaks across `MJNotificationsService`, `MessageListComponent`, `UserNotificationsComponent`, `ActionFormComponent`, `AIPromptFormComponent`, `AutotaggingPipelineResourceComponent`, and `ExecutionMonitoringComponent`.
    - `MJ-NG-6`: Pre-index and memoize hot template/filter/render paths in `ConversationChatAreaComponent`, `WhiteboardBoardComponent`, `EntityDataGridComponent`, `DataExplorerDashboardComponent`, and `MCPDashboardComponent`.

- 84fc9d4: The realtime overlay's channel surfaces can be moved. "Move to…", beside the active channel tab (and in the call pill while a surface is on the stage), puts a surface on the stage, back on its tab, or out of sight, and "Reset layout" puts every surface back. A surface on the stage is the focus layout: the call column folds away and the pill appears. A channel whose surface is elsewhere says where in its tab, with "Bring it here". Moves are saved per user (`mj.realtime.placement.v1`, through `UserInfoEngine`) and carry over to later sessions.

  `BaseRealtimeChannelClient` gains an optional `OnSurfacePlacementChange(placement)` hook, called right after `BindSurface` with the surface's placement and then on every move. `mj-media-stage` gives each surface's template its `Placement`, and `mj-realtime-channel-pane` passes it on. The whiteboard's header button becomes "Move to stage", or "Back to tab" while the board is on the stage, kept true by the new hook.

- f8ddfdc: Realtime agents can now inspect, operate and call actions inside live whiteboard HTML widgets, and widget state persists. Three new tools (`Whiteboard_InspectWidget`, `Whiteboard_OperateWidget`, `Whiteboard_CallWidget`) run over a two-way bridge into the sandboxed iframe (the sandbox stays `allow-scripts` only). Widgets can register actions (`MJWhiteboard.onAction`) and save state (`setState`/`onRestore`); widgets that don't get automatic form state, so answers survive re-mounts, page switches, `UpdateContent` and session resume, while undo never rewinds them and they stay out of `ToJSON` (LiveKit sync and artifacts). Widget submit and interaction events carry an optional `Author` (`'agent'` when an agent's command caused them), and the channel no longer reports an agent's own submit back to it as the user's. Access is controlled by the channel config key `widgetAccess` (`full` | `inspect-only` | `off`), `persistWidgetState`, protected subclass hooks (`MaxWidgetAccess`, `ResolveWidgetAccess()`, `OnBeforeWidgetCommand()`), per-widget opt-outs, and exposure (`ReturnsChannelData: 'state'`).

  Note for subclasses of `RealtimeWhiteboardChannel`: `ApplyAgentTool` now returns `string | Promise<string>` (board tools stay synchronous; the three widget tools are async). Code that assigns `super.ApplyAgentTool(...)` to a `string` should route `IsWhiteboardWidgetToolName(toolName)` calls straight to `super`; see the Realtime Channels Guide.

- 17d1336: Whiteboard export emits item author, font weight and font family only from their literal sets, and board loading coerces those fields on persisted items, so a crafted shared board cannot inject markup into exported or printed HTML (CodeQL #366, #367; #5569).
- 1aefcb4: `<mj-realtime-whiteboard-host>` gains a `ShowFocusToggle` input (default `true`). The header's Focus toggle ("Move to stage" / "Back to tab") only emits `FocusModeChange`; a host that composes the board into its own chrome has nothing to collapse, so the button was visible and did nothing, and could only be removed by `!important` CSS against an internal class name. Hosts without a stage now pass `[ShowFocusToggle]="false"`. `SetOnStage` and `FocusMode` keep working with the toggle hidden; the rest of the header is unchanged.

  `<mj-livekit-whiteboard-surface>` passes it: the LiveKit room has no stage and never serviced `FocusModeChange`, so its board header no longer carries the inert button.

- f125bb4: Whiteboard items gain an optional `Tag` (LXP P14.1). A host restyling the board from outside could only distinguish what the DOM distinguishes, and item KINDS were the only discriminator: one kind with two ROLES (a shape as a section head vs an empty "fill this in" slot, a sequence step done vs not yet reached) had no hook, so hosts resorted to content conventions like "a markdown item whose only child is a blockquote".
  - `Tag?: string` on `WhiteboardItemBase`, persisted with the item and settable through an `UpdateItem` patch. No behavior attached.
  - The board appends `wb-tag-<slug>` to every item wrapper (box kinds, ink paths, connector groups): lower-cased, runs of non-alphanumerics become one dash, capped at 32 characters, blank tags yield no class. The static-class wrappers became `[class]` bindings for it.
  - Every `Whiteboard_Add*` tool takes an optional `tag`, a new `Whiteboard_SetTag` tool re-tags or clears an existing item of any kind (so the agent can mark a step done later), and the compact scene view carries `tag` so the agent can tell a slot from a heading without re-reading content. A blank tag is stored as no tag.

- 7d4906b: Whiteboard: markdown panels can be resized taller or shorter by dragging. Agents add panels with a max-height cap and the text beyond it was clipped with no way to reveal it, because the resize gesture never wrote the height. The drag now moves the cap (with a live preview) and is undoable like any resize.
- 4c34ab8: `PenPalette` / `PenColors` entries must now be hex colors (`#rgb` or `#rrggbb`); anything else is dropped like a blank entry. The guard is `IsWhiteboardHexColor`, exported from `whiteboard-state` and shared with the agent tools' text-color check. Closes the path where a non-hex entry such as `url(...)` reached the swatch `style.background`, which Angular does not sanitize. README documents the `PenPalette` input.
- e600813: The whiteboard host gains a `PenPalette` input (LXP P14.3). The pen palette was a closed constant led by pale slate, tuned for MJ's dark canvas and near-invisible on a light host theme, and it was also the default pen; a host could remap the stroke with a CSS attribute selector on the hex, but the toolbar swatch still showed slate.
  - `[PenPalette]` on `<mj-realtime-whiteboard-host>` (array of hexes; `null` keeps the five MJ colors) is threaded to the toolbar, whose `PenColors` is now an input. When a palette arrives that excludes the current pen color, the pen moves to the palette's first entry. A non-array reads as no palette, the same defensive rule as `ToolRoster`; blank and non-string entries are dropped and a palette with nothing usable reads as none. Membership is compared case-insensitively, so a host's `#1D4ED8` keeps a pen holding `#1d4ed8`.
  - An input rather than CSS custom properties on purpose: ink items persist the chosen hex, so a `var()` palette would make saved boards theme-dependent. MJ's default palette is unchanged.

- 2f9e209: Whiteboard: a resize gesture that doesn't move a markdown panel's top or bottom edge no longer changes its max-height cap. A click on a handle (including the pixel of travel a real mouse or trackpad adds, under the same 3px threshold as a move) commits nothing, and a corner dragged only sideways changes the width but keeps the cap. Before, both lowered the cap to the text's current height, so the agent's next, longer answer clipped there.
- 382de4d: Trackpad zoom on the whiteboard now tracks the gesture. `OnWheel` read only the sign of `deltaY` and applied a fixed 10% step per event, so a macOS pinch (ctrl+wheel with small fractional deltas at the trackpad's sample rate) zoomed by event COUNT, not finger distance: about nine samples saturated the 25%–200% range, which is the "way too fast and abrupt, hard to fine-tune" report.
  - **Magnitude-scaled factor.** The zoom factor is `exp(-delta * k)` with the delta capped at 50px per event and `k` tuned so one mouse notch is still exactly the familiar 10% step. A 5px trackpad sample moves ~1%, and ten small samples land where one sample of their sum lands.
  - **`deltaMode` normalized.** Line and page deltas (Firefox mouse wheels) convert to pixels first instead of reading as a few pixels.
  - **Only `ctrlKey` zooms.** `metaKey` used to zoom too, so Cmd+two-finger scroll zoomed and macOS momentum kept it zooming after the fingers lifted. Cmd-scroll now pans like a plain scroll.
  - **Stepped zoom eases.** The zoom cluster's +/− buttons jump between presets (11%, then 25%, then 33%); the viewport now carries a 180ms transform transition for that button path only, honoring `prefers-reduced-motion`. The wheel and the hold-to-zoom tick path stay un-transitioned, since a transition on a continuous gesture lags it. New public `ViewportStepping` flag and `ZOOM_STEP_TRANSITION_MS` export on the board component.
  - **Board CSS is token-clean.** The six hardcoded colors the hex gate flagged on first touch (sticky paper gradients, sticky ink, the Sage cursor ink, the text-label shadow, the widget frame's fixed white) now derive from the `--mj-color-warning-*` ramp, the neutral ramp, and the board's `--sage` accent, so re-tinting the agent accent re-tints its notes. No visual change intended.

- 8576224: Three fixes in the HTML-widget input bridge's auto-submit fallback (the helper script every widget `srcdoc` carries).
  - **A typeless `<button>` no longer auto-submits.** The submit-ish click test read the button's `type` PROPERTY, and a `<button>` with no type attribute reports `type === 'submit'`, so clicking "Show hint" or "Play" forwarded the form 150 ms later and told the agent the user had submitted. The test now reads the `type` attribute; a button is submit-ish by its label, or by an explicit `type="submit"`.
  - **Checkbox groups keep every ticked value.** `collectFields` wrote `out[name] = 'checked'`, so two ticked boxes in a group collapsed to one `"checked"` with no record of which. Every ticked checkbox now lands in an array of its values under the group's label (`{ toppings: ["olives", "chili"] }`). A single ticked checkbox is a one-element array too, so the shape is stable whatever the count. Text, select and textarea values are unchanged.
  - **A valueless box reports its label.** A ticked checkbox or radio with no `value` attribute used to serialize as the native `"on"`, so a group of valueless boxes still lost which ones were ticked. It now reports the box's own label text (`<label>` wrapper or `for=`), so `{ toppings: ["Olives", "Chili"] }` comes through from agent HTML that never set values. A non-blank `value` always wins (an empty or whitespace-only attribute counts as absent), and a box with neither keeps `"on"`.
  - A new DOM spec executes the helper against a real document with `parent.postMessage` captured, so all three behaviours are pinned rather than the helper's source text.

- Updated dependencies [1419ba7]
- Updated dependencies [709de1a]
- Updated dependencies [dfe40a4]
- Updated dependencies [0581392]
- Updated dependencies [29b16ee]
- Updated dependencies [81aea34]
- Updated dependencies [0b509c0]
- Updated dependencies [6dc3aa9]
- Updated dependencies [59e32e0]
- Updated dependencies [8b62f8c]
- Updated dependencies [490cd8d]
- Updated dependencies [4283a82]
- Updated dependencies [56d7614]
- Updated dependencies [914e6ff]
- Updated dependencies [2274f42]
- Updated dependencies [09c7d57]
- Updated dependencies [c271ddf]
- Updated dependencies [ae0a662]
- Updated dependencies [e69634e]
- Updated dependencies [80905a1]
- Updated dependencies [5e1e343]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [db4e210]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [4d647e6]
- Updated dependencies [17a4137]
- Updated dependencies [36a3f9e]
- Updated dependencies [920bef8]
- Updated dependencies [60bd774]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/global@6.2.0
  - @memberjunction/ng-ui-components@6.2.0
  - @memberjunction/ng-markdown@6.2.0
  - @memberjunction/ng-code-editor@6.2.0

## 6.2.0-edge.8

### Patch Changes

- Updated dependencies [0b509c0]
- Updated dependencies [59e32e0]
- Updated dependencies [56d7614]
- Updated dependencies [e69634e]
  - @memberjunction/ng-markdown@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/ng-code-editor@6.2.0-edge.8
  - @memberjunction/ng-ui-components@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- f8ddfdc: Realtime agents can now inspect, operate and call actions inside live whiteboard HTML widgets, and widget state persists. Three new tools (`Whiteboard_InspectWidget`, `Whiteboard_OperateWidget`, `Whiteboard_CallWidget`) run over a two-way bridge into the sandboxed iframe (the sandbox stays `allow-scripts` only). Widgets can register actions (`MJWhiteboard.onAction`) and save state (`setState`/`onRestore`); widgets that don't get automatic form state, so answers survive re-mounts, page switches, `UpdateContent` and session resume, while undo never rewinds them and they stay out of `ToJSON` (LiveKit sync and artifacts). Widget submit and interaction events carry an optional `Author` (`'agent'` when an agent's command caused them), and the channel no longer reports an agent's own submit back to it as the user's. Access is controlled by the channel config key `widgetAccess` (`full` | `inspect-only` | `off`), `persistWidgetState`, protected subclass hooks (`MaxWidgetAccess`, `ResolveWidgetAccess()`, `OnBeforeWidgetCommand()`), per-widget opt-outs, and exposure (`ReturnsChannelData: 'state'`).

  Note for subclasses of `RealtimeWhiteboardChannel`: `ApplyAgentTool` now returns `string | Promise<string>` (board tools stay synchronous; the three widget tools are async). Code that assigns `super.ApplyAgentTool(...)` to a `string` should route `IsWhiteboardWidgetToolName(toolName)` calls straight to `super`; see the Realtime Channels Guide.

- 17d1336: Whiteboard export emits item author, font weight and font family only from their literal sets, and board loading coerces those fields on persisted items, so a crafted shared board cannot inject markup into exported or printed HTML (CodeQL #366, #367; #5569).
- Updated dependencies [1419ba7]
- Updated dependencies [29b16ee]
- Updated dependencies [4283a82]
- Updated dependencies [4ef13d6]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/ng-code-editor@6.2.0-edge.7
  - @memberjunction/ng-markdown@6.2.0-edge.7
  - @memberjunction/ng-ui-components@6.2.0-edge.7

## 6.2.0-edge.6

### Patch Changes

- dae1d31: Omnibus Core, AI/MCP/Agent & Angular Performance & Resource Optimization (Waves 1–3):
  - **Wave 1 (Core Data Access, Server Resolvers & Caching)**:
    - `MJ-CORE-6`: Collapse multi-query `RunView` execution (`viewSQL`, `countSQL`, `aggregateSQL`) into a single `ExecuteSQLBatch` call in `GenericDatabaseProvider`.
    - `MJ-CORE-9`: Resolve `UserView` metadata through `UserViewEngine.Instance` in `ResolverBase` / `RunViewResolver`, pass pre-resolved `ViewEntity` into `RunViewParams`, and reuse a single `Metadata` instance across `ArrayFilterEncryptedFieldsForAPI`.
    - `MJ-CORE-5`: Parallelize `BaseEngine` dataset item entity hydration (`Promise.all`), maintain `_datasetItemMappings` for in-place `AutoRefresh` on dataset-loaded configs, enable `AutoRefresh: true` on `TemplateEngineBase`, and validate Nunjucks compiled template cache against `sourceText`.
  - **Wave 2 (AI, Agents, Prompts, Vectors, MCP & A2A)**:
    - `MJ-AI-5` / `MJ-AI-6`: Replace dynamic `await import('stream')` with static `Readable` import in `MCPServer`, cache compiled `ToolConfig` entries and Zod schemas across sessions (`GetOrBuildCompiledToolConfigs` / `ClearCompiledToolCache`), and route tool handlers through the active request's `SessionContext`.
    - `MJ-AI-7`: Default `EntityVectorSyncer` `delayTimeMS` to `0`, parallelize `saveEntityRecordDocument` with bounded concurrency (`10`), and use `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-8`: Thread `provider?: IMetadataProvider` through `RerankObservabilityOptions` and save observability PromptRuns with `SaveReturnMode: 'datestamps_only'`.
    - `MJ-AI-9`: Support single-INSERT pre-completed `AIPromptRun` steps (`completed` option on `createStepEntity`) and coalesce streaming progress chunks at 35ms intervals.
    - `MJ-AI-10` / `MJ-AI-11`: Parallelize `AgentPreExecutionRAG` scope searches (`Promise.all`), isolate `AgentRunWatchdog` sweeps per run (`{ provider, contextUser }`), and pause the watchdog interval when zero runs are active.
    - `MJ-AI-12` / `MJ-AI-13`: Replace 500ms SSE polling in `A2AServer` with event-driven `TaskStore.Subscribe` / `Notify`, cache the discovery `AgentCard`, and wire `TaskStore.CancelTask` (`AbortController`) to `AgentOperations.executeAgent()`.
    - `MJ-AI-14`: Short-circuit `ActionEngineServer.SnapshotInputParams` in $O(1)$ when execution logging is disabled and reuse a single `ClassFactory` action instance per `RunAction` lifecycle.
  - **Wave 3 (Angular Change Detection, Leaks & Algorithmic Hotspots)**:
    - `MJ-NG-4`: Add `ChangeDetectionStrategy.OnPush` and explicit `ChangeDetectorRef.markForCheck()` across `JoinGridComponent`, `SearchSuggestComponent`, `ArtifactTypePluginViewerComponent`, `ActionFormComponent`, `AIPromptFormComponent`, and Explorer AI/Communication dashboards (`AutotaggingPipelineResourceComponent`, `ExecutionMonitoringComponent`, `ModelPromptPriorityMatrixComponent`, `TagsResourceComponent`, `CommunicationMonitorResourceComponent`, `CommunicationLogsResourceComponent`, `CommunicationRunsResourceComponent`).
    - `MJ-NG-5`: Fix timer/listener/subject leaks across `MJNotificationsService`, `MessageListComponent`, `UserNotificationsComponent`, `ActionFormComponent`, `AIPromptFormComponent`, `AutotaggingPipelineResourceComponent`, and `ExecutionMonitoringComponent`.
    - `MJ-NG-6`: Pre-index and memoize hot template/filter/render paths in `ConversationChatAreaComponent`, `WhiteboardBoardComponent`, `EntityDataGridComponent`, `DataExplorerDashboardComponent`, and `MCPDashboardComponent`.

- f125bb4: Whiteboard items gain an optional `Tag` (LXP P14.1). A host restyling the board from outside could only distinguish what the DOM distinguishes, and item KINDS were the only discriminator: one kind with two ROLES (a shape as a section head vs an empty "fill this in" slot, a sequence step done vs not yet reached) had no hook, so hosts resorted to content conventions like "a markdown item whose only child is a blockquote".
  - `Tag?: string` on `WhiteboardItemBase`, persisted with the item and settable through an `UpdateItem` patch. No behavior attached.
  - The board appends `wb-tag-<slug>` to every item wrapper (box kinds, ink paths, connector groups): lower-cased, runs of non-alphanumerics become one dash, capped at 32 characters, blank tags yield no class. The static-class wrappers became `[class]` bindings for it.
  - Every `Whiteboard_Add*` tool takes an optional `tag`, a new `Whiteboard_SetTag` tool re-tags or clears an existing item of any kind (so the agent can mark a step done later), and the compact scene view carries `tag` so the agent can tell a slot from a heading without re-reading content. A blank tag is stored as no tag.

- 4c34ab8: `PenPalette` / `PenColors` entries must now be hex colors (`#rgb` or `#rrggbb`); anything else is dropped like a blank entry. The guard is `IsWhiteboardHexColor`, exported from `whiteboard-state` and shared with the agent tools' text-color check. Closes the path where a non-hex entry such as `url(...)` reached the swatch `style.background`, which Angular does not sanitize. README documents the `PenPalette` input.
- e600813: The whiteboard host gains a `PenPalette` input (LXP P14.3). The pen palette was a closed constant led by pale slate, tuned for MJ's dark canvas and near-invisible on a light host theme, and it was also the default pen; a host could remap the stroke with a CSS attribute selector on the hex, but the toolbar swatch still showed slate.
  - `[PenPalette]` on `<mj-realtime-whiteboard-host>` (array of hexes; `null` keeps the five MJ colors) is threaded to the toolbar, whose `PenColors` is now an input. When a palette arrives that excludes the current pen color, the pen moves to the palette's first entry. A non-array reads as no palette, the same defensive rule as `ToolRoster`; blank and non-string entries are dropped and a palette with nothing usable reads as none. Membership is compared case-insensitively, so a host's `#1D4ED8` keeps a pen holding `#1d4ed8`.
  - An input rather than CSS custom properties on purpose: ink items persist the chosen hex, so a `var()` palette would make saved boards theme-dependent. MJ's default palette is unchanged.

- Updated dependencies [709de1a]
- Updated dependencies [0581392]
- Updated dependencies [914e6ff]
- Updated dependencies [09c7d57]
- Updated dependencies [db4e210]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [5b41d48]
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ng-ui-components@6.2.0-edge.6
  - @memberjunction/ng-markdown@6.2.0-edge.6
  - @memberjunction/ng-code-editor@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- 1aefcb4: `<mj-realtime-whiteboard-host>` gains a `ShowFocusToggle` input (default `true`). The header's Focus toggle ("Move to stage" / "Back to tab") only emits `FocusModeChange`; a host that composes the board into its own chrome has nothing to collapse, so the button was visible and did nothing, and could only be removed by `!important` CSS against an internal class name. Hosts without a stage now pass `[ShowFocusToggle]="false"`. `SetOnStage` and `FocusMode` keep working with the toggle hidden; the rest of the header is unchanged.

  `<mj-livekit-whiteboard-surface>` passes it: the LiveKit room has no stage and never serviced `FocusModeChange`, so its board header no longer carries the inert button.

- 2f9e209: Whiteboard: a resize gesture that doesn't move a markdown panel's top or bottom edge no longer changes its max-height cap. A click on a handle (including the pixel of travel a real mouse or trackpad adds, under the same 3px threshold as a move) commits nothing, and a corner dragged only sideways changes the width but keeps the cap. Before, both lowered the cap to the text's current height, so the agent's next, longer answer clipped there.
- 382de4d: Trackpad zoom on the whiteboard now tracks the gesture. `OnWheel` read only the sign of `deltaY` and applied a fixed 10% step per event, so a macOS pinch (ctrl+wheel with small fractional deltas at the trackpad's sample rate) zoomed by event COUNT, not finger distance: about nine samples saturated the 25%–200% range, which is the "way too fast and abrupt, hard to fine-tune" report.
  - **Magnitude-scaled factor.** The zoom factor is `exp(-delta * k)` with the delta capped at 50px per event and `k` tuned so one mouse notch is still exactly the familiar 10% step. A 5px trackpad sample moves ~1%, and ten small samples land where one sample of their sum lands.
  - **`deltaMode` normalized.** Line and page deltas (Firefox mouse wheels) convert to pixels first instead of reading as a few pixels.
  - **Only `ctrlKey` zooms.** `metaKey` used to zoom too, so Cmd+two-finger scroll zoomed and macOS momentum kept it zooming after the fingers lifted. Cmd-scroll now pans like a plain scroll.
  - **Stepped zoom eases.** The zoom cluster's +/− buttons jump between presets (11%, then 25%, then 33%); the viewport now carries a 180ms transform transition for that button path only, honoring `prefers-reduced-motion`. The wheel and the hold-to-zoom tick path stay un-transitioned, since a transition on a continuous gesture lags it. New public `ViewportStepping` flag and `ZOOM_STEP_TRANSITION_MS` export on the board component.
  - **Board CSS is token-clean.** The six hardcoded colors the hex gate flagged on first touch (sticky paper gradients, sticky ink, the Sage cursor ink, the text-label shadow, the widget frame's fixed white) now derive from the `--mj-color-warning-*` ramp, the neutral ramp, and the board's `--sage` accent, so re-tinting the agent accent re-tints its notes. No visual change intended.

- 8576224: Three fixes in the HTML-widget input bridge's auto-submit fallback (the helper script every widget `srcdoc` carries).
  - **A typeless `<button>` no longer auto-submits.** The submit-ish click test read the button's `type` PROPERTY, and a `<button>` with no type attribute reports `type === 'submit'`, so clicking "Show hint" or "Play" forwarded the form 150 ms later and told the agent the user had submitted. The test now reads the `type` attribute; a button is submit-ish by its label, or by an explicit `type="submit"`.
  - **Checkbox groups keep every ticked value.** `collectFields` wrote `out[name] = 'checked'`, so two ticked boxes in a group collapsed to one `"checked"` with no record of which. Every ticked checkbox now lands in an array of its values under the group's label (`{ toppings: ["olives", "chili"] }`). A single ticked checkbox is a one-element array too, so the shape is stable whatever the count. Text, select and textarea values are unchanged.
  - **A valueless box reports its label.** A ticked checkbox or radio with no `value` attribute used to serialize as the native `"on"`, so a group of valueless boxes still lost which ones were ticked. It now reports the box's own label text (`<label>` wrapper or `for=`), so `{ toppings: ["Olives", "Chili"] }` comes through from agent HTML that never set values. A non-blank `value` always wins (an empty or whitespace-only attribute counts as absent), and a box with neither keeps `"on"`.
  - A new DOM spec executes the helper against a real document with `parent.postMessage` captured, so all three behaviours are pinned rather than the helper's source text.

- Updated dependencies [81aea34]
- Updated dependencies [8b62f8c]
- Updated dependencies [2274f42]
- Updated dependencies [c271ddf]
- Updated dependencies [17a4137]
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/ng-ui-components@6.2.0-edge.5
  - @memberjunction/ng-markdown@6.2.0-edge.5
  - @memberjunction/ng-code-editor@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- 84fc9d4: The realtime overlay's channel surfaces can be moved. "Move to…", beside the active channel tab (and in the call pill while a surface is on the stage), puts a surface on the stage, back on its tab, or out of sight, and "Reset layout" puts every surface back. A surface on the stage is the focus layout: the call column folds away and the pill appears. A channel whose surface is elsewhere says where in its tab, with "Bring it here". Moves are saved per user (`mj.realtime.placement.v1`, through `UserInfoEngine`) and carry over to later sessions.

  `BaseRealtimeChannelClient` gains an optional `OnSurfacePlacementChange(placement)` hook, called right after `BindSurface` with the surface's placement and then on every move. `mj-media-stage` gives each surface's template its `Placement`, and `mj-realtime-channel-pane` passes it on. The whiteboard's header button becomes "Move to stage", or "Back to tab" while the board is on the stage, kept true by the new hook.

- 7d4906b: Whiteboard: markdown panels can be resized taller or shorter by dragging. Agents add panels with a max-height cap and the text beyond it was clipped with no way to reveal it, because the resize gesture never wrote the height. The drag now moves the cap (with a live preview) and is undoable like any resize.
- Updated dependencies [6dc3aa9]
- Updated dependencies [490cd8d]
- Updated dependencies [ae0a662]
- Updated dependencies [5e1e343]
- Updated dependencies [25f7b82]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/ng-ui-components@6.2.0-edge.4
  - @memberjunction/ng-markdown@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/ng-code-editor@6.2.0-edge.4

## 6.2.0-edge.3

### Patch Changes

- Updated dependencies [dfe40a4]
- Updated dependencies [60bd774]
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/ng-ui-components@6.2.0-edge.3
  - @memberjunction/ng-code-editor@6.2.0-edge.3
  - @memberjunction/ng-markdown@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- Updated dependencies [4d647e6]
- Updated dependencies [369e229]
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/ng-ui-components@6.2.0-edge.2
  - @memberjunction/ng-code-editor@6.2.0-edge.2
  - @memberjunction/ng-markdown@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- f78fd63: Ctrl/Cmd+/ opens the command palette, and the whiteboard's Sees dropdown closes on an
  outside click.

  Two components declared the same host event twice, silently disabling a handler. Angular
  collects host listeners into an object keyed by event name, so a second `@HostListener`
  for the same event **replaces** the first — no build error, no warning.
  - `ShellComponent` declared `document:keydown` twice; the surviving handler did not
    handle the command-palette chord, so Ctrl/Cmd+/ never fired for the entire life of
    the feature.
  - `RealtimeWhiteboardHostComponent` had the same bug for `document:click`, killing the
    Sees dropdown's outside-click dismissal.

  Both packages get a source-level guard test, because a behavioural test can only observe
  the surviving handler — it cannot see that a second declaration clobbered the first.

  With the chord live, Ctrl/Cmd+/ no longer collides with places that already used it:
  - The shell leaves the chord to an element that already handled it, so Ctrl/Cmd+/ in a
    code editor toggles a comment without also opening the palette.
  - Component Studio's shortcuts panel opens with `?` only, and Data Explorer's `/` filter
    shortcut ignores Ctrl/Cmd+/.

  The palette could not be opened before, so two of its own bugs are fixed with it:
  - It lists only the user's own apps — the same list Home, the app switcher and the
    omnibar show — instead of every app in the system.
  - Its search row, now "Search everything", opens Search Results; nothing handled its
    event before. It shows only while the chrome shows search (`Shell.SearchBar.Enabled`),
    like the header search.

- Updated dependencies [80905a1]
- Updated dependencies [920bef8]
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/ng-code-editor@6.2.0-edge.1
  - @memberjunction/ng-markdown@6.2.0-edge.1
  - @memberjunction/ng-ui-components@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- @memberjunction/ng-code-editor@6.2.0-edge.0
- @memberjunction/ng-markdown@6.2.0-edge.0
- @memberjunction/ng-ui-components@6.2.0-edge.0
- @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Patch Changes

- 4273317: Accessibility: shell landmarks + skip link, focus containment, and focus-ring token safety.

  Fixes eight WCAG 2.1 A/AA findings raised against the Explorer shell and shared primitives. A ninth — `mj-dropdown` having no way to be given an accessible name — was fixed independently on this line by #3860 and its follow-ups while this work was in flight, so it is not part of this changeset.

  **Shell (`ng-explorer-core`)**
  - Adds a "Skip to main content" link as the first focusable element in the shell, and marks the routed content region as the `main` landmark (`role="main"`, focusable target). **Consuming apps that added their own skip link should remove it on upgrade** — the shell's now comes first in DOM order, and two stacked skip links is worse than none.
  - The global search input, the account/avatar button and the mobile-nav toggle now carry real accessible names. The avatar's name lives on the button, so it survives the icon-fallback path when the avatar image fails to load.
  - The closed mobile nav drawer and the closed search popup are now `inert` and `visibility: hidden` (transitioned so the slide-out still animates). They previously kept every control inside them in the tab order while closed. When the drawer closes with focus inside it, focus returns to the toggle instead of dropping to `<body>`.
  - The command palette already had `role="dialog"`/`aria-modal`; it now also traps Tab while open and returns focus to whatever was focused when it opened. `aria-modal` never stopped Tab on its own.

  **Focus-ring tokens (`ng-shared-generic`)**
  - New `--mj-focus-ring-color` companion to `--mj-focus-ring`. `--mj-focus-ring` is a two-part box-shadow value: `outline: 2px solid var(--mj-focus-ring)` looks correct, parses, and renders nothing. Use `--mj-focus-ring` in `box-shadow` and `--mj-focus-ring-color` in `outline`. A new `check:focus-ring` gate fails on the broken form.

  **Whiteboard (`ng-whiteboard`)**
  - The eleven bare single-character tool shortcuts (`v h p r s t m w i c e`) listened on `document` and fired anywhere on the page, failing WCAG 2.1.4. They are now scoped to focus being inside the whiteboard host, which is made click-focusable for that purpose. Scoping covers the host's whole keydown handler, so undo/redo (`Cmd/Ctrl+Z`, `+Y`), `Escape` and `Delete`/`Backspace` are focus-gated too — a board that swallows the document's `Cmd+Z` from anywhere on the page is its own bug. **Behavior change**: none of these fire while focus is elsewhere on the page. `EnableGlobalShortcuts` restores the old behavior for surfaces that accept the exposure.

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

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- ce3d526: Whiteboard: roster follow-ups — Restyle follows the text tool, an empty roster lands on Select, and the host gains `ReadOnly`.

  Four corrections to the `ToolRoster` work, raised in review.

  **Restyle… now follows the `text` tool.** It is the one item-menu action that is also a door to a tool: it opens the toolbar's text style flyout, which only exists because the text tool's button renders it. Under a roster without `text` the entry was present and did nothing. The rest of the item menu stays deliberately roster-blind — Edit, Duplicate, z-order and Delete are authoring on what already exists, not tool selection.

  **An empty or all-typo roster now clamps the active tool to `select`.** It previously left the current tool alone, on the reasoning that the board must always hold something. It must — but holding the tool the roster just revoked was the one answer that kept a _creating_ tool live with no toolbar to see it and no key to change it: `Tool = 'html'` followed by `ToolRoster = []` went on placing widgets. An empty roster still does not make the board read-only.

  **`RealtimeWhiteboardHostComponent` gains `@Input() ReadOnly` (default `false`).** The board component has had it all along; the host had no passthrough, so the documented advice to "use `ReadOnly` for that axis" was an `NG8002` for anyone who followed it. The host now binds it to the board and adds the chrome only it owns: no floating toolbar (matching `WhiteboardSnapshotComponent`), no Undo on the agent toast, and a keyboard handler that returns before any key can act — `Escape` included, because "the keyboard does nothing here" is a rule a user can hold and "does nothing except Escape" is one they have to be told. Pan and zoom stay live. `ReadOnly` does not reset `Tool`; the board ignores edits regardless.

  The two axes are not substitutes: the roster answers _which tools are offered_, `ReadOnly` answers _whether anything mutates_.

  **`ToolRoster` tolerates a non-array and re-clamps on content change.** A static attribute (`ToolRoster="select,pan"`, a plausible slip for the binding) set a string, which reached the roster helpers as an accidental substring matcher and rendered a garbage palette — or threw outright, when the string did not contain the held tool's name and the clamp's `.filter` ran on a `String`. Non-arrays now read as no roster. The kept value is a frozen copy compared by content rather than by identity, which was wrong in both directions: a bound array literal is a new reference every change-detection pass (re-clamping forever, fighting the user for the active tool), and an array mutated in place keeps its reference (never re-clamping, leaving a revoked tool held).

  Behavior change: `ReadOnly` defaults to `false` and every roster default still reproduces today's rendering. `ToolRoster` ships in this same release, so the Restyle and empty-roster rules above are simply how it behaves from the start — the `ToolRoster` entry in these notes describes it the same way. Anyone who adopted the roster before this release from an unreleased build or the `lts/5` backport loses the Restyle entry on sticky and text items when their roster omits `text`; that entry did nothing for them.

- ba71cd4: Whiteboard: a host-controllable `ToolRoster` that gates the toolbar, the keyboard shortcuts and the canvas context menu together.

  `RealtimeWhiteboardHostComponent` gains `@Input() ToolRoster: readonly WhiteboardTool[] | null` (default `null` = all eleven tools, today's rendering). It governs which tools are AVAILABLE, and closes every door to a tool it leaves out: the toolbar button, the single-letter shortcut, and the canvas right-click "add … here" action.

  The invariant is enforced where the tool is written rather than at each place it is read: the host's `Tool` is a setter that ignores a disallowed write, so a shortcut or gesture added later cannot reintroduce a hole by forgetting a guard. If the tool you are holding leaves the roster, the host moves to `select`, or to the roster's first known entry when `select` is not on it — never to whatever the host happened to list first. A roster that names no real tool at all lands on `select` too: the board always holds a tool, and `select` is the one that can create nothing.

  The roster is deliberately NOT a content policy. It does not restrict what already exists on the board, what the agent places, or authoring on existing items: Duplicate, z-order, Delete and pasting an image are unaffected. The one exception is **Restyle…**, which is hidden when the roster omits `text` — Restyle opens the text tool's style flyout, so without that tool the entry would be present and do nothing. Whether anything mutates at all is the separate `ReadOnly` input on the same host.

  Why all three at once: a consumer that hid five toolbar buttons with CSS found the right-click menu still offered "Add widget here" and the `w` key still placed one. A roster that gated only the toolbar would have shipped the same hole as a prop.

  Behavior change: none. Every default reproduces today's rendering; `BuildWhiteboardContextMenu(item)` without a roster is unchanged.

- Updated dependencies [394d276]
- Updated dependencies [834f8d7]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [4c1de04]
- Updated dependencies [1940a4d]
- Updated dependencies [deea1a3]
- Updated dependencies [c09c818]
- Updated dependencies [a5f92d2]
- Updated dependencies [51017a5]
- Updated dependencies [cefc302]
- Updated dependencies [080f4cd]
- Updated dependencies [e93f221]
- Updated dependencies [10cbc60]
- Updated dependencies [be0bdb2]
- Updated dependencies [d26e202]
- Updated dependencies [48ff99f]
- Updated dependencies [23c2521]
- Updated dependencies [394d276]
- Updated dependencies [6ecfaa0]
- Updated dependencies [cf2484c]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [394d276]
- Updated dependencies [1bd9674]
- Updated dependencies [7fcdc2d]
  - @memberjunction/ng-ui-components@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/ng-code-editor@6.1.0
  - @memberjunction/ng-markdown@6.1.0

## 6.1.0-edge.7

### Patch Changes

- Updated dependencies [cf2484c]
- Updated dependencies [7fcdc2d]
  - @memberjunction/ng-ui-components@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ng-code-editor@6.1.0-edge.7
  - @memberjunction/ng-markdown@6.1.0-edge.7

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

- ce3d526: Whiteboard: roster follow-ups — Restyle follows the text tool, an empty roster lands on Select, and the host gains `ReadOnly`.

  Four corrections to the `ToolRoster` work, raised in review.

  **Restyle… now follows the `text` tool.** It is the one item-menu action that is also a door to a tool: it opens the toolbar's text style flyout, which only exists because the text tool's button renders it. Under a roster without `text` the entry was present and did nothing. The rest of the item menu stays deliberately roster-blind — Edit, Duplicate, z-order and Delete are authoring on what already exists, not tool selection.

  **An empty or all-typo roster now clamps the active tool to `select`.** It previously left the current tool alone, on the reasoning that the board must always hold something. It must — but holding the tool the roster just revoked was the one answer that kept a _creating_ tool live with no toolbar to see it and no key to change it: `Tool = 'html'` followed by `ToolRoster = []` went on placing widgets. An empty roster still does not make the board read-only.

  **`RealtimeWhiteboardHostComponent` gains `@Input() ReadOnly` (default `false`).** The board component has had it all along; the host had no passthrough, so the documented advice to "use `ReadOnly` for that axis" was an `NG8002` for anyone who followed it. The host now binds it to the board and adds the chrome only it owns: no floating toolbar (matching `WhiteboardSnapshotComponent`), no Undo on the agent toast, and a keyboard handler that returns before any key can act — `Escape` included, because "the keyboard does nothing here" is a rule a user can hold and "does nothing except Escape" is one they have to be told. Pan and zoom stay live. `ReadOnly` does not reset `Tool`; the board ignores edits regardless.

  The two axes are not substitutes: the roster answers _which tools are offered_, `ReadOnly` answers _whether anything mutates_.

  **`ToolRoster` tolerates a non-array and re-clamps on content change.** A static attribute (`ToolRoster="select,pan"`, a plausible slip for the binding) set a string, which reached the roster helpers as an accidental substring matcher and rendered a garbage palette — or threw outright, when the string did not contain the held tool's name and the clamp's `.filter` ran on a `String`. Non-arrays now read as no roster. The kept value is a frozen copy compared by content rather than by identity, which was wrong in both directions: a bound array literal is a new reference every change-detection pass (re-clamping forever, fighting the user for the active tool), and an array mutated in place keeps its reference (never re-clamping, leaving a revoked tool held).

  Behavior change: `ReadOnly` defaults to `false` and every roster default still reproduces today's rendering. `ToolRoster` ships in this same release, so the Restyle and empty-roster rules above are simply how it behaves from the start — the `ToolRoster` entry in these notes describes it the same way. Anyone who adopted the roster before this release from an unreleased build or the `lts/5` backport loses the Restyle entry on sticky and text items when their roster omits `text`; that entry did nothing for them.

- ba71cd4: Whiteboard: a host-controllable `ToolRoster` that gates the toolbar, the keyboard shortcuts and the canvas context menu together.

  `RealtimeWhiteboardHostComponent` gains `@Input() ToolRoster: readonly WhiteboardTool[] | null` (default `null` = all eleven tools, today's rendering). It governs which tools are AVAILABLE, and closes every door to a tool it leaves out: the toolbar button, the single-letter shortcut, and the canvas right-click "add … here" action.

  The invariant is enforced where the tool is written rather than at each place it is read: the host's `Tool` is a setter that ignores a disallowed write, so a shortcut or gesture added later cannot reintroduce a hole by forgetting a guard. If the tool you are holding leaves the roster, the host moves to `select`, or to the roster's first known entry when `select` is not on it — never to whatever the host happened to list first. A roster that names no real tool at all lands on `select` too: the board always holds a tool, and `select` is the one that can create nothing.

  The roster is deliberately NOT a content policy. It does not restrict what already exists on the board, what the agent places, or authoring on existing items: Duplicate, z-order, Delete and pasting an image are unaffected. The one exception is **Restyle…**, which is hidden when the roster omits `text` — Restyle opens the text tool's style flyout, so without that tool the entry would be present and do nothing. Whether anything mutates at all is the separate `ReadOnly` input on the same host.

  Why all three at once: a consumer that hid five toolbar buttons with CSS found the right-click menu still offered "Add widget here" and the `w` key still placed one. A roster that gated only the toolbar would have shipped the same hole as a prop.

  Behavior change: none. Every default reproduces today's rendering; `BuildWhiteboardContextMenu(item)` without a roster is unchanged.

- Updated dependencies [b915983]
- Updated dependencies [197fdf8]
- Updated dependencies [4c1de04]
- Updated dependencies [51017a5]
- Updated dependencies [10cbc60]
  - @memberjunction/ng-code-editor@6.1.0-edge.6
  - @memberjunction/ng-markdown@6.1.0-edge.6
  - @memberjunction/ng-ui-components@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- 4273317: Accessibility: shell landmarks + skip link, focus containment, and focus-ring token safety.

  Fixes eight WCAG 2.1 A/AA findings raised against the Explorer shell and shared primitives. A ninth — `mj-dropdown` having no way to be given an accessible name — was fixed independently on this line by #3860 and its follow-ups while this work was in flight, so it is not part of this changeset.

  **Shell (`ng-explorer-core`)**
  - Adds a "Skip to main content" link as the first focusable element in the shell, and marks the routed content region as the `main` landmark (`role="main"`, focusable target). **Consuming apps that added their own skip link should remove it on upgrade** — the shell's now comes first in DOM order, and two stacked skip links is worse than none.
  - The global search input, the account/avatar button and the mobile-nav toggle now carry real accessible names. The avatar's name lives on the button, so it survives the icon-fallback path when the avatar image fails to load.
  - The closed mobile nav drawer and the closed search popup are now `inert` and `visibility: hidden` (transitioned so the slide-out still animates). They previously kept every control inside them in the tab order while closed. When the drawer closes with focus inside it, focus returns to the toggle instead of dropping to `<body>`.
  - The command palette already had `role="dialog"`/`aria-modal`; it now also traps Tab while open and returns focus to whatever was focused when it opened. `aria-modal` never stopped Tab on its own.

  **Focus-ring tokens (`ng-shared-generic`)**
  - New `--mj-focus-ring-color` companion to `--mj-focus-ring`. `--mj-focus-ring` is a two-part box-shadow value: `outline: 2px solid var(--mj-focus-ring)` looks correct, parses, and renders nothing. Use `--mj-focus-ring` in `box-shadow` and `--mj-focus-ring-color` in `outline`. A new `check:focus-ring` gate fails on the broken form.

  **Whiteboard (`ng-whiteboard`)**
  - The eleven bare single-character tool shortcuts (`v h p r s t m w i c e`) listened on `document` and fired anywhere on the page, failing WCAG 2.1.4. They are now scoped to focus being inside the whiteboard host, which is made click-focusable for that purpose. Scoping covers the host's whole keydown handler, so undo/redo (`Cmd/Ctrl+Z`, `+Y`), `Escape` and `Delete`/`Backspace` are focus-gated too — a board that swallows the document's `Cmd+Z` from anywhere on the page is its own bug. **Behavior change**: none of these fire while focus is elsewhere on the page. `EnableGlobalShortcuts` restores the old behavior for surfaces that accept the exposure.

- Updated dependencies [1940a4d]
- Updated dependencies [c09c818]
- Updated dependencies [e93f221]
- Updated dependencies [23c2521]
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ng-ui-components@6.1.0-edge.5
  - @memberjunction/ng-markdown@6.1.0-edge.5
  - @memberjunction/ng-code-editor@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [4586215]
- Updated dependencies [a5f92d2]
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/ng-code-editor@6.1.0-edge.4
  - @memberjunction/ng-markdown@6.1.0-edge.4
  - @memberjunction/ng-ui-components@6.1.0-edge.4

## 6.1.0-edge.3

### Patch Changes

- Updated dependencies [834f8d7]
- Updated dependencies [deea1a3]
- Updated dependencies [cefc302]
- Updated dependencies [be0bdb2]
- Updated dependencies [6ecfaa0]
- Updated dependencies [f5ec13b]
- Updated dependencies [1bd9674]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/ng-code-editor@6.1.0-edge.3
  - @memberjunction/ng-ui-components@6.1.0-edge.3
  - @memberjunction/ng-markdown@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [080f4cd]
- Updated dependencies [48ff99f]
- Updated dependencies [de343b5]
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/ng-code-editor@6.1.0-edge.2
  - @memberjunction/ng-markdown@6.1.0-edge.2
  - @memberjunction/ng-ui-components@6.1.0-edge.2

## 6.1.0-edge.1

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/ng-ui-components@6.1.0-edge.1
  - @memberjunction/ng-code-editor@6.1.0-edge.1
  - @memberjunction/ng-markdown@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [d26e202]
  - @memberjunction/ng-ui-components@6.1.0-edge.0
  - @memberjunction/ng-markdown@6.1.0-edge.0
  - @memberjunction/ng-code-editor@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- @memberjunction/ng-code-editor@6.0.0
- @memberjunction/ng-markdown@6.0.0
- @memberjunction/ng-ui-components@6.0.0
- @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- @memberjunction/ng-code-editor@5.51.0
- @memberjunction/ng-markdown@5.51.0
- @memberjunction/ng-ui-components@5.51.0
- @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- @memberjunction/ng-code-editor@5.50.0
- @memberjunction/ng-markdown@5.50.0
- @memberjunction/ng-ui-components@5.50.0
- @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [9c07270]
  - @memberjunction/global@5.49.0
  - @memberjunction/ng-markdown@5.49.0
  - @memberjunction/ng-ui-components@5.49.0
  - @memberjunction/ng-code-editor@5.49.0

## 5.48.0

### Patch Changes

- @memberjunction/ng-code-editor@5.48.0
- @memberjunction/ng-markdown@5.48.0
- @memberjunction/ng-ui-components@5.48.0
- @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- @memberjunction/ng-code-editor@5.47.0
- @memberjunction/ng-markdown@5.47.0
- @memberjunction/ng-ui-components@5.47.0
- @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- @memberjunction/ng-code-editor@5.46.0
- @memberjunction/ng-markdown@5.46.0
- @memberjunction/ng-ui-components@5.46.0
- @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ng-code-editor@5.45.1
- @memberjunction/ng-markdown@5.45.1
- @memberjunction/ng-ui-components@5.45.1
- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [13716e4]
- Updated dependencies [c1f2d3d]
  - @memberjunction/ng-ui-components@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/ng-code-editor@5.45.0
  - @memberjunction/ng-markdown@5.45.0

## 5.44.0

### Patch Changes

- 0476455: Migrate inline empty-state placeholders to the canonical `<mj-empty-state>` component across Explorer and Generic Angular packages (UI-consistency objective O4), wiring the component into the packages that needed it (and adding `@memberjunction/ng-ui-components` as a dependency where missing). Also fixes reset-filter CTA correctness in three picker dialogs (sub-agent selector, add-action, action gallery) where the handler cleared only a subset of the active filter dimensions, and refines the UI adoption measurement script with a transparent three-tier empty-state count (raw widened → non-placeholder false-positives → wrappers-around-migrated → genuine).
- Updated dependencies [5396d90]
- Updated dependencies [f8be8a0]
- Updated dependencies [1e5e449]
- Updated dependencies [0476455]
  - @memberjunction/global@5.44.0
  - @memberjunction/ng-ui-components@5.44.0
  - @memberjunction/ng-code-editor@5.44.0
  - @memberjunction/ng-markdown@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [9f6aa87]
  - @memberjunction/global@5.43.0
  - @memberjunction/ng-code-editor@5.43.0
  - @memberjunction/ng-markdown@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [0fa3cbc]
  - @memberjunction/global@5.42.0
  - @memberjunction/ng-code-editor@5.42.0
  - @memberjunction/ng-markdown@5.42.0

## 5.41.0

### Minor Changes

- cd6c5f0: Realtime AI Agents wave 3: consolidated v5.41 migration (sessions, channels, co-agent schema) with the AIAgentCoAgent affinity registry replacing AIAgentPairedAgent — typed relationship vocabulary (CoAgent implemented; Peer/Delegate/Fallback/Reviewer/Observer reserved), type-level co-agent defaults as junction rows (removing the only FK cycle in core MJ), and the full code sweep (engine cache, resolver resolution chain, server-side invariants, client pairing reads, regenerated manifests). Realtime UX: progressive-disclosure voice console with persisted captions preference, user-owned composer and tabs toggles, audio-reactive visuals; whiteboard pages/multi-select and review-persistence fixes. Gemini Live triggering turns ride realtime text so widget clicks/typed input/narration speak immediately on native-audio models. CodeGen: single-winner IsNameField enforcement with eligibility guardrail fixes, SCC-based cycle diagnostics, and clean-database bootstrap robustness (conditional engine registry datasets).

### Patch Changes

- 8c8b658: Realtime UX wave 2 — the progressive-disclosure console (pure-audio-first overlay with the breathing hero orb, disclosure levels 0–4 ratcheted per-user via UserInfoEngine, gear density escape hatch, unified app-bar, fused composer dock; content never flips the console open — the one auto-reveal is a channel's first agent activity, finished artifacts arrive as glowing unfocused tabs, Activity tab pinned last); audio-reactive call visuals (BaseRealtimeClient GetAudioActivity capability — per-direction RMS + 9-bin spectrum metered on all four drivers via a shared RealtimePcmPlayback master-gain tap / WebRTC stream analysers — driving the hero + app-bar orbs and a true-spectrum EQ through a zero-CD rAF loop, with turn-state fallback). Whiteboard: OneNote-style PAGES (v2 JSON with tolerant v1 migration, AddPage/SwitchPage/RenamePage agent tools, page strip with inline rename + right-click Rename/Delete/New-page context menus, agent-authored page garnish), multi-select (marquee, shift-click, single-undo group drag/delete), hold-to-zoom, multi-page HTML/SVG export, shared active-page note on all item tools, UUIDsEqual compliance. ElevenLabs: tool-schema sanitizer (non-string enums + leaf descriptions, fingerprint-stable) and the absorbed-tool-result voice nudge. Conversations: shared auto-naming helper + race-free realtime naming lifecycle on SessionStarted$, slide-panel splitter rework, angular-split dependency removed. Plus integration-test script groundwork (server/client/runquery cache suites) and cache-layer fixes carried on this branch.
- 15b743b: Real-Time AI Agents — Sessions, Channels & the Realtime Model (plans/ai-agent-sessions.md). Adds the AIAgentSession/AIAgentChannel/AIAgentSessionChannel schema (+ AgentSessionID on AIAgentRun/ConversationDetail, CloseReason on AIAgentSession); the BaseRealtimeModel server primitive with OpenAIRealtime + GeminiRealtime drivers (server-bridged StartSession and client-direct ephemeral-token CreateClientSession, optional SendContextNote/RequestSpokenUpdate interim updates); the new @memberjunction/ai-realtime-client package with the BaseRealtimeClient browser abstraction + OpenAI/Gemini client drivers resolved via ClassFactory by provider key; the Realtime agent type + Voice Co-Agent with RealtimeSessionRunner/RealtimeToolBroker, AgentMemoryContextBuilder extraction, server session lifecycle (SessionManager, SessionJanitor, start/close/heartbeat + client-direct resolvers with delegated-run progress streaming, AwaitingFeedback resume, co-agent observability runs, user-selectable realtime model); the full-panel realtime voice call UX in ng-conversations (phone trigger + agent/model picker, banner/thread/activity rail, delegation working/result cards with provenance, ephemeral paced first-person progress narration driven by DB prompt templates, in-call text composer); Realtime Voice admin (AI Analytics dashboard sections, session/channel custom forms, agent Runs|Sessions execution history); and Query Builder/Strategist reliability fixes (entity catalog in prompt, Get Entity Details sample caps + semantic fallback, plan formatting). Also: the standalone @memberjunction/ng-whiteboard package (collaborative board with agent tool API, sandboxed interactive widgets + input bridge, markdown panels, exports, cancelable before/after events); ElevenLabs Agents + AssemblyAI Voice Agent realtime provider pairs (4-provider matrix, zero contract changes); session review mode with multi-leg resume carryover (timeline dividers, artifact junction closure, prior-transcript model hydration); delegation cancel channel; usage telemetry relay; Realtime Co-Agent rename with run-step/prompt-run observability.
- 1568bae: Realtime ledger completion + two field bugs. SERVER CHANNEL PLUGIN HALF: `ServerPluginClass` is now consumed — `BaseRealtimeChannelServer` lifecycle contract in @memberjunction/ai, `RealtimeChannelServerHost` (ClassFactory resolution mirroring the client half, per-session instances, failure-isolated hooks, post-close dispose linger) in ai-agents with a `WhiteboardChannelServer` reference impl that validates/canonicalizes landed board saves, wired through SessionManager create/close and the channel-state save path. TRANSCRIPT CORRECTIONS END-TO-END: `RealtimeClientTranscript.ReplacesPrevious` (stamped by the ElevenLabs driver on `agent_response_correction`) replaces the caption in place and `RelayRealtimeTranscript(replacesPrevious)` updates the persisted turn instead of appending. ASSEMBLYAI RESUME WINDOW: one-shot `session.resume` reattach on unexpected socket drop (mic/playout survive; failed/second drop falls through to the old fatal path). WHITEBOARD: widget srcdoc rebuilt per mount via a view-scoped pure pipe — SVG charts survive page switches/lazy remounts, and mounted widgets no longer reload on unrelated journal ops (the old journal-invalidated identity cache was both stale on remount and over-eager on 'replace'). CONVERSATIONS: surface-panel (re)creation lands on the marquee channel tab (the whiteboard) instead of the Activity rail, the agent's first stroke reveals synchronously, and session review now merges channel states across ALL chain legs (newest leg with a saved board wins) so resumed sessions never hide an earlier leg's drawing. Plus Per-Minute/Per-Hour AI model price unit types seeded via metadata.
  - @memberjunction/ng-code-editor@5.41.0
  - @memberjunction/ng-markdown@5.41.0
  - @memberjunction/global@5.41.0
