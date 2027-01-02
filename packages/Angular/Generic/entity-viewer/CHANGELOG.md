# @memberjunction/ng-entity-viewer

## 6.3.0-edge.9

### Minor Changes

- b09fde2: Declared (virtual) columns: an entity's `Configuration.AdditionalSchemaInfo` (or `additionalSchemaInfo.json`) can declare columns CodeGen calculates in the base view or adds to the table, and settings for existing fields.
  - Eleven junction and action entities gain a `RecordName` name field, and four entities gain an `EntityAction` name column.
  - A name field someone pinned by hand stays the name, also when an upgrade adds a declared one; CodeGen warns about it.
  - A declared column is hidden from users who may not read what it is built from, and from everyone when it reads a server-only field, or an encrypted field the API may not decrypt.
  - CodeGen applies and retracts value lists, and materializes base views, only for entities in the schemas it manages.
  - A comment that quotes a hidden declared column or is anchored to one is hidden from the same users, and a comment is refused when the server cannot read the record to check it.
  - `spDeleteUnneededEntityFields` keeps the field of every declared column until CodeGen has finished removing the column.
  - Only a metadata push may set `Entity.Configuration.AdditionalSchemaInfo`, and only CodeGen may set `EntityField.Configuration.DeclaredColumn`.
  - `GetEntityRecordNames` makes one query per entity batch and reports a failed lookup separately from "no name".
  - `baseViewExcludedFields` no longer leaves out other computed columns.
  - On PostgreSQL, user search covers a declared text column that is marked searchable, although its field has no recorded length.
  - On PostgreSQL, rewriting a base view keeps the grants and the comment a database administrator gave it.
  - Sort, date and total pickers in views no longer offer fields hidden from the user.

### Patch Changes

- fdd066b: Sign-in, authorization and server default updates:
  - One shared rule for how the built-in system and anonymous users are handled on every sign-in path: MJServer, the MCP server, the A2A server and API keys.
  - API key and magic-link invite records are created and changed through the server's own services.
  - New `userHandling.requireVerifiedEmail` setting. It is on in the config a new install starts from, the server logs a warning at startup when it is off, and `guides/AUTH_PROVIDER_VERIFIED_EMAIL_SETUP.md` covers provider setup.
  - Consistent authorization checks across a set of GraphQL resolvers and remote operations.
  - Read limits: `MaxViewRows` defaults to 100,000, `MaxQueryRows` (10,000) applies to ad-hoc SQL, `0` turns a row limit off (the byte limit still applies), and errors name the limit that applied.
  - Rate limiting is on by default, with a per-IP limit and a per-user GraphQL limit applied after sign-in. `rateLimiting.trustProxy` sets Express's `trust proxy` for deployments behind a load balancer.
  - `StrictBoolean()` in `@memberjunction/config` replaces `z.coerce.boolean()` in config schemas.
  - New package `@memberjunction/nunjucks-sandbox`, used by every package that renders Nunjucks templates. `@memberjunction/templates` keeps its existing exports.

  Upgrade notes:
  - The user named in `scheduledJobs.systemUserEmail` is the system user. It can't sign in with a token or use an API key. If an install set a real person's address there, change it to a dedicated address.
  - Config booleans accept `true`/`false`, `1`/`0`, `yes`/`no`, `y`/`n` and `on`/`off`, in any case. Any other value stops the server at startup with a message naming the setting. `ENABLE_INTROSPECTION=1` or `ENABLE_INTROSPECTION=TRUE` now turns introspection on; before, only the exact value `true` did.
  - Rate limiting is on by default. Behind a load balancer or proxy, set `rateLimiting.trustProxy` so each client gets its own allowance.
  - Prompt run options that change how a prompt runs (system prompt, model or configuration overrides, response format, validation and logging options) need Update permission on `MJ: AI Prompts`.

- Updated dependencies [86b37a2]
- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [0f4c647]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [a043941]
- Updated dependencies [ca5e5af]
- Updated dependencies [b744825]
- Updated dependencies [e4faf5f]
- Updated dependencies [5db905b]
- Updated dependencies [68dde59]
- Updated dependencies [49c0e2c]
- Updated dependencies [4213d60]
- Updated dependencies [79e78ad]
- Updated dependencies [bb702c3]
- Updated dependencies [5c4b582]
- Updated dependencies [f60591d]
- Updated dependencies [e2e3f20]
- Updated dependencies [f343fae]
- Updated dependencies [0fc1764]
- Updated dependencies [9dac291]
- Updated dependencies [489bca4]
- Updated dependencies [89077b6]
- Updated dependencies [d2c28ec]
- Updated dependencies [6d352bd]
- Updated dependencies [08f9c75]
- Updated dependencies [8cb6ecf]
- Updated dependencies [d9f9681]
- Updated dependencies [024dae9]
- Updated dependencies [ff885d9]
- Updated dependencies [ff750f8]
- Updated dependencies [b1ad22f]
- Updated dependencies [fdd066b]
- Updated dependencies [bf182b1]
- Updated dependencies [14c53f6]
- Updated dependencies [a5054b0]
- Updated dependencies [c9e096d]
  - @memberjunction/communication-types@6.3.0-edge.9
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/ng-filter-builder@6.3.0-edge.9
  - @memberjunction/actions-base@6.3.0-edge.9
  - @memberjunction/export-engine@6.3.0-edge.9
  - @memberjunction/ng-data-viewer@6.3.0-edge.9
  - @memberjunction/viewing-core@6.3.0-edge.9
  - @memberjunction/display-core@6.3.0-edge.9
  - @memberjunction/ng-record-changes@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/excel-addin@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-shared-generic@6.3.0-edge.9
  - @memberjunction/ng-base-types@6.3.0-edge.9
  - @memberjunction/ng-code-editor@6.3.0-edge.9
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.9
  - @memberjunction/ng-list-management@6.3.0-edge.9
  - @memberjunction/ng-map-view@6.3.0-edge.9
  - @memberjunction/ng-notifications@6.3.0-edge.9
  - @memberjunction/ng-record-merge@6.3.0-edge.9
  - @memberjunction/ng-resource-permissions@6.3.0-edge.9
  - @memberjunction/ng-export-service@6.3.0-edge.9
  - @memberjunction/ng-card-gallery@6.3.0-edge.9
  - @memberjunction/ng-charts@6.3.0-edge.9
  - @memberjunction/ng-gantt@6.3.0-edge.9
  - @memberjunction/ng-kanban@6.3.0-edge.9
  - @memberjunction/ng-pagination@6.3.0-edge.9
  - @memberjunction/ng-timeline@6.3.0-edge.9
  - @memberjunction/ng-word-cloud@6.3.0-edge.9
  - @memberjunction/ui-primitives-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- 407583d: Fix real defects surfaced by the AN-DEV-100 unified certification suite:
  - **SQL Server CodeGen & Sensitive Entity Grants (`IT229.WS4`):** Filter `CanRead === false` and `IsDeny` roles in `SQLServerCodeGenProvider.GenerateViewPermissionsForTarget` and `generateCRUDPermissions`, align `Developer`/`Integration` `EntityPermission` metadata and SQL grants for `MJ: AI Agent Suggestions`, `MJ: AI Agent User Policies`, `MJ: AI Agent User Policy Communication Channels`, and `MJ: Communication Subscriptions`, and ship matching SQL Server + PostgreSQL migrations.
  - **AfterKey Client-Safe Refusal (`IT25.V11`):** Mark `AfterKeyNotSupportedError` with `MarkClientSafeRefusal` and honor `IsClientSafeRefusal` in `ClientSafeViewFailure` so composite-PK keyset pagination refusals surface clearly without leaking raw SQL.
  - **Computer Use Replay Entry URL (`REG-MJ-0194`–`REG-MJ-0225`):** Allow `EntryUrlMatches` to accept a non-auth strict app-root path ancestor (e.g., `/app/rubrics` for `/app/rubrics/Catalog`) when the step names its target element (role + name), while preserving sibling-route and auth-detour rejection.
  - **Entity Viewer Unit Test (`@memberjunction/ng-entity-viewer`):** Replace `all.push(...level)` spread in `aggregate-expression.test.ts` with iterative pushes to avoid call-stack overflow on Node 24.
  - Also reconciles legacy `cdp_UI` SQL grants on system-only `MJ: Communication Subscriptions` (whose `UI` EntityPermission is already all-false in `.cos-waves4-5-entity-permissions.json`).

- 6f6c2ac: Upgrade Bulk Edit Studio UX across L0/L1/L2 and Server: grouped per-record Dry-Run Preview cards with human-readable display names and git-short-SHA primary-key fallback pills (`FormatRecordKeyDisplay`), bounded preview sampling (`PreviewLimit`, default 50, clamped 1..200) while signing `PreviewToken` over the full target record set, searchable type-ahead field combobox, fixed `MJ: Record Processes` template saving (`ScopeType = 'Filter'`) with inline status/error feedback and searchable `Load Template` popover, and hardened `BulkEdit.SuggestRules` formula-rule normalization and prompt schema examples.
- e778978: Add the Bulk Operations & Grid Bulk Edit Studio upgrade: AST-safe formula date/string/math/null helpers in `SafeTransformAstEvaluator`, full FLS & provider-scoped lookup hardening in `EntityFieldRules`, zero-migration `Bulk Edit` authorization hierarchy (`metadata/authorizations/.bulk-edit.json`) enforced across `Entity.BulkUpdateField`, `RecordProcess.RunNow`, and new RO-3 operations `Entity.BulkExecuteFieldRules` (dry-run preview with signed confirmation token + audited `MJ: Process Runs` apply) and `BulkEdit.SuggestRules` ("Just Ask for Bulk Edit" AI drafting with server-side AST/FLS validation), plus the shared L0/L1/L2/L1R/Angular Bulk Edit Studio drawer across `@memberjunction/display-core`, `@memberjunction/display-react`, `@memberjunction/viewing-core`, and `@memberjunction/ng-entity-viewer`.
- 66dc9a0: Add Entity-Bound Record Dashboards (`BoundEntityName` with single and composite `CompositeKey` PK binding, top-level Dashboards gallery and Home filtering with a dedicated "Record dashboards" filter, generic Entity Record Picker when opened directly, and `?recordKey=` query-param round-trip), Grid Row Expansion `kind: 'dashboard'` via a zero-circular-dependency Angular DI/ClassFactory bridge with direct PK and outbound FK discovery and cycle protection, and three shipped MJ Core entity-bound mini-dashboards (`AI Agent 360`, `Entity Architecture 360`, and `User Activity 360`).
- 326b44a: Holistic security, formatting, lift-and-shift parity, and L0–L5 layering hardening across display, viewing, forms, entity/query viewers, and standards checks.
  - Removed unused pre-release `DrilldownTabsPaneComponent` (`@memberjunction/ng-entity-viewer`) and `LegacyViewRendererBridge` (`@memberjunction/ng-data-viewer`).

- 41dd067: Implement true L0 -> L1 -> thin L1A (Angular) & L1R (React) containment across all 14 display widgets and eliminate L3 split-brain:
  - Lift all 14 production L1 controllers in `@memberjunction/display-core/dom` (real MIT `ag-grid-community` with full-width master-detail rows, `d3` Charts/Graph/Hierarchy `<foreignObject>` cards/Cluster Scatter, `leaflet` OpenStreetMap Map, Pure MJ Gantt, plus lifted `origin/next` Pivot/Cards/Calendar/Timeline/Kanban/TreeView/WordCloud) backed by one shared `--mj-*` token stylesheet (`@memberjunction/display-core/display-widgets.css`).
  - Convert all 15 React `L1R` components (`@memberjunction/display-react`) and all 14 Angular `L1A` packages (`ng-*`) into pure containment shells over `@memberjunction/display-core/dom` with portal / `EmbeddedViewRef` slot projection and synchronous `MJCancellableEventArgs` bridging.
  - Unify `<mj-entity-viewer>` (`DataViewerMode = "always"`, deleting 9 duplicate legacy view renderers) and `<mj-query-viewer>` (removing the hardcoded Grid bypass) onto the exact same `<mj-data-viewer> -> L1A -> L1 -> L0` path; delegate `<mj-tree>` to `<mj-tree-view>`; deduplicate all 5 remaining `viewing-core` engines onto `@memberjunction/display-core`.

### Patch Changes

- 49c01cc: Fix async state transition and concurrency races across Explorer shell, tab container, component cache, server connectivity, entity viewer and grid pagination/kanban/auto-save, document collaboration sessions, slide deck version checkpoints, workspace layout journaling, org-governed application loading, form coordinators and foreign-key fields, and whiteboard widget reload and scene delta tracking (along with DesktopApp and MobileApp Explorer hook state race fixes).
- 37c534b: Fix Computer Use Tier-3-to-Tier-1 replay recording and playback parity, normalize numeric provider error codes, add Computer Use runtime model/effort overrides, fix `NoConsoleErrorsOracle` warning handling, and resolve MJ Explorer production bugs surfaced by full regression testing (Work Queue resource registration and root DI provider, `BaseFormComponent` minified lazy loading, CSV `Tags` parsing on `MJ: Tests`, chart legend drill-down on inferred categories, L2A Data Explorer grid Export button visibility, L2A Add-to-List bare primary key IDs, Data Explorer new-record owning-tab routing, and GraphQL syntax support in `<mj-code-editor>`).
- e1a17be: Implement WCAG 2.1 AA Display Widget Accessibility Criteria across the L0–L5 display layer (singleton document-scoped live-region announcer, unified roving tabindex, CancelReason announcements, focus survival, forced-colors / reduced-motion / 320px reflow / 44px touch targets CSS, accessible View-as-table & keyboard-action parity across all 13 display widgets + tree, L1A/L1R/L2/L3 host parity, canonical WIDGET_KEYBOARD_MAP docs, and axe-core + Playwright automated accessibility suites).
- 0eed551: Give Docs and Sheets more space in narrow Library drawers with a compact artifact header and collapsible panels. Keep document artwork visible during editing, align reading statistics, and improve chart, accounting and live data displays.

  Warn when frozen charts or pivots lack the rows or fields needed for complete totals. Preserve frozen tables on failed refresh, compare hidden record identities, and clear stale drift and refresh indicators. Keep Docs widgets stable during editing and preserve Markdown directives after inline code.

- 9ba09c1: Apply User View GridState `columnSettings[].format.conditionalRules` in `EntityDataGridComponent` when building column definitions, evaluating rules in order (first match wins) with safe CSS color validation and recycled-cell style clearing (#6345).
- f32ebe9: Expose the server's active database platform via `CurrentDatabasePlatform` (batched into `CurrentUserAndRoles`), store and report it from `GraphQLDataProvider.PlatformKey` (inherited by `AngularGraphQLDataProvider`), and resolve per-platform `PlatformSQL` `OrderBy` objects (`{ default, postgresql, sqlserver }`) in `EntityDataGridComponent` using `ResolvePlatformKey` instead of always returning `default`. Also update the stale `plainSQL` comment in `form-panel-host-props.builder.ts`. (#5813)
- 61532b0: Fix TypeScript strict type errors in unit/DOM test files exposed by `test:types` after #8233 (`BulkFieldEditResult`, `IMetadataProvider` run-view narrowing, `EntityFieldInfo` partial fixture typing, `GridDashboardDetailCatalogResult` mock typing, `DashboardNavRequestEvent` / `OpenDashboardNavRequest`, `FormChromeSpec.RelatedRoles`, and `BuildLibraryRailSections` `record` count), and restore the `legend-select-btn` compatibility class on cluster scatter legend buttons dropped during merge conflict resolution.
- 0ceb39d: Add permission-aware hybrid semantic + keyword discovery helper and reusable `<mj-view-query-picker>` L3A component filtering User Views via `ResourcePermissionEngine` (`MJ: Resource Permissions`, `ResourceType = 'User Views'`) + owner + `IsShared` + entity `Read` permission and Queries via `Status === 'Approved'` + `UserHasRunPermissions`, merged with reciprocal-rank fusion (RRF). Wire into dashboard viewer config panels and add-panel dialog, Docs/Sheets/Slides universal embed picker, Data Explorer Views Library, and Query Browser with WCAG 2.1 AA combobox/listbox navigation and restricted-user test coverage.
- 0aa0fa3: Replace `dhtmlx-gantt` (`GPL-2.0`) completely with a 100% MJ-owned pure L0/L1A `<mj-gantt-chart>` component powered by `@memberjunction/display-core`. Adds virtualized split-pane WBS treegrid, deterministic CPM critical path highlighting, summary brackets, diamond milestones, baselines with variance badges, `FS`/`SS`/`FF`/`SF` Bezier dependency arrows, Today marker, working calendar shading, resource load / over-allocation strip, cancelable `MJCancellableEventArgs` lifecycle events, full keyboard editing equivalents, ARIA treegrid + screen-reader schedule table alternative, SVG/PNG/CSV/JSON export, and semantic `--mj-*` design tokens. Migrates `@memberjunction/ng-tasks` to `<mj-gantt-chart>` and drops `dhtmlx-gantt` from `MJExplorer` and `ng-explorer-app`.
- 7c557f6: `mj-entity-data-grid` now honors the host's column options: `formatter`, `cellClass`, `cellStyle`, `headerClass`, `align`, `headerAlign`, `cellTemplate`, `headerTemplate` and `type` + `format`, and keeps them when a saved grid state rebuilds the columns. A declared column type replaces the field-name currency guess. `mj-explorer-entity-data-grid` gains `Columns` and `GridState` inputs.
- 2f74bd6: The entity data grid takes only user sorts (AG Grid's own `sortChanged` events no longer re-sort or save the layout), keeps a view's sort key that has no rendered column, and keeps a view's custom column headers when a resize or sort saves the state. The view workspace highlights a view passed through `SelectedView`, and saving a shared view from the config panel shows the shared-view warning.
- a7c4ce5: `mj-entity-data-grid` gains an opt-in Filter button (`ShowFilterButton`, off by default) with a filter builder over the entity's fields, a `UserFilter` input and `UserFilterChange` output, and removable chips for the active filter. The user's filter is combined with the host's `ExtraFilter` as `(host) AND (user)` for rows, totals and the Excel source, never replacing it. `mj-explorer-entity-data-grid` forwards the three. The view config panel and the grid share `BuildFilterFields`. `ng-ui-components` now exports `MJAppliedFiltersComponent`.
- 52f4165: Fix multi-row Bulk Edit selection clobbering, add explicit grid Select mode (checkboxes hidden at rest with `allowMultiSelect` prop), preserve page position on bulk mutations via `RefreshInPlace()`, and add server-side `Entity.BulkUpdateField` Remote Operation with graceful `TransactionGroup` fallback.
- 907d321: Disable AG Grid per-column client-side filters by default (with opt-in `showColumnFilters`), add declarative L0-L3 expandable Master-Detail rows with dynamic ResizeObserver auto-height, UUID cycle-safe recursive nesting, Grid Property Sheet smart presets and `UserInfoEngine` first-time discovery, and add the DEV-only runtime visual L0-L5 Layer X-Ray overlay (`?mjLayerXRay=1` / `Ctrl+Shift+L`).
- 926bf36: Refactor `<mj-query-viewer>` and `<mj-entity-viewer>` as L3A source-bound wrappers over `<mj-data-viewer>` with `SavedQueryDataSource` and `EntityViewDataSource`, persisting canonical `IDisplayConfiguration` to `DisplayState` and `ViewTypeID` (leaving `MJ: Queries.Configuration` untouched), and wire multi-provider-safe `Provider` and `ViewTypeID` threading across Query Browser, `SingleQueryComponent`, `QueryResource`, Chat `DataArtifactViewer`, and Dashboard parts.
- d3afc3d: S16 UX L0–L5 final QA polish, accessibility fixes, and regression test coverage:
  - **`@memberjunction/display-react`:** Rendered viewport-derived `GanttChart` time-axis header ticks (keeping month+day labels for short Fit All ranges via `includeYear = stepDays >= 60` so labels remain unique), added `role="row"`/`role="gridcell"` semantics in `CalendarDisplay` and `GanttChart`, suppressed Cartesian axis rails on pie/donut `ChartDisplay`, improved WCAG 2.1 AA semantics/truncation across display widgets, and added corresponding unit tests.
  - **`@memberjunction/display-core`:** Updated semantic contrast tokens in `display-tokens.css`.
  - **`@memberjunction/ng-gantt`:** Widened default grid/owner columns, added label halos, moved the `TODAY` indicator behind bars/labels, and improved treegrid semantics and contrast.
  - **`@memberjunction/ng-entity-viewer` & `@memberjunction/ng-query-viewer`:** Hardened async reload/save guards, error handling, SQL escaping, and added DOM regression tests (`F-8a`–`F-8e`).
  - **`@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`, `@memberjunction/server-bootstrap`:** Updated generated `mj-class-registrations.ts` manifests.

- 6677273: Extract pure zero-MJ L1A Angular display widgets (`ng-map`, `ng-cluster-scatter`, `ng-timeline`, `ng-tree-view`, `ng-hierarchy-canvas`) with canonical `MJCancellableEventArgs` events, strict PascalCase APIs, zero `any`, `TemplateRef` slots, and WCAG 2.1 AA keyboard and screen-reader table accessibility. Refactor `ng-map-view`, `ng-clustering`, and `ng-hierarchy-tree` into thin L2A wrappers, and upgrade all 15 hierarchy form panels in `core-entity-forms` with persisted orientation and zoom support.
- 617a495: Upgrade Grid Master-Detail row expansion to support 4-channel inbound FK discovery (1:N regardless of `DisplayInForm`, multi-FK OR groups, M:N `joinView` subqueries, and polymorphic `EntityIDFieldName` links), any accessible saved `MJ: User View` across all 13 built-in display modalities (plus `inherit`), and any registered Form Contribution (`BaseFormPanel` or metadata `MJ: Entity Form Contributions`) via a decoupled `BaseFormDetailContributionDriver` with frameless `EmbeddedInDetailRow` rendering and zero circular dependencies.
- 311ef47: Add full View <-> Query interoperability (Phases 1 & 2, zero-migration):
  - **L0 (`@memberjunction/display-core`)**: Added `GridDetailRelatedQueryPanelConfig`, `GridDetailRowFilterBinding`, `GridDetailEntityAnchorConfig`, and `drilldownTarget` across all 8 non-Grid modalities; implemented sort-invariant FNV-1a row identity keys (`qk:<hash>`) for non-unique/aggregated query datasets in `MJGridController`; generalized master-detail cycle guards to 3-segment `TargetKind::TargetId::BindingFingerprint`; added `TryBuildRowFilterBindingsClause` (SQL Server, PostgreSQL, ANSI, `IS NULL`, half-open `date-bucket` intervals) and regenerated catalog/AI declarations.
  - **L2 (`@memberjunction/viewing-core`)**: Added `AnalyzeDatasetGrain`, `DiscoverDrilldownTargets` (ranked Views, permission-filtered Queries with Approved default + `UserInfoEngine` opt-in `MJ.Drilldown.IncludeNonApprovedQueries`, and Form Contributions), `ResolveAccessibleQueryDetailConfig`, `CompileQueryBindings` (`row-field`, `parent-param`, `static`, transforms, `IsServerSet` refusal, FLS enforcement), and `CompileViewFilterBindings` (dual-dialect `PlatformSQL`).
  - **L2A/L3A & Explorer (`ng-data-viewer`, `ng-query-viewer`, `ng-entity-viewer`, `ng-explorer-core`, `ng-dashboards`)**: Extended `GridRowDetailComposerComponent` and `MJDataViewerComponent` for `related-query` panels, `ParentQueryParameters` pass-through, `filterBindings`, `entityAnchor` on form contributions/record overviews, target-bound Chart/Pivot/Map drilldown tabs with unconfigured aggregated-query CTA, and `DrilldownNavigateRequested` full-tab navigation; introduced the shared schema-driven `<mj-master-detail-prop-sheet>` in `@memberjunction/ng-data-viewer` consumed by both `<mj-entity-viewer>` and `<mj-query-viewer>`.

- Updated dependencies [d0ba4d4]
- Updated dependencies [52a53a7]
- Updated dependencies [407583d]
- Updated dependencies [5f43cc0]
- Updated dependencies [4839ce4]
- Updated dependencies [1b361b0]
- Updated dependencies [29a9a26]
- Updated dependencies [d4e0d79]
- Updated dependencies [6f6c2ac]
- Updated dependencies [e778978]
- Updated dependencies [3aa674d]
- Updated dependencies [e40c625]
- Updated dependencies [077e75d]
- Updated dependencies [c4d326f]
- Updated dependencies [37c534b]
- Updated dependencies [7ac5bb1]
- Updated dependencies [2ede1b6]
- Updated dependencies [40bc8ae]
- Updated dependencies [e1a17be]
- Updated dependencies [2d639a2]
- Updated dependencies [0eed551]
- Updated dependencies [71c6988]
- Updated dependencies [66dc9a0]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [2d92085]
- Updated dependencies [23f4e2e]
- Updated dependencies [0e8dbd5]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [61532b0]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [e8b98e6]
- Updated dependencies [2da739a]
- Updated dependencies [93dde1b]
- Updated dependencies [4af179c]
- Updated dependencies [0e177fd]
- Updated dependencies [eb48f51]
- Updated dependencies [5b4b46c]
- Updated dependencies [3a6128e]
- Updated dependencies [c31fdd7]
- Updated dependencies [85a5a81]
- Updated dependencies [424f1c8]
- Updated dependencies [71607a5]
- Updated dependencies [c14f0dd]
- Updated dependencies [302ac42]
- Updated dependencies [45b5871]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [9be51bb]
- Updated dependencies [cd5a96a]
- Updated dependencies [cab949c]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [0aa0fa3]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [a7c4ce5]
- Updated dependencies [9400d64]
- Updated dependencies [6687772]
- Updated dependencies [c0e888f]
- Updated dependencies [02ec209]
- Updated dependencies [9b5b044]
- Updated dependencies [05c4a9f]
- Updated dependencies [a9aeb09]
- Updated dependencies [52f4165]
- Updated dependencies [be9072d]
- Updated dependencies [41dd067]
- Updated dependencies [907d321]
- Updated dependencies [e0b6b7c]
- Updated dependencies [926bf36]
- Updated dependencies [86708c2]
- Updated dependencies [d3afc3d]
- Updated dependencies [5501625]
- Updated dependencies [6677273]
- Updated dependencies [f2820f0]
- Updated dependencies [7d98275]
- Updated dependencies [6af2e3c]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [c9d6d34]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ng-base-types@6.3.0-edge.8
  - @memberjunction/display-core@6.3.0-edge.8
  - @memberjunction/viewing-core@6.3.0-edge.8
  - @memberjunction/ng-charts@6.3.0-edge.8
  - @memberjunction/ng-data-viewer@6.3.0-edge.8
  - @memberjunction/ng-code-editor@6.3.0-edge.8
  - @memberjunction/ng-card-gallery@6.3.0-edge.8
  - @memberjunction/ng-gantt@6.3.0-edge.8
  - @memberjunction/ng-kanban@6.3.0-edge.8
  - @memberjunction/ng-timeline@6.3.0-edge.8
  - @memberjunction/ng-word-cloud@6.3.0-edge.8
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
  - @memberjunction/export-engine@6.3.0-edge.8
  - @memberjunction/communication-types@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/actions-base@6.3.0-edge.8
  - @memberjunction/ng-shared-generic@6.3.0-edge.8
  - @memberjunction/ng-list-management@6.3.0-edge.8
  - @memberjunction/ng-map-view@6.3.0-edge.8
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.8
  - @memberjunction/ng-export-service@6.3.0-edge.8
  - @memberjunction/ng-notifications@6.3.0-edge.8
  - @memberjunction/ng-record-changes@6.3.0-edge.8
  - @memberjunction/ng-record-merge@6.3.0-edge.8
  - @memberjunction/ng-resource-permissions@6.3.0-edge.8
  - @memberjunction/ng-pagination@6.3.0-edge.8
  - @memberjunction/ng-filter-builder@6.3.0-edge.8
  - @memberjunction/excel-addin@6.3.0-edge.8

## 6.3.0-edge.7

### Patch Changes

- 735d927: Polish MJExplorer responsive mobile/tablet UX and PWA support while preserving the full responsive Explorer shell (ADR-7):
  - Add PWA web app manifest, neutral MemberJunction 192px/512px PNG icons, `viewport-fit=cover`, `theme-color`, and `env(safe-area-inset-*)` spacing across shell header, mobile drawer, app launcher, filter sheet, login theme toggle, and chat overlay.
  - Raise mobile (`<= 768px`) header and login interactive touch targets to `>= 44×44px` with zero horizontal overflow.
  - Fix search input border overflow on narrow phone viewports (`<= 430px`), fix raw lowercase route slug display in Data Explorer headers, add safe-area FAB clearance to prevent corner-badge overlap, and unify inconsistent `700px` breakpoints to `768px`.
  - Default `ng-entity-viewer` to Card view on phone viewports (`<= 768px`) when no view mode was explicitly chosen while preserving explicit user switches back to Grid view, and add responsive `@media (max-width: 768px)` rules across remaining Explorer dashboards using MJ semantic design tokens.
  - Resolve the `<mj-card>` selector collision between `@memberjunction/ng-ui-components` and `@memberjunction/ui-primitives-core` by renaming the expandable grid card selector to `<mj-grid-card>`, delegating base surface/ARIA state to `ComputeCardProps`, and removing the `:has(> .mj-card)` CSS hack.
- cb4a668: Distinguish permission/authorization refusals from transient server errors in `EntityDataGridComponent` (#7571): show an "Access denied" empty state with a lock icon, `warning` variant, a clear permission message, and no Retry button while preserving the raw error detail. Also hide `DisplayInForm` related-entity sections in `MjRecordFormContainerComponent` when the current user lacks `CanRead` permission on the related entity.
- 7b1a4d9: Keep the Data Explorer next-page control clear of the floating chat bubble, and trim two duplicated graphs out of the mobile Hermes bundle.

  `mj-pagination` reads `--mj-pagination-padding-right`, which defaults to `--mj-space-3`, so grids and modals that do not set it stay compact. Data Explorer sets the variable on the entity canvas: the desktop inset is the bubble's right margin plus its diameter plus a small gap, and only while the record drawer is closed (the drawer already covers that corner). At 768px and below the split pane stacks, so the smaller phone bubble's inset applies whether or not the drawer is open. The sticky grid totals bar uses the same variable. The pager wraps instead of clipping when the inset and the controls no longer fit on one line.

  The iOS Hermes entry already includes the ADR-3 entity trim. Two further cuts stay on the existing diet: `rxjs` and `rxjs/operators` both resolve to the esm5 entry (the cjs operator graph was a second copy of the same Observable), and `@memberjunction/viewing-core` modules that MobileApp does not call — pulled in only by the package barrel's `export *` — resolve to an empty ESM module. `FieldFormatterCore`, `ViewerQueryPlanner`, and the two modules they import stay intact. The package specifier itself is not stubbed.

- Updated dependencies [ca889af]
- Updated dependencies [26782a4]
- Updated dependencies [567e89a]
- Updated dependencies [a9792ef]
- Updated dependencies [1670552]
- Updated dependencies [602d647]
- Updated dependencies [64cfd03]
- Updated dependencies [4d21f51]
- Updated dependencies [e6e8007]
- Updated dependencies [fa8f4e4]
- Updated dependencies [22fe5de]
- Updated dependencies [ab2d896]
- Updated dependencies [1e799b1]
- Updated dependencies [80eec02]
- Updated dependencies [735d927]
- Updated dependencies [931edf2]
- Updated dependencies [b9e6492]
- Updated dependencies [8edf32e]
- Updated dependencies [f7ef7ab]
- Updated dependencies [f598ef7]
- Updated dependencies [99824b9]
- Updated dependencies [1056b62]
- Updated dependencies [e75317f]
- Updated dependencies [44f9588]
- Updated dependencies [6365e92]
- Updated dependencies [fd477ef]
- Updated dependencies [93c5def]
- Updated dependencies [cefd3c7]
- Updated dependencies [7a6fce5]
- Updated dependencies [7416ce8]
- Updated dependencies [66f3be5]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [7b1a4d9]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [3c97651]
- Updated dependencies [aaa781e]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [786c6fe]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [e2c3f43]
- Updated dependencies [ae3ac16]
- Updated dependencies [22ac2f9]
- Updated dependencies [dc2c3ae]
- Updated dependencies [40b434c]
- Updated dependencies [f122ec3]
- Updated dependencies [65c2745]
- Updated dependencies [4c12d95]
- Updated dependencies [8dfd21b]
- Updated dependencies [d760c66]
  - @memberjunction/core@6.3.0-edge.7
  - @memberjunction/core-entities@6.3.0-edge.7
  - @memberjunction/ng-ui-components@6.3.0-edge.7
  - @memberjunction/communication-types@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-notifications@6.3.0-edge.7
  - @memberjunction/ng-pagination@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/ui-primitives-core@6.3.0-edge.7
  - @memberjunction/actions-base@6.3.0-edge.7
  - @memberjunction/ng-base-types@6.3.0-edge.7
  - @memberjunction/ng-charts@6.3.0-edge.7
  - @memberjunction/ng-code-editor@6.3.0-edge.7
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.7
  - @memberjunction/ng-export-service@6.3.0-edge.7
  - @memberjunction/ng-filter-builder@6.3.0-edge.7
  - @memberjunction/ng-list-management@6.3.0-edge.7
  - @memberjunction/ng-map-view@6.3.0-edge.7
  - @memberjunction/ng-record-changes@6.3.0-edge.7
  - @memberjunction/ng-record-merge@6.3.0-edge.7
  - @memberjunction/ng-resource-permissions@6.3.0-edge.7
  - @memberjunction/ng-timeline@6.3.0-edge.7
  - @memberjunction/excel-addin@6.3.0-edge.7
  - @memberjunction/viewing-core@6.3.0-edge.7
  - @memberjunction/export-engine@6.3.0-edge.7
  - @memberjunction/ng-kanban@6.3.0-edge.7
  - @memberjunction/ng-gantt@6.3.0-edge.7
  - @memberjunction/ng-word-cloud@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- b214135: Fix foreign-key links in chart, pivot, map and tag-cloud drill-down grids doing nothing when clicked. `<mj-drilldown-tabs-pane>` now forwards the inner grid's `(ForeignKeyClick)` as `OpenRelatedRecordRequested`, and each hosting renderer re-emits it as `OpenRelatedRecordRequested`, so EntityViewer → ViewPart / ViewWorkspace opens the related record (e.g. a Person or Organization from a pie-slice drill-down on a dashboard).

  `IViewRenderer` gains the PascalCase `OpenRelatedRecordRequested` output, and `GridViewRendererComponent` now emits on it. The camelCase `openRelatedRecordRequested` is kept as a `@deprecated` alias on `IViewRenderer` and `GridViewRendererComponent`, and EntityViewer still honors it from external renderer plug-ins. A renderer that exposes one emitter under both names is subscribed once.

- 77c7987: Share Explorer's client tool dispatcher across chat and realtime. Standard widgets expose scoped navigation and inspection through ComponentUI. Realtime screen and camera indicators follow frame delivery, and shared input requires a live, verified grant. Fix realtime test loading in the xAI and ElevenLabs packages.
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8ba47da]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [b7aacb7]
- Updated dependencies [77c7987]
- Updated dependencies [83a7e6a]
- Updated dependencies [0c72686]
- Updated dependencies [5305047]
- Updated dependencies [daf4f82]
- Updated dependencies [1d34911]
- Updated dependencies [b1f263f]
  - @memberjunction/core@6.3.0-edge.6
  - @memberjunction/core-entities@6.3.0-edge.6
  - @memberjunction/communication-types@6.3.0-edge.6
  - @memberjunction/export-engine@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/ng-notifications@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/excel-addin@6.3.0-edge.6
  - @memberjunction/ui-primitives-core@6.3.0-edge.6
  - @memberjunction/actions-base@6.3.0-edge.6
  - @memberjunction/ng-base-types@6.3.0-edge.6
  - @memberjunction/ng-charts@6.3.0-edge.6
  - @memberjunction/ng-code-editor@6.3.0-edge.6
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.6
  - @memberjunction/ng-export-service@6.3.0-edge.6
  - @memberjunction/ng-filter-builder@6.3.0-edge.6
  - @memberjunction/ng-list-management@6.3.0-edge.6
  - @memberjunction/ng-map-view@6.3.0-edge.6
  - @memberjunction/ng-record-changes@6.3.0-edge.6
  - @memberjunction/ng-record-merge@6.3.0-edge.6
  - @memberjunction/ng-resource-permissions@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
  - @memberjunction/ng-timeline@6.3.0-edge.6
  - @memberjunction/viewing-core@6.3.0-edge.6
  - @memberjunction/ng-kanban@6.3.0-edge.6
  - @memberjunction/ng-gantt@6.3.0-edge.6
  - @memberjunction/ng-word-cloud@6.3.0-edge.6
  - @memberjunction/ng-pagination@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 8d98e72: Implement the Data Explorer Command Studio (Option A) top-level experience, Home in-place multi-dashboard switching & editing, and dashboard rendering performance fixes:
  - Persistent collapsible/resizable left Entity & Schema Explorer rail (`<mj-split-pane>`) across Data Explorer Home and entity views, with instant filtering, `By App` / `Favs` / `A–Z` grouping, pinned views, and workspace shortcuts persisted via `UserInfoEngine`.
  - Redesigned Command Studio Home overview with KPI summary tiles, "Jump Back In — Saved Views" cards with scope filtering and pin persistence, Day-0 onboarding cards, workbench activity, and entity directory, with a consolidated single-row context strip above `<mj-view-workspace>`.
  - New cross-entity Saved Views Library (`UserViewsLibraryResource`) with scope tabs, entity/category/view-type filtering, gallery card and compact table views, preview drawer, `+ New View` entity picker, duplicate/delete actions, URL query-param round-trip, and agent context/tools.
  - Aligned `QueryBrowserResource` with Command Studio page chrome (`<mj-page-layout>`/`<mj-page-header>`/`<mj-page-body>` when standalone; suppressed when embedded in Admin) and wired `Data`, `Views`, `Queries`, and `Lists` into Data Explorer's default application navigation.
  - Consolidated the standalone `Lists` application (`Status: "Deprecated"`) into Data Explorer's `Lists` tab via the new Unified Lists Hub (`ListsHubResource`) with a resizable/collapsible Command Studio left rail persisted via `UserInfoEngine`, URL `?section=...` round-trip, and embedded Command Studio polish across All Lists, Shared With Me, View Refreshes, Set Operations, and Categories.
  - Unified Home dashboard switching & in-place editing: quiet single-gear menu (`Switch Dashboard ▸` 2-column visual icon-tile gallery on desktop / inline drill-in on mobile) listing Default Home, Pinned, and all accessible dashboards; swaps the active Home canvas in-place and persists `HomeApp.ActiveDashboardID` in `UserInfoEngine`; enables inline `Edit Dashboard` (`+ Add Part`, `Properties`, `Cancel`, `Save`) directly on Home for any editable Card Grid or Golden Layout dashboard.
  - Fixed dashboard multi-panel loading bottlenecks & stuck spinners: wrapped `QueryViewerComponent` and `BaseDashboardPart`/`ComponentPartComponent` post-`await` updates in `NgZone.run()` for ES2022 `async/await` + `OnPush`, stopped blocking `RunQuery` on parameter save, added `UserViewEngine`/`QueryEngine` cache-first lookup in `ViewPartComponent`/`QueryPartComponent`, and eliminated the Chart/Pivot initial double-fetch waterfall via `RequiresAllRecords`.
  - Fixed cross-app lazy loading for all 8 built-in compiled `BaseDashboardPart` dashboard widgets (`ActionsSummaryWidget`, `AIAgentActivityWidget`, `DataExplorerEntitiesWidget`, `SchedulingHealthWidget`, `SystemHealthWidget`, `HomeQuickAccessWidget`, `HomePinnedShortcutsWidget`, `HomeNotificationsSummaryWidget`) by passing string-literal keys to `@RegisterClass(BaseDashboardPart, '...')` and regenerating `LAZY_FEATURE_CONFIG` with their `BaseDashboardPart::*` lazy chunk entries.
- 8bd7a1d: Deliver the platform-wide User Views, Data Explorer, cross-stack viewing, and Explorer consolidation capabilities (with zero SQL migrations and declarative `metadata/` additions for view types, viewing components, User Views actions, Query Builder agent integration, and consolidated Explorer applications):
  - Extract the framework-agnostic L0 `@memberjunction/viewing-core` runtime (`ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, `DataExplorerLayoutPrefsV1`, `ViewTypeRegistryCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, and field/column/card formatters).
  - Upgrade `<mj-view-workspace>`, `DataExplorerDashboardComponent`, `UserViewResource`, and `<mj-entity-data-grid>` with `<mj-split-pane>`, `UserInfoEngine` preference persistence, FLS/RLS/concurrency-gated inline editing, FK lookup editor, context menus, `TransactionGroup` bulk edits, visual filter pills, `<mj-ai-filter-bar>` + `SmartFilterPreviewResolver` (`PreviewSmartFilter`), Alternate Base View selector, and the zero-cycle tabbed `RichRecordInspectorDrawerComponent`.
  - Add pluggable Kanban, Chart, and Pivot view types, `<mj-view-sharing-panel>` (`MJ: Resource Permissions` + `IsShared` sync), User View Categories, Pin to Home, Add to Dashboard, and columnar/keyset (`AfterKey`) query planning.
  - Support pure-TS utility parts (`language: "ts"`, `type: "utility"`), host `utilities.views` + `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host FLS scrubbing, reusable viewing TSX/TS `ComponentSpec`s (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`), Query Builder `Create User View` / `Update User View` / `List User Views` actions, and consolidated Explorer application routing (`MOVED_NAV_ITEMS`).

- 0dff249: The entity data grid accepts only plain CSS colours from a saved view's column styles. Every value that the grid's cell renderer writes into an HTML attribute (link, image source, title, data attribute, style) is escaped, and `HighlightUtil.EscapeHtml` now escapes `&`, `<`, `>`, `"` and `'` in every environment. A URL cell links with `http:` or `https:` only. The composition token tooltip in the code editor shows the query category as text. The Component artifact viewer and the Preview tab of the component version compare view ask before they run any component spec from a version that a different user wrote, and name that user; `IsArtifactVersionWrittenByUser` is exported from `@memberjunction/ng-artifacts`. The realtime interactive component channel loads only Component artifact versions that the signed-in user wrote. `CoerceImageSrc` removes the tab, line feed, carriage return and leading control characters that a browser ignores before it checks the scheme, and returns the cleaned value.
- deac234: Consolidate Explorer applications and standardize state persistence, deep-linking, layering, and design tokens:
  - Eliminate runtime browser storage across Explorer and Generic UI packages via `UserInfoEngine.Instance` settings and `BroadcastChannel`-backed cross-tab notification sync, adding typed persistent preferences and `<mj-split-pane>` support plus query-parameter deep-linking across built-in applications.
  - Enforce `RunView.FromMetadataProvider(...)` isolation in Explorer resources, relocate `FileBrowserResource` to `@memberjunction/ng-explorer-core`, relocate `RubricDriftResourceComponent` and `Communication/compliance/`, wire `SetAgentContext`/`SetAgentClientTools` on `UserViewResource`, Meet, Library/File Browser, Feedback, Credentials, Version History, and Rubrics resources, and align hotspot templates/styles with `mjButton` and `--mj-*` tokens.
  - Declaratively consolidate stock Explorer applications in `metadata/applications/` (folding `Agent Feedback` into `AI`, `File Browser` into `Library`, `Realtime Recordings` into `Notetaker`, `Login Studio` and `Theme Studio` into `Appearance Studio`, `Permissions` and `Credentials` into `Admin`, and relocating `Field Notes (Sample)` to `metadata-optional/mobile-app-sample/`) with full URL, Home pin, and saved-tab redirect compatibility via `MOVED_NAV_ITEMS`.
- 1ec9030: Add pluggable Kanban, Chart, and Pivot view types backed by `@memberjunction/viewing-core`, granular `<mj-resource-permissions>` view sharing with `IsShared` synchronization and one-click UI Role grants, User View Category grouping, Home pinning and Dashboard view widget insertion, `AlternateBaseView` toolbar switching, and columnar/keyset query planning with field narrowing and count memoization.
- 20fe755: Final UX polish, bug-fix, and platform integration pass for Data Explorer, User Views, Query SQL composition, and agent notifications:
  - Fixed field comments popover mounting in `RichRecordInspectorDrawerComponent` (read-only & Quick Edit), upgraded Summary fields to collapsible Form-Section grouping, and fixed URL `record` / `recordId` drawer restoration on browser refresh (`ViewWorkspaceComponent`, `DataExplorer`, `UserViewResource`).
  - Fixed `ViewTypeSwitcherComponent` dropdown overlay stacking (`position: fixed`, viewport-clamped z-index above grid toolbar) and unified AG Grid sort indicator restoration with header-click sort state.
  - Added `ResolveSmartViewDefaults` (with optional `EntityInfo.Configuration.viewing` JSON hints) in `@memberjunction/viewing-core`, upgraded all view property-sheet dropdowns to searchable `<mj-dropdown [Filterable]="true">`, and added interactive `<mj-entity-data-grid>` drill-down with "Open as Grid Filter" and persisted state to Chart and Pivot renderers.
  - Evolved `<mj-ai-filter-bar>` into the LLM-powered "Just Ask" View AI Bar routing every request through `AIPromptRunner` (`Smart Filter Generation` with `Gemini 3.5 Flash-Lite` & `GPT-OSS-120B (Cerebras)`) with context-aware current view state, additive/subtractive column mutations (`AddColumns`/`RemoveColumns`), `ClearFilter`, `OrderBy`, `ViewTypeName`, `GroupByField`, strict deterministic FLS & SQL injection validation (zero natural-language regex parsing), per-entity `UserInfoEngine` prompt history popover (last 20 prompts), and a translucent view-updating canvas overlay.
  - Wired `User Views` sharing into the unified `CreateShareNotification` pipeline (`MJ: User Notifications` + `/resource/view/:viewId`), extended `DataArtifactViewerComponent` to render `userViewId` Data artifacts inline live via `<mj-entity-viewer>`, and updated Query Builder prompts accordingly.
  - Added unified reusable `<mj-query-sql-viewer>` (`@memberjunction/ng-query-viewer`) with clickable parameterized `{{query:"..."}}` inline nested inspection and record navigation across Data/Query Artifact SQL tabs, Query Info Panel, Query Browser, and Query Form.
  - Fixed duplicate agent-completion toast notifications (UUID-normalized `dedupeKey`, case-insensitive `ShouldSuppressToast`) and wired toast click-through navigation back to the exact Chat conversation.
  - Fixed Query Builder live inline View artifacts by adding `userViewId`, `userViewEntityName`, `userViewExtraFilter`, and `userViewType` to `PayloadSelfWritePaths` and validation schema and updating the prompt example with required `plan` + `newElements`, decluttered `UserViewResource` toolbar (`Pin to Home` / `Add to Dashboard`), and fixed `ResourcePermissionsComponent` `OnPush` change detection (`markForCheck()` in `ngAfterViewInit`) when hosted inside `ViewSharingPanelComponent`.

- 8894a30: World-class User Views v2 across all 10 built-in ViewTypes, unified L0/L1 Kanban, Next-Gen Pivot & Chart Studio, Universal Live/Frozen Embeds in MJ Docs/Sheets/Slides, strongly-typed Agent Actions, Just Ask multi-view intelligence, and general-purpose ComponentSpec API documentation:
  - **L0 `@memberjunction/viewing-core`**: Added strongly-typed `ViewDisplayState` config contracts (`*ViewConfigSpec`), `VIEW_TYPE_CONFIG_SCHEMAS`, `ValidateTypedViewConfig()`, `EmbedContractSpec`, Kanban swimlanes/summaries/optimistic move state machine, Pivot multi-level hierarchies/subtotals/`% of Row|Col|Total`/heatmap bounds/matrix export, Chart dual-axis Combo Bar+Line + Scatter OLS trendlines, Calendar continuous multi-day span-bar lane packing & Agenda mode, Timeline Gantt engine, Grid conditional formatting & footer summaries, TagCloud aggregator, Cluster 2D convex hull & k-NN geometry, and Map spatial lasso utilities.
  - **Unified Kanban (`@memberjunction/ng-kanban` + `KanbanViewRenderer`)**: Upgraded `<mj-kanban-board>` with `ng-template` slots, calm-surface stage dots, WIP limits, column summaries, 44px collapsed rails, horizontal collapsible swimlanes, hover multi-select + Shift+click range, keyboard moves, inline quick-add, and cancelable `BeforeCardMove`/`AfterCardMove` (paired with `bizapps-tasks` migration).
  - **Next-Gen Pivot & Chart Studio (`@memberjunction/ng-charts` + `ng-entity-viewer`)**: Added L1 `<mj-combo-chart>` and `<mj-scatter-chart>`, 9-type visual Chart Gallery, floating Studio popover, interactive legend series toggling, PNG/SVG export, Pivot multi-level collapsible hierarchies, Heatmap/Data Bars, Excel/CSV matrix export, collapsible Field Wells drawer, and compact Home Dashboard card mode.
  - **Universal Live & Frozen Embeds (`DocumentLiveBlockEngine` + `@memberjunction/ng-artifacts`)**: Built `<mj-artifact-embed-frame>` and `<mj-universal-embed-picker>` wired into MJ Docs (`/embed` + live blocks), MJ Sheets (floating widgets + Saved View live tables), and MJ Slides (16:9 canvas + auto-freeze in Presentation Mode) with HMAC-signed `ViewTypeID + DisplayState` snapshots, viewer-scoped FLS scrubbing, and cycle protection.
  - **All 7 Remaining ViewTypes (10/10 Registry Coverage) & Unified Gantt**: Registered new `TagCloudViewType` (`<mj-word-cloud>` + drill-down), enabled `Cards` configuration (`SupportsConfiguration: 1`, Magazine/Masonry/Compact + field-role mapping), upgraded Map (floating mode bar, spatial lasso drill-down, geocoding health), Grid (sticky totals footer, conditional formatting, inline quick-add, column pinning, TSV copy), Timeline (unified onto `@memberjunction/ng-gantt` `<mj-gantt-chart>` shared with `bizapps-tasks`, DST-safe drag reschedule, `cursor: pointer`), Calendar (Agenda mode, multi-day spanning bars, `+N more` popover, mini-month, DST-safe drag), and Cluster (convex hulls, semantic labels, 2-sigma outliers, Save Cluster as List).
  - **Metadata-Driven `MJ: View Types.Configuration` Studio & Overview Previews**: Added `ViewType.Configuration` (`NVARCHAR(MAX) NULL`, `JSONType: ViewTypeConfiguration`, SQL Server + PostgreSQL migrations), upgraded `<mj-view-config-panel>` to support unified metadata-driven tab lists, per-tab pluggable `DriverClass` components, full custom prop-sheet takeover (`PropertySheetMode: 'custom'`), non-destructive ViewType switching, and `RequiresVisibleColumns` validation, and replaced hardcoded Data Explorer Overview card motifs with metadata-driven tokenized SVGs sanitized via strict allowlist `SanitizePreviewSvg`.
  - **Actions, Just Ask, Query Builder & Docs**: Added `ViewTypeConfigJson` validation to `Create/Update User View`, added `Get View Type Schema` action, extended `PreviewSmartFilter` Just Ask + Query Builder prompts across all 10 ViewTypes, and published `guides/VIEWING_COMPONENTS_API_GUIDE.md` + updated `guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`.

### Patch Changes

- 0d6674c: Skip unused row totals when paging through integration maps, archives, vector inputs and graph data. Group list members in a single pass, preserve the caller's selection order and keep distinct record keys separate in the membership cache.

  Build Top-N charts once per refresh while preserving totals and drill-downs when a real category shares the overflow label.

  Avoid allocating regular expressions for SQL string values that contain neither quotes nor null bytes.

- a5ca48e: Add FLS-safe SmartFilterPreviewResolver, visual filter pill bar with AI filter bar and filter dialog, embedded record history/tags and inline comments, and the zero-cycle tabbed RichRecordInspectorDrawerComponent.
- 583550d: Add accessible `<mj-split-pane>` component with ARIA separator keyboard resize/collapse, typed `UserInfoEngine` JSON preference helpers, upgraded `<mj-view-workspace>` layout/density/drawer-slot architecture, `UserViewResource` workspace parity, slimmed `DataExplorerDashboardComponent` with dynamic `ViewTypeEngine` mode discovery, and FLS/RLS/concurrency-gated grid keyboard navigation, context menus, FK lookup editor, and `TransactionGroup` bulk editing.
- dfbd950: Extract framework-agnostic L0 viewing primitives into `@memberjunction/viewing-core` and update Angular entity viewer and downstream workspace callers to consume them directly.
- 7ef1ce4: Reduce repeated work on cached view reads and reuse eligible immutable results on Redis peers. Keep delayed Redis reads from repopulating invalidated entries. Streamline telemetry analysis, narrow dataset status reads and remove duplicate current-user console messages. The Create Agent dialog and slide-in now load just the fields used to select prompts and actions.

  Avoid retaining encoded row strings alongside decoded results in the browser. Coalesce duplicate shared-tab reads without blocking their owner, and preserve Redis expiry on promoted results. Reuse normalized and encoded rows on eligible columnar and legacy reads while retaining per-request filtering. Preserve custom resolver hooks and charge normalized copies and encoded responses to the same budget.

  SQL Server deployments can opt into `databaseSettings.connectionPool.readOnlyValidation: 'socket'` on the dedicated read-only pool. The default remains a validation query.

  Build the application and entity metadata graphs once on cold start. Keep fields lazy through snapshot writes while preserving search and inactive-field flags, provider ownership and field permission isolation.

  Avoid per-row Date allocations when computing dataset freshness. Reuse JSON for eligible, protected dataset rows within the existing wire-format memory budget. Each response still carries its own item metadata and success state.

  Skip repeated date and number conversion checks on already native, frozen views after the server has encoded them. Recheck the requested field names, aliases and types on each read.

  Transfer dense batch views between tabs as compact columnar tuples, decoding once per caller. Keep sparse rows and legacy results on the decoded path and separate old tabs by cache key.

  Preserve milliseconds on native dataset dates and status checks. This keeps SQL and Redis reads consistent and makes a newer update within the same second visible to dataset clients.

  Recheck item timestamps before accepting cached rows and dataset deltas. Store native SQL precision alongside the whole-second timestamps older servers expect during a rolling upgrade.

  Index application settings and entity links once during metadata assembly and remove three nested UUID scans from the guard baseline.

  Reduce live dataset status traffic by applying the definition timestamp floor after the aggregate returns and omitting exact no-row aggregates after all scope checks. Require a complete response before treating status as current.

  Use the native message snapshot for warm browser storage reads. Retain separate copies for custom senders and check for decorated port methods. Prefer decoded rows when text expansion can overwhelm the savings from compact tuples.

  Batch eligible dataset cache lookups through the existing cache API. Retain the single-slot path and fetch only missing items from SQL.

  Use native snapshots for outbound tab messages and share one isolated storage read among waiters. Limit duplicate-write checks to confirmed resident values. Preserve binary edits, retry failed writes and keep delayed reads from replacing newer data.

  Batch distinct server cache lookups separately before and after SQL verification. Keep per-view eligibility, duplicate-key isolation, invalidation order, caller field projections and totals.

  Send the Redis slot script once per standalone pipeline and use its digest for subsequent keys. Overlap decoding with later replies, retry script misses by source and recheck expiry after freezing large results.

  Apply batched row updates to warm Redis peers in a single ordered pass. Preserve the single-change path, expiration and eviction when a normalized key is ambiguous.

  Keep dense rows compact on checked view refreshes between tabs, honor local cache opt-outs and reject incomplete checked batches. Reduce the size of batch view requests while keeping the ordinary result metadata intact.

  Retain only the bytes of a compressed HTTP response in the middleware cache. Avoid keeping a full codec allocation alive for each small response while preserving the original encoding, validators and shared cache hits.

  Limit conversation search results to the fields used in the panel. Resolve conversation visibility once per search, keep task ownership separate, and skip unused database totals.

  Defer construction of generated Zod fields until a schema is first used. Keep regular object schemas and eager construction on hosts without the deferred object factory. Let browser bundlers omit unreferenced schema factories without affecting class registration.

  During MJAPI startup, install built-in directive resolvers on the freshly merged GraphQL schema. Keep metadata, subscriptions, argument defaults and the public transformer’s copy behavior intact.

  Skip unneeded conversation window counts and recover only the newest agent run after a stalled stream. Read the previous payload only when needed and project just the link field on older runs while validating a chain.

  Reuse the original immutable rows on read-only columnar cache hits when the caller requests every column. Check each row’s shape, retain per-request field checks and hooks, and keep ordinary field projections mutable.

  Refresh the chat window once for a successful loaded completion and merge delegated replies from the current snapshot. Use the already loaded detail to validate conversation membership. Keep retry, reconciliation and stale-view checks. Reduce redundant artifact refreshes when a continuation appears.

  Share one verified narrow projection per immutable source on repeated read-only requests within the existing server memory budget.

  Index TypeGraphQL input definitions per schema build. Retire cached conversion trees after changes, isolate resolver selection by schema and honor the first matching registration in both module formats.

  Check only the fields present in verified compact projections during type normalization. Map reserved GraphQL column names once per uniform frozen recordset and preserve per-row handling when the mapping is ambiguous.

  Reduce the memory used by wide dense GraphQL results in Explorer by creating records with a common field layout. Keep omitted fields absent on every row.

  Load only the metadata used by chat attachment tiles and preserve the identifiers for opening the viewer. Build independent Explorer grid rows with a shared field layout on wide pages, and index selected and edited rows once per page. Skip per-row event snapshots when the output has no subscribers, and keep selection changes in grid order.
  Avoid recalculating the grid footer twice per check and gathering selected rows for a closed bulk editor. Preserve display order when copying multiple selected records.

  Reuse a serialized GraphQL view only when its row text and every selected response field match. On eligible compressed POSTs, use the current encoding and validator while avoiding a second large buffer allocation. Keep both caches within their existing budgets. Compare ordered column names against the mapped result so direct and batched replies can share those names without storing extra copies.

  Avoid throwing for an absent optional read-only pool. Compare canonical provider settings directly during setup. Preserve the full validation digest and rolling cache compatibility while skipping timestamp scans when schema hashes already match.

  Reduce pivot aggregation work by reserving distinct-value sets for distinct counts. Match a drilldown once per cell across its metrics while keeping the existing tab IDs and labels. Resolve date grouping once per predicate while filtering a drilldown.

  Reuse number formatters across cells of the same pivot metric or custom grid column, checking the current style, decimals, grouping and currency on each call.
  Resolve map latitude and longitude fields once per health, bounds, polygon or unmapped scan and honor entity and setting changes on the next pass.
  Resolve Kanban display fields and date and number formats within each board build, so the next build picks up provider, permission and configuration changes.

  Speed up the built-in pixel clustering on maps with many distinct markers. Heatmaps now look up the earliest matching seed and preserve membership and input order. Keep moving centers, inclusive distances and zoom behavior unchanged.

  Group visible Kanban swimlane cells once per checked render and look up multiple selected cards by UUID. Build range order only for Shift selection with an anchor.

  Resolve Explorer’s Kanban read-only state once per checked render. Reuse currency and number formatters for column and lane summaries within a single rebuild.

  Reuse repeated protected cache-check responses and exact frozen field subsets within the existing worker budget. Keep ordinary serialization when the shape, data or remaining allowance differs.

  Send dense, protected metadata with one shared column list when both ends support it. Restore ordinary records on the client, fall back on older servers and cancel retries when the provider context changes.

  Reduce preparation time for wide metadata fields when saving to structured-clone storage. Preserve independent field rows, nested values and lazy field loading.

  Index pending reads within a bounded view batch. Recheck live matches before joining an active query and preserve scheduling hooks for custom providers.

  Skip unused cache fingerprints and storage metadata on uncached view batches. Preserve callback registration, cache eligibility and post-processing for every result.

  Determine scatter plot dimensionality once per drawing pass and sort projected points by precomputed depth. Keep stable ties, custom point styling and in-place edits.

  Look up graph edge endpoints once per drawing pass, with a direct path for single edges and fresh coordinates after layout changes.

  Allow repeated date and number conversions on frozen Redis rows even when the cache check encoded the raw rows first. Keep the existing encoding when a converted copy would exceed the shared budget.

  Release each dynamic renderer’s output subscriptions when Explorer discards it on a context change. Keep subscriptions active while a cached renderer is hidden.

  Use the bound provider’s entity index when loading saved views. Read the ordered notification list once per Angular check to update the counts, filters and groups together.

  Bound memory for repeated checked view selections and legacy JSON within the existing worker allowance. Preserve per-request keys, caller-specific projections and date changes. Distinguish field names that contain commas from multiple names.

  Fit a second hot response into spare space with private lossless UTF-8 storage when possible. Recheck ordered metadata and final response text on every reuse. Wide selections can require more frequent encoding at small memory limits.

  Reduce repeated buffer allocation for wide compressed GraphQL responses on native HTTP. Keep the existing cache size limit and preserve public buffer ownership, custom transports and conditional responses.

  Return space for collected GraphQL replies to the worker allowance when cached source rows change. Keep new replies charged even when cleanup from an older generation is delayed.

  Reuse compressed bytes on repeated native GraphQL POSTs even when the view memo is disabled. Keep the existing size and memory limits, public cache behavior and wrapped response handling.

  Share a frozen mapped result between direct and one-item batch reads when encoding the second response alone lets both fit. Preserve the first response and shared rows under memory pressure.

  Reuse calendar, timestamp, number and currency formatters for the duration of an Explorer card rebuild. Keep every display value and refresh locale settings on the next pass.

- 8ac2001: Preserve each HTTP request’s timing context during shared compression. Share one input reservation per distinct response, stream oversized responses when a worker is free, and reduce compression effort when both budgets fill. Discard late responses for disconnected clients before hashing or compressing them. Starting or stopping diagnostics no longer cancels dataset loads.

  Reuse columnar JSON for repeated reads of the same protected, frozen result. Check date values on reuse and charge retained payloads against a per-process allowance. Set `cacheSettings.columnarMemoMB` to zero to disable reuse.

  Avoid initializing the Gantt chart after its view has been destroyed.

  Limit list membership reads to the current user’s lists for the selected entity. Batch large selections, reuse list counts, and allow retry after a failed lookup. Detect the Add All limit in one read.

  Skip the changed-row and deleted-ID queries when a stale page or aggregate needs a full refresh. Keep the existing cache check for current clients and incremental refresh for unbounded results.

  Order background scans consistently from the first page, skip unnecessary counts, and preserve the first count for record set progress. Skip the protected-table scan when enforcement is off with empty overrides.

- 0d6674c: Keep dataset status checks on their originating provider and combine duplicate requests within a batch. Stream documents as storage delivers them and preserve exact byte ranges.

  Batch outbound peer-sync mapping reads before saving the cursor. Limit the built-in Add All to List fetch to record keys and a readable label while preserving full-record events for custom consumers.

- 5158cc2: Improve responsive UX across User Views and Data Explorer:
  - Add CSS container-query responsive toolbar layout (`grid-toolbar`, `entity-viewer`, `workspace-toolbar`) with `white-space: nowrap` and progressive compact breakpoints so grid toolbar buttons and Recycle Bin chips never wrap onto multiple lines at narrow widths.
  - Redesign `ResourcePermissionsComponent` with a horizontal CSS Grid add-permission bar, filterable User/Role dropdowns, pill badges, a polished empty state, `DirtyChange` tracking, and `try/finally` loading-state cleanup in `SavePermissions()` (fixing `NG0100` in `ngAfterViewInit`).
  - Polish View Studio tabs (Sorting, Sharing, Properties, Display, and footer Chat-FAB clearance) so `Apply Access Changes` only appears when permission edits are dirty and every tab shares consistent card chrome.
  - Deduplicate and compact inline `DataArtifactViewerComponent` User View chrome via container queries (`artifact-view`) and `EntityViewerConfig` grid-toolbar overrides, eliminating duplicate Recycle Bin, Refresh, and row-count bars in narrow Chat artifact panes while preserving full labels on wide displays.
  - Refresh all 10 User Views guide screenshots under a generic demo user account.

- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
- Updated dependencies [eab6c5c]
- Updated dependencies [7bb2acf]
- Updated dependencies [c3d8b49]
- Updated dependencies [8d98e72]
- Updated dependencies [a5ca48e]
- Updated dependencies [583550d]
- Updated dependencies [8bd7a1d]
- Updated dependencies [0dff249]
- Updated dependencies [1084584]
- Updated dependencies [8032d59]
- Updated dependencies [dfbd950]
- Updated dependencies [26f4e93]
- Updated dependencies [b2d3c8e]
- Updated dependencies [f1a1e37]
- Updated dependencies [a49cb28]
- Updated dependencies [57852d7]
- Updated dependencies [1ec9030]
- Updated dependencies [ff4f26e]
- Updated dependencies [30e7f45]
- Updated dependencies [c61bb75]
- Updated dependencies [7ef1ce4]
- Updated dependencies [f683a69]
- Updated dependencies [e8ca954]
- Updated dependencies [e566359]
- Updated dependencies [f06203a]
- Updated dependencies [d445f8c]
- Updated dependencies [7ba0ca6]
- Updated dependencies [c72a3e3]
- Updated dependencies [8ac2001]
- Updated dependencies [3d22d7c]
- Updated dependencies [5623123]
- Updated dependencies [ed2e38b]
- Updated dependencies [69ab07b]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [5158cc2]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/ng-list-management@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/communication-types@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/ng-record-changes@6.3.0-edge.5
  - @memberjunction/ng-ui-components@6.3.0-edge.5
  - @memberjunction/viewing-core@6.3.0-edge.5
  - @memberjunction/ng-code-editor@6.3.0-edge.5
  - @memberjunction/actions-base@6.3.0-edge.5
  - @memberjunction/ng-kanban@6.3.0-edge.5
  - @memberjunction/ng-map-view@6.3.0-edge.5
  - @memberjunction/ng-gantt@6.3.0-edge.5
  - @memberjunction/ng-notifications@6.3.0-edge.5
  - @memberjunction/ng-resource-permissions@6.3.0-edge.5
  - @memberjunction/ng-charts@6.3.0-edge.5
  - @memberjunction/ng-base-types@6.3.0-edge.5
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.5
  - @memberjunction/ng-export-service@6.3.0-edge.5
  - @memberjunction/ng-filter-builder@6.3.0-edge.5
  - @memberjunction/ng-record-merge@6.3.0-edge.5
  - @memberjunction/ng-shared-generic@6.3.0-edge.5
  - @memberjunction/ng-timeline@6.3.0-edge.5
  - @memberjunction/excel-addin@6.3.0-edge.5
  - @memberjunction/ng-word-cloud@6.3.0-edge.5
  - @memberjunction/ng-pagination@6.3.0-edge.5
  - @memberjunction/export-engine@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- d2c20d6: Add relationship-aware structured filters (`RelatedFilterDescriptor`), rolling relative date values (`RelativeDateValue`), and fail-closed list membership filters (`ListFilterDescriptor`) to MemberJunction's shared `CompositeFilterDescriptor` model, dual-dialect SQL compiler (`CompositeFilterSQLCompiler`), in-memory evaluator (`CompositeFilter`), runtime-compiled `MJ: User Views` path, and Angular filter builder UI:
  - **Related-entity hops (`RelatedFilterDescriptor`):** Supports `reverse` (with parent key constrained to declared metadata), `forward` (including soft foreign keys), and `polymorphic` (`EntityField.EntityIDFieldName`) traversals with `any` / `none` quantifiers, nested multi-hop composition (default depth cap 4, hard cap 8), `AlternateBaseView` outer-relation correlation, and fail-closed per-hop `CanRead`, protected-entity, field-level security, and row-level security enforcement on SQL Server and PostgreSQL.
  - **Rolling relative dates (`RelativeDateValue`):** Resolves `{ relative: 'last' | 'next', amount, unit: 'days' }` (`1..3650`) in TypeScript via `ResolveContextToken('Context.Today', ...)` from one clock instant and IANA time zone (`RunViewParams.TimeZone`; UTC when unset) per query/evaluation and binds ordinary `Date` parameters on both SQL Server and PostgreSQL.
  - **Fail-closed list membership (`ListFilterDescriptor`):** Compiles `any` / `none` membership against `MJ: List Details` joined to `MJ: Lists` on `EntityID`, matching both bare and `ID|<uuid>` encodings, with mandatory pre-compile list validation and per-hop security for both quantifiers so deleted, unreadable, or wrong-entity lists fail closed.
  - **Runtime-compiled User Views & cache safety:** Views whose `FilterState` requires runtime compilation store `'1 = 0'` in `WhereClause`, compile parameterized SQL at execution time (including inside `{%UserView%}` template references with aliased `_mj_uvN` subqueries and per-call cryptographic nonce isolation), conditionally hash `FilterState` in `ComputeUserViewFingerprintAsync`, bypass SmartCache/`BaseEngine` immediate mutation, invalidate `LocalCacheManager` slots when batched maintenance throws, and route through `ViewID`/`ViewEntity` in `EntityViewerComponent` and `EntityDataGridComponent`. Existing legacy views and filters preserve exact backward-compatible behavior.
  - **Filter builder input stability & Phase 2 UI authoring:** Memoizes `FilterBuilderComponent.EffectiveFields`, stabilizes `ResolvedSources`, fixes canonical PascalCase `ngOnChanges` handling in `FilterBuilderComponent` and `FilterRuleComponent`, adds related-entity group authoring (`Has any` / `Has no`), Fixed vs. Relative rolling-date boundary authoring (`N days ago` / `N days from now` on ordering operators `gt`/`gte`/`lt`/`lte`), and entity-scoped List membership authoring (`In list` / `Not in list`) in `@memberjunction/ng-filter-builder`, and wires metadata-driven relationship & list discovery in `ViewConfigPanelComponent`.

### Patch Changes

- d0fb2e8: Filled `mjButton` labels, and solid status badges and chips, now pass WCAG AA (4.5:1) in both themes at rest, hover and press (MJ#3372). New tokens `--mj-status-on-success`, `--mj-status-on-error` and `--mj-status-on-info` are near-black in both themes, like the existing `--mj-status-on-warning`. They replace `--mj-text-inverse` and literal `white` labels on solid `--mj-status-*` fills; together with brand fills that had a literal white label, 140 rules now use their fill's own on-color. `--mj-brand-on-primary` is now near-black in dark mode, because the dark primary fill gets lighter on hover and press. New `--mj-status-{success,warning,error}-hover` fills make status buttons lighter on hover; 29 hover and press rules that darkened a fill under its label now use the paired hover fill. The stock press no longer composites through `opacity: .9`. ThemeEngine's contrast report checks every button label at 4.5:1 instead of 3:1. A new `check:on-color-pairing` gate rejects a label that is not paired with its solid status or brand fill, in CSS, SCSS, TS styles and `.html` inline styles, including `-hover` fills, gradients and `var()` fallbacks, and a hover that darkens a brand or status fill with `color-mix(..., black)`. Skill chips with a custom color (composer and saved messages) now pick a white or near-black label from the fill's luminance through the new ThemeEngine helper `ReadableLabelOnFill` and `ResolveSkillChipColors` in `ng-composer`. The `MJDialogService` danger button has a hover fill. `BuildContrastReport` skips the new pairs when a partial token map does not carry them, instead of throwing.
- Updated dependencies [7df23fc]
- Updated dependencies [5ef6e11]
- Updated dependencies [7bbef32]
- Updated dependencies [5a7e203]
- Updated dependencies [b1d94ee]
- Updated dependencies [2206a9d]
- Updated dependencies [e0a9b18]
- Updated dependencies [89d161b]
- Updated dependencies [63a0a01]
- Updated dependencies [44c3aa4]
- Updated dependencies [2ae81c7]
- Updated dependencies [d9e5bb0]
- Updated dependencies [432accc]
- Updated dependencies [029bb81]
- Updated dependencies [8600c9c]
- Updated dependencies [24fdcd5]
- Updated dependencies [1b0908b]
- Updated dependencies [0d74614]
- Updated dependencies [27ecc39]
- Updated dependencies [e75d0be]
- Updated dependencies [825c48c]
- Updated dependencies [9ccfb50]
- Updated dependencies [f7bacaf]
- Updated dependencies [9c7c6f9]
- Updated dependencies [8d49a6c]
- Updated dependencies [8953400]
- Updated dependencies [879b310]
- Updated dependencies [05b3c73]
- Updated dependencies [23f0b1d]
- Updated dependencies [dbba158]
- Updated dependencies [8092e61]
- Updated dependencies [67d5c39]
- Updated dependencies [6e30e7a]
- Updated dependencies [2226ab6]
- Updated dependencies [eb9ec88]
- Updated dependencies [480934f]
- Updated dependencies [c42ab64]
- Updated dependencies [1cab9bb]
- Updated dependencies [145b3d3]
- Updated dependencies [5dbb9bf]
- Updated dependencies [d0fb2e8]
- Updated dependencies [e384333]
- Updated dependencies [b122654]
- Updated dependencies [d764d60]
- Updated dependencies [5553c61]
- Updated dependencies [87241a9]
- Updated dependencies [6c35549]
- Updated dependencies [b770f6c]
- Updated dependencies [7394157]
- Updated dependencies [8a333a1]
- Updated dependencies [6f3880c]
- Updated dependencies [01848f5]
- Updated dependencies [41f9a49]
- Updated dependencies [1aa7a89]
- Updated dependencies [31b3b9c]
- Updated dependencies [2e2c80e]
- Updated dependencies [14efaa9]
- Updated dependencies [a6ae336]
- Updated dependencies [8c7acb8]
- Updated dependencies [de0e568]
- Updated dependencies [f0e2e42]
- Updated dependencies [312ea76]
- Updated dependencies [1b9337e]
- Updated dependencies [f208eb1]
- Updated dependencies [311bca9]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
- Updated dependencies [f97a902]
- Updated dependencies [590017c]
- Updated dependencies [35a7a9b]
- Updated dependencies [cb62cb6]
- Updated dependencies [68b4778]
- Updated dependencies [f0cea80]
- Updated dependencies [8755efd]
- Updated dependencies [b063e05]
- Updated dependencies [10e23d3]
- Updated dependencies [e7dcc1d]
- Updated dependencies [611f4a4]
- Updated dependencies [8d1a878]
- Updated dependencies [9745fa2]
- Updated dependencies [25291eb]
- Updated dependencies [8713092]
- Updated dependencies [272c84c]
- Updated dependencies [29f39b5]
- Updated dependencies [569a39a]
- Updated dependencies [eed908a]
- Updated dependencies [4ba07bc]
- Updated dependencies [7f8082b]
- Updated dependencies [286b142]
- Updated dependencies [35eb436]
- Updated dependencies [aec9c43]
- Updated dependencies [0cea10e]
- Updated dependencies [d2c20d6]
- Updated dependencies [33cdef4]
- Updated dependencies [f58e880]
- Updated dependencies [87c7784]
- Updated dependencies [7ae044e]
- Updated dependencies [b9cb4a1]
- Updated dependencies [b3f7d63]
- Updated dependencies [f4d0a03]
- Updated dependencies [bf49056]
- Updated dependencies [3ffb4e4]
- Updated dependencies [93c92f6]
- Updated dependencies [4abeff5]
  - @memberjunction/core@6.3.0-edge.4
  - @memberjunction/core-entities@6.3.0-edge.4
  - @memberjunction/communication-types@6.3.0-edge.4
  - @memberjunction/ng-ui-components@6.3.0-edge.4
  - @memberjunction/ng-list-management@6.3.0-edge.4
  - @memberjunction/ng-record-changes@6.3.0-edge.4
  - @memberjunction/ng-shared-generic@6.3.0-edge.4
  - @memberjunction/ng-timeline@6.3.0-edge.4
  - @memberjunction/actions-base@6.3.0-edge.4
  - @memberjunction/ng-filter-builder@6.3.0-edge.4
  - @memberjunction/ng-base-types@6.3.0-edge.4
  - @memberjunction/ng-code-editor@6.3.0-edge.4
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.4
  - @memberjunction/ng-export-service@6.3.0-edge.4
  - @memberjunction/ng-map-view@6.3.0-edge.4
  - @memberjunction/ng-notifications@6.3.0-edge.4
  - @memberjunction/ng-record-merge@6.3.0-edge.4
  - @memberjunction/excel-addin@6.3.0-edge.4
  - @memberjunction/ng-pagination@6.3.0-edge.4
  - @memberjunction/export-engine@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Patch Changes

- Updated dependencies [574531f]
- Updated dependencies [a7b17a7]
- Updated dependencies [00cb061]
- Updated dependencies [1be3deb]
- Updated dependencies [f1c190c]
- Updated dependencies [bed80a1]
- Updated dependencies [e7a45da]
- Updated dependencies [0dafd1c]
- Updated dependencies [3a1d657]
- Updated dependencies [66c73a9]
- Updated dependencies [3d45d8d]
- Updated dependencies [c1bcf3e]
- Updated dependencies [27fb947]
- Updated dependencies [082de8a]
- Updated dependencies [c0a0ef2]
- Updated dependencies [ee1eeae]
- Updated dependencies [313d7a2]
- Updated dependencies [8b16556]
- Updated dependencies [0c36252]
- Updated dependencies [290aa17]
- Updated dependencies [a944b44]
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [5e2a660]
- Updated dependencies [f386d68]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/actions-base@6.3.0-edge.3
  - @memberjunction/ng-list-management@6.3.0-edge.3
  - @memberjunction/ng-notifications@6.3.0-edge.3
  - @memberjunction/ng-base-types@6.3.0-edge.3
  - @memberjunction/ng-code-editor@6.3.0-edge.3
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.3
  - @memberjunction/ng-map-view@6.3.0-edge.3
  - @memberjunction/ng-record-changes@6.3.0-edge.3
  - @memberjunction/ng-record-merge@6.3.0-edge.3
  - @memberjunction/ng-shared-generic@6.3.0-edge.3
  - @memberjunction/communication-types@6.3.0-edge.3
  - @memberjunction/ng-export-service@6.3.0-edge.3
  - @memberjunction/ng-filter-builder@6.3.0-edge.3
  - @memberjunction/ng-timeline@6.3.0-edge.3
  - @memberjunction/excel-addin@6.3.0-edge.3
  - @memberjunction/ng-ui-components@6.3.0-edge.3
  - @memberjunction/ng-pagination@6.3.0-edge.3
  - @memberjunction/export-engine@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 66258b1: Implement UI Phase 0 Workstream 4 contract fixes: retoken the default MJ font family to Montserrat with a `--mj-font-family-display` seed/token (and Theme Studio heading-font control + seamless normalization for saved themes), bundle Font Awesome Free 6.7.2 from npm in `explorer-app`, remove hardcoded `Ubuntu`/`Inter` font stacks from Angular component stylesheets, and strip hardcoded hex fallbacks and the duplicated TS stylesheet from `card-grid`.

  Note for standalone hosts (outside `explorer-app`) that render `<mj-card-grid>`: add `@import '@memberjunction/ng-ui-components/dist/lib/card-grid/card-grid';` to your global stylesheet alongside the other `@memberjunction/ng-ui-components` global styles.

- Updated dependencies [4d51997]
- Updated dependencies [c6b3913]
- Updated dependencies [f41ea95]
- Updated dependencies [0360f3f]
- Updated dependencies [3c70bf7]
- Updated dependencies [2f41586]
- Updated dependencies [03e803d]
- Updated dependencies [30460b0]
- Updated dependencies [4fe5106]
- Updated dependencies [cd98580]
- Updated dependencies [916fe91]
- Updated dependencies [d7a630c]
- Updated dependencies [d7a630c]
- Updated dependencies [3c2a521]
- Updated dependencies [dfc0449]
- Updated dependencies [2122c07]
- Updated dependencies [0711e70]
- Updated dependencies [90174df]
- Updated dependencies [29f6a8b]
- Updated dependencies [c799eea]
- Updated dependencies [a1ed57b]
- Updated dependencies [4feb8ad]
- Updated dependencies [d7a630c]
- Updated dependencies [59afb5f]
- Updated dependencies [7690d8d]
- Updated dependencies [9499d4b]
- Updated dependencies [d635ec5]
- Updated dependencies [6e740d7]
- Updated dependencies [5f514f2]
- Updated dependencies [3d5adab]
- Updated dependencies [9471265]
- Updated dependencies [d529e66]
- Updated dependencies [942e220]
- Updated dependencies [62f6560]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [447f7fa]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [93dbc99]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [66258b1]
- Updated dependencies [375f9f1]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/communication-types@6.3.0-edge.2
  - @memberjunction/ng-list-management@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/ng-ui-components@6.3.0-edge.2
  - @memberjunction/export-engine@6.3.0-edge.2
  - @memberjunction/actions-base@6.3.0-edge.2
  - @memberjunction/ng-shared-generic@6.3.0-edge.2
  - @memberjunction/ng-base-types@6.3.0-edge.2
  - @memberjunction/ng-code-editor@6.3.0-edge.2
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.2
  - @memberjunction/ng-map-view@6.3.0-edge.2
  - @memberjunction/ng-notifications@6.3.0-edge.2
  - @memberjunction/ng-record-changes@6.3.0-edge.2
  - @memberjunction/ng-record-merge@6.3.0-edge.2
  - @memberjunction/ng-export-service@6.3.0-edge.2
  - @memberjunction/ng-filter-builder@6.3.0-edge.2
  - @memberjunction/ng-timeline@6.3.0-edge.2
  - @memberjunction/excel-addin@6.3.0-edge.2
  - @memberjunction/ng-pagination@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- dc30912: Replace backtracking regexes (CodeQL `js/polynomial-redos`) with linear scans: new `SqlTypeBaseName` in `@memberjunction/core` for stripping a SQL type's parameter list, an index scan for query template tags, a linear parser for simple aggregate expressions, and a loop for the next token in a SQL Server `DECLARE` list. Results are unchanged for every input.
- 44f7869: Wave 4.2a Angular idle CPU, FK record-name microtask coalescing, `AngularGraphQLDataProvider` background transport hook, and O(1) streaming markdown:
  - `@memberjunction/graphql-dataprovider`: coalesce concurrent `GetEntityRecordName` cache misses within a microtask tick into a single batched `GetEntityRecordNames` query, add framework-neutral `ExecuteInBackgroundScope` hook on `GraphQLDataProvider` around WebSocket setup/watchdogs/subscriptions/timers, and support pre-constructed or `ClassFactory`-registered provider subclasses in `SetupGraphQLClient` and `ConnectGraphQLClient`.
  - `@memberjunction/ng-shared-generic`, `@memberjunction/ng-bootstrap`, `@memberjunction/ng-workspace-initializer`, `@memberjunction/ng-realtime-widget`: add `@RegisterClass(GraphQLDataProvider)` `AngularGraphQLDataProvider` + `SetupAngularGraphQLClient` / `ConnectAngularGraphQLClient` delegating `ExecuteInBackgroundScope` to `NgZone.runOutsideAngular` so WebSocket traffic never triggers spurious Angular change-detection ticks while keeping `@memberjunction/graphql-dataprovider` 100% framework-agnostic.
  - `@memberjunction/ng-markdown`: memoize `Marked` configuration in `MarkdownService` and incrementally render only the uncommitted tail block in `MarkdownComponent` during streaming (`O(1)` per chunk instead of `O(N^2)` full-document re-parse and `innerHTML` replacement).
  - `@memberjunction/ng-base-forms`: replace unconditional 200ms `NgZone` dirty-state `setInterval` polling in `MjRecordFormContainerComponent` with event-driven `FormFieldEditCoordinator` + `BaseEntity` listeners and an edit-mode-only `runOutsideAngular` fallback; normalize UUID case comparison and sequence-guard async FK name lookups in `MjFormFieldComponent`.
  - `@memberjunction/ng-entity-viewer`: defer `RecycleBinChipComponent` deleted-record count queries via `IntersectionObserver` until the chip enters the viewport and project only `Fields: ['RecordID']` with `SkipTotalRowCount: true`.
  - `@memberjunction/ng-explorer-core`: detach `ChangeDetectorRef` for hidden/stacked tabs, off-DOM cached components, and inactive dual-region layouts while keeping active and visible side-by-side Golden Layout split-pane tabs live.
- Updated dependencies [13a71da]
- Updated dependencies [d4350c0]
- Updated dependencies [2f64a46]
- Updated dependencies [e5a392f]
- Updated dependencies [5c0fba9]
- Updated dependencies [2d938cf]
- Updated dependencies [2006748]
- Updated dependencies [7a3333e]
- Updated dependencies [0f4d357]
- Updated dependencies [1351528]
- Updated dependencies [3abebb3]
- Updated dependencies [4ba5642]
- Updated dependencies [44b885a]
- Updated dependencies [e768fd4]
- Updated dependencies [e912249]
- Updated dependencies [acd082e]
- Updated dependencies [e73f729]
- Updated dependencies [7b84db6]
- Updated dependencies [8c2b0d0]
- Updated dependencies [c5a5197]
- Updated dependencies [8c2b0d0]
- Updated dependencies [0fdcb51]
- Updated dependencies [880a114]
- Updated dependencies [fa811cc]
- Updated dependencies [bc39181]
- Updated dependencies [09cdf29]
- Updated dependencies [1f24d8a]
- Updated dependencies [c51c6f3]
- Updated dependencies [35bffba]
- Updated dependencies [86326f2]
- Updated dependencies [a9e640a]
- Updated dependencies [46173bd]
- Updated dependencies [4262206]
- Updated dependencies [f53f828]
- Updated dependencies [2b4969f]
- Updated dependencies [dc30912]
- Updated dependencies [d1bf1c9]
- Updated dependencies [0af123e]
- Updated dependencies [cdcbfd1]
- Updated dependencies [05100bd]
- Updated dependencies [fff3a52]
- Updated dependencies [f5ccd44]
- Updated dependencies [38ca94f]
- Updated dependencies [6ea73e6]
- Updated dependencies [4f15ace]
- Updated dependencies [7ad8b8a]
- Updated dependencies [1197598]
- Updated dependencies [44f7869]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/actions-base@6.3.0-edge.1
  - @memberjunction/communication-types@6.3.0-edge.1
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/excel-addin@6.3.0-edge.1
  - @memberjunction/ng-list-management@6.3.0-edge.1
  - @memberjunction/ng-code-editor@6.3.0-edge.1
  - @memberjunction/export-engine@6.3.0-edge.1
  - @memberjunction/ng-shared-generic@6.3.0-edge.1
  - @memberjunction/ng-base-types@6.3.0-edge.1
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.1
  - @memberjunction/ng-export-service@6.3.0-edge.1
  - @memberjunction/ng-filter-builder@6.3.0-edge.1
  - @memberjunction/ng-map-view@6.3.0-edge.1
  - @memberjunction/ng-notifications@6.3.0-edge.1
  - @memberjunction/ng-record-changes@6.3.0-edge.1
  - @memberjunction/ng-record-merge@6.3.0-edge.1
  - @memberjunction/ng-timeline@6.3.0-edge.1
  - @memberjunction/ng-ui-components@6.3.0-edge.1
  - @memberjunction/ng-pagination@6.3.0-edge.1

## 6.3.0-edge.0

### Patch Changes

- 4884a47: Finish the Kendo removal: no Kendo references remain in shipped code, templates, package metadata, or live docs. One stylesheet is deliberately left alone: `explorer-app/src/lib/styles/_common.scss` keeps 12 dead `.k-*` rules because it also defines the legacy `.mj-btn` block, which `check:ui-buttons` grades the moment the file is touched; that block's removal is a separate migration.

  Kendo was already gone from the dependency graph — zero `@progress/kendo*` entries in any `package.json`, zero TypeScript imports. What was left was residue, and some of it was not inert:

  **Dead code and styles removed**
  - 82 `.k-*` CSS rules across 21 files. Nothing has defined those classes since the removal, so every one of them was a no-op.
  - `li.k-drawer-item.k-level-0` was still being queried in `MJExplorerAppComponent` and `InitializationService` to auto-select the first nav item when landing on `/`. The Kendo Drawer is long gone, so `querySelector` returned null and the branch did nothing — removing it is a runtime no-op. **If landing on `/` should select the first nav item, that behaviour needs reimplementing against the current shell nav; it has been silently absent since the removal.**
  - `dialog.service.ts.bak` (dead backup importing `@progress/kendo-angular-dialog`) deleted.
  - `kendo-ui-license.txt` dropped from `DistributionAssembler`'s Angular ignore list, and its now-meaningless assertion retargeted in the test.

  **Broken templates fixed** — three components still applied Kendo utility classes that no longer resolve:
  - `add-item.component` — `k-actions k-actions-end` was supplying the footer's flex row, so `.customBtn button { flex: 1 }` had no flex container. `.popup-actions` now provides it.
  - `delete-item.component` — `k-m-7.5 k-text-center` were Kendo spacing/alignment utilities (30px margin, centered) whose theme CSS left with the removal, so the confirmation copy had been rendering unstyled. Replaced with a real `.confirm-message` class.
  - `add-item` and `ng-data-context-dialog` each carried a `<div class="k-overlay">` backdrop. `mj-window` deliberately has no backdrop, so these are now unstyled empty divs — **deleted, which means both dialogs currently render with no backdrop.** Restoring one is a UX call, not a cleanup.

  **Filter payload is MJ's own type**
  `FilterOperator` / `FilterLogic` / `FilterDescriptor` / `CompositeFilterDescriptor` and their guards were already defined in `@memberjunction/core` (`generic/filters/filter.types.ts`) — `ng-filter-builder` carried a byte-equivalent duplicate set and re-exported it. The duplicate is gone; the builder and `ng-entity-viewer` import the shapes from core, and the builder exports only its own UI types.

  **API surface change (`@memberjunction/ng-filter-builder`)**: `FilterOperator`, `FilterLogic`, `FilterDescriptor`, `CompositeFilterDescriptor`, `IsCompositeFilter` and `IsSimpleFilter` are no longer re-exported. Import them from `@memberjunction/core` instead. This aligns with the repo's no-cross-package-re-exports rule.

  **Docs and comments** — 33 package READMEs listed `@progress/kendo-angular-*` packages as live dependencies (they aren't) and drew Kendo components in their mermaid diagrams; `packages/Angular/CLAUDE.md`, four guides, and ~55 source comments referenced Kendo as though it were still present. All rewritten to describe what the code actually uses.

  Historical records are deliberately untouched: `plans/`, CHANGELOGs, and dated retrospectives (`FINAL_REPORT.md`, `PIXEL_PERFECT_COMPLETE.md`, `USER_MENU_PROPOSAL.md`, timeline `PRD.md` version history) still mention Kendo, because they are records of when it was there.

- Updated dependencies [62eca59]
- Updated dependencies [4d2c52d]
- Updated dependencies [7ed32af]
- Updated dependencies [567d7b9]
- Updated dependencies [c07f654]
- Updated dependencies [9ec4dce]
- Updated dependencies [0d484c2]
- Updated dependencies [03bb8b6]
- Updated dependencies [a01e840]
- Updated dependencies [6555a44]
- Updated dependencies [0ebebfe]
- Updated dependencies [1b282a0]
- Updated dependencies [9eb002d]
- Updated dependencies [1dd1af1]
- Updated dependencies [87ac205]
- Updated dependencies [18bb8fa]
- Updated dependencies [6049806]
- Updated dependencies [63636e0]
- Updated dependencies [abb285b]
- Updated dependencies [4884a47]
- Updated dependencies [5c3d369]
- Updated dependencies [43b22f9]
- Updated dependencies [b2789ee]
- Updated dependencies [31cc053]
- Updated dependencies [2641e47]
- Updated dependencies [b332459]
- Updated dependencies [100b9c2]
- Updated dependencies [6bd8271]
- Updated dependencies [6fd9fb7]
- Updated dependencies [70b5e38]
- Updated dependencies [28cec7d]
- Updated dependencies [b68d388]
- Updated dependencies [5c4fa7c]
- Updated dependencies [8c3c8a4]
- Updated dependencies [fbbc06a]
- Updated dependencies [7ace3ee]
- Updated dependencies [2b349b9]
- Updated dependencies [d87bb40]
- Updated dependencies [c889b72]
  - @memberjunction/core@6.3.0-edge.0
  - @memberjunction/core-entities@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/ng-ui-components@6.3.0-edge.0
  - @memberjunction/ng-filter-builder@6.3.0-edge.0
  - @memberjunction/ng-notifications@6.3.0-edge.0
  - @memberjunction/ng-timeline@6.3.0-edge.0
  - @memberjunction/ng-list-management@6.3.0-edge.0
  - @memberjunction/actions-base@6.3.0-edge.0
  - @memberjunction/ng-base-types@6.3.0-edge.0
  - @memberjunction/ng-code-editor@6.3.0-edge.0
  - @memberjunction/ng-entity-action-ux@6.3.0-edge.0
  - @memberjunction/ng-export-service@6.3.0-edge.0
  - @memberjunction/ng-map-view@6.3.0-edge.0
  - @memberjunction/ng-record-changes@6.3.0-edge.0
  - @memberjunction/ng-record-merge@6.3.0-edge.0
  - @memberjunction/ng-shared-generic@6.3.0-edge.0
  - @memberjunction/communication-types@6.3.0-edge.0
  - @memberjunction/excel-addin@6.3.0-edge.0
  - @memberjunction/ng-pagination@6.3.0-edge.0
  - @memberjunction/export-engine@6.3.0-edge.0

## 6.2.0

### Minor Changes

- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- 0581392: Adds a Calendar view type to the entity viewer. It places a view's records on a day, week or month layout by a start date field and an optional end date field, both named in the view's config (`{ startFieldName, endFieldName, mode }`). A record with an end spans its days; one without sits on its start. SQL `date` fields stay on their stored day in every time zone. Weeks start on Monday. It is available for any entity with a date field and appears once the `Calendar` row in `MJ: View Types` is pushed.

  `BuildCalendarWeeks` takes an optional `weekStartsOn` (0 = Sunday, the default and the datepicker's behaviour; 1 = Monday).

- 0f04590: JSONType accessors are now live views, and JSONTypes can opt in to validation.

  **Bug fix (silent data loss).** The generated `<Field>Object` accessor parsed the JSON once and only re-serialized in its setter, so `rec.ConfigObject.Pct = 5` or `rec.ItemsObject.push(x)` edited a throwaway copy and `Save()` wrote nothing. Accessors now delegate to new `BaseEntity.GetJSONFieldObject` / `SetJSONFieldObject` (backed by `JSONFieldBinding`): in-place edits at any depth dirty the raw field and persist, no-op writes stay clean, references re-parse and detach when the raw text is replaced by `Load`/`Set`/`Revert`, and a pre-`Validate()`/`Save()` flush catches edits made through the caller's own reference after assignment.

  **`ToPlainJSON<T>`** (`@memberjunction/core`) returns a plain deep copy. `structuredClone`, `postMessage` and IndexedDB reject a live value, so `MJComputerUse` `LoadScript` and `BaseAgent.cloneSubAgentPayload` now use it (the latter falls back to a JSON clone instead of returning the original).

  **Opt-in validation (CodeGen).** `@mjValidate [warn]` on a JSONType's root interface emits a structural Zod schema and a generated `Validate()` check; JSON-Schema-style tags (`@minimum`, `@pattern`, `@format`, ...) and `@CHECK ts:(...)` / `@CHECK (SQL)` rules refine it. SQL rules are translated by the new `CodeGen: JSON Check Parser` prompt, compile-checked, and cached in `GeneratedCode` under the new `CodeGen: JSON Validators` category. Untagged JSONTypes generate exactly what they did, apart from the accessor delegation.

  Ships new metadata (prompt, template, GeneratedCode category) and two integration tests (IT99, IT100). See `guides/JSONTYPE_GUIDE.md`.

  **Hardening from local verification.** Opted-in schemas compile in non-strict packages (`z.lazy(...) as z.ZodType<T>`; MJCoreEntities builds without `strictNullChecks`, where the annotation form failed). `@CHECK ts:` expressions are type-checked at CodeGen time and skipped with an error instead of breaking the build. Enum references are prefixed. Shared helper schemas and a definition bound to both an opted-in and an untagged root are emitted once. An invalid `@pattern` is reported at CodeGen time. The test-case sandbox bounds microtasks. The translation cache key includes the value's shape (and the entity for `row.` rules). A newly translated rule is emitted in the same full run.

  **`SQLServerDataProvider.Refresh()` now really reloads.** It was a silent no-op while any save was in flight, so a caller refreshing right after a fire-and-forget save kept stale metadata. Refresh now waits (bounded) for in-flight saves, saves are counted instead of toggling one flag, and `DatabaseProviderBase.Save` resumes exactly once per suspend.

  **Entity viewer:** grid state handed to the grid and config panel is a detached copy, so reordering aggregates no longer dirties the view on Cancel.

- 7d9b179: Add 5 record form, grid, version history, and AI overlay capabilities plus human-friendly record tab/browser titles:
  1. **Bidirectional `<mj-record-links>` & Universal `<mj-record-preview-popover>` (`@memberjunction/ng-base-forms`)**:
     - Extend `<mj-record-links>` to surface both **Outgoing ("On This Record")** links from populated hard FK and polymorphic FK fields (`EntityField.EntityIDFieldName`) on the open record and **Incoming ("Linked To This")** dependent records from `GetRecordDependencies`, with direction filter tabs (`All` / `On This Record` / `Linked To This`), search, and expandable entity cards.
     - Add `<mj-record-preview-popover>` hover preview card for FK and polymorphic FK links in `<mj-form-field>` and link items in `<mj-record-links>`, displaying the target record's entity badge, display name, copyable abbreviated primary key pill, top summary fields, last-updated timestamp, and quick navigation.
  2. **Pluggable Form Toolbar Button Registry & Pre-Warmed Link Count Badge (`@memberjunction/ng-base-forms`)**:
     - Introduce `BaseFormToolbarButton` and `FormToolbarButtonRegistry` (`@RegisterClass(BaseFormToolbarButton, buttonKey)`) supporting entity-scoped, pattern-scoped, and global custom toolbar buttons with `Prewarm` / `RefreshState` / `Execute` lifecycles and priority-aware subclass overrides.
     - Pre-warm `LinkCount` and `LinksSummary` when the Links button is pinned for the current user, backed by a 30s TTL dependency cache shared with `<mj-record-links>`.
  3. **World-Class `<mj-record-changes>` Drawer & In-Form "Time Travel" Historical Version Preview (`@memberjunction/ng-record-changes` & `@memberjunction/ng-base-forms`)**:
     - Redesign `<mj-record-changes>` header to show `EntityInfo.DisplayNameOrName`, a compact copyable ID pill, a collapsible Version Labels accordion, and an interactive SVG **Activity Over Time** sparkline bar chart.
     - Add `"Preview in Form"` toggle on version cards in `<mj-record-changes>`, closing the drawer so the form is unobstructed, rehydrating all stored snapshot fields from `FullRecordJSON` onto the entity record (so calculated and dependent fields update live), and rendering a floating glassmorphic **Time-Travel Dock** in `<mj-record-form-container>`.
  4. **Live `<mj-entity-data-grid>` Row Patching & Non-Disruptive Update Pill (`@memberjunction/ng-entity-viewer`)**:
     - Subscribe `<mj-entity-data-grid>` to `MJGlobal` `BaseEntity.BaseEventCode` (`save`, `delete`, `remote-invalidate`) events matching the grid's entity.
     - Patch updated visible rows in place via `gridApi.applyTransaction({ update })` without resetting scroll, sort, or selection, and surface a non-disruptive floating pill when records are created or deleted.
  5. **Active-Record + Links Context in `<mj-chat-agents-overlay>` (`@memberjunction/ng-conversations`, `@memberjunction/ng-base-forms`, `@memberjunction/ng-explorer-core`)**:
     - Enrich `FormCompositionSnapshot` / `FormAgentContext` with `RecordState` (edit mode, dirty fields, conflict state, active time-travel preview) and `Links` (total, outgoing, incoming, top entity groups).
     - Add an `"Ask AI"` button in `<mj-form-toolbar>` that expands the `<mj-chat-agents-overlay>` workspace via `ConversationsRuntime.Instance.Bridge.RequestExpandOverlay()` and displays an **Active Record Context** pill bar in the chat overlay.
  6. **Entity Display Name + Abbreviated UUID for Record Tab Headers & Browser Titles (`@memberjunction/ng-shared`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-base-forms`)**:
     - Add `FormatEntityRecordDisplayTitle` and `ResolveRecordTabDisplayTitle` so records without a human-readable `NameField` (or whose `NameField` resolves to a raw UUID, such as `MJ: Process Run Details`) display `<Entity Display Name> · <Abbreviated UUID>` (e.g., `Process Run Details · 9FAF60…C577`) across workspace tabs, browser window titles, origin breadcrumbs, and record link/preview cards.

### Patch Changes

- a3539d2: Business-user vocabulary: surface the user's own domain nouns instead of platform jargon on the default data-browsing surfaces.
  - `EntityInfo.DisplayNamePlural` (`@memberjunction/core`): a business-friendly plural of the entity's display name ("Contacts", "Companies", "Addresses"), derived from `DisplayNameOrName` via the existing `GeneratePluralName` helper, so a per-deployment `DisplayName` override ("Member") flows through as "Members". It keeps the name's leading capital, so irregular plurals read "People" and "Children" rather than "people". Display-only; never a lookup key. Unit-tested.
  - Entity viewer, grid, and cards empty states now say "No Contacts to display" instead of "No records found" / "No data to display", falling back to the generic copy when no entity is in scope.
  - Data Explorer: the word "entity" is translated out of the default data-browsing app (both search placeholders, the sidebar's "Record Types" heading, loading text, counts, filter pill, empty states, recent section). Bindings, CSS classes, and agent-tool contracts are untouched.
  - Sharing Center: section headings show friendly labels ("Dashboards", "Artifacts", "Rules") via a display-only label map. The underlying `DomainName` stays as-is because it is the lookup key that drives Revoke, audit mapping, and icon selection. Unmapped custom domains have a trailing " Permissions" stripped. Sections are sorted by the label the user reads.
  - User Routines: softened the editor loading text.

  Ported from #3043 (the runtime, no-migration half). The stored `Entity.DisplayNamePlural` column, its CodeGen completion, and the non-English plural seam are tracked separately.

- f2248d5: Context tokens, the caller's time zone, and provider threading for dashboard parts.
  - `@memberjunction/core` adds the context-token module: the closed `ContextToken` list, `PropertyDefault`, `UserViewProperty`, `ResolvePropertyDefault` / `ResolveContextToken` (user tokens; date tokens worked out in an IANA zone with Monday or Sunday week starts and day to year offsets), `ValidatePropertyDefault`, `IsValidTimeZone` and `GetLocalTimeZone`. `RunViewParams` and `RunQueryParams` gain a server-only `TimeZone`. Nothing reads them yet.
  - `GraphQLDataProvider` sends the runtime's IANA zone as `x-mj-timezone` on every HTTP request; MJServer validates it into `UserPayload.TimeZone`, and the view and query resolvers pass it on as `TimeZone`. An absent or invalid header leaves it unset (UTC).
  - The dashboard viewer hands its `Provider` to the parts it creates, the View, Query and Artifact parts pass it to their viewers, and the query viewer, its grid and info panel, and the entity viewer's recycle bin read through it. With no `Provider` set, behaviour is unchanged.
  - `SERVER_ONLY_RUN_VIEW_PARAMS` / `StripServerOnlyRunViewParams` name the run fields only server code sets. The REST view routes strip them from the request body, and the route's entity name now wins over an `EntityName` in the body (before, the body could replace it and skip the entity allowlist check).
  - **Deployments:** browser requests now carry an `x-mj-timezone` header. MJAPI's CORS setup reflects requested headers, so it needs nothing, but a proxy or gateway that pins `Access-Control-Allow-Headers` must add `x-mj-timezone`, or browser preflights will fail.

- e1fd4c1: fix: a date-only column renders as its stored calendar day in grids, cards, the record detail panel, aggregates, the aggregate panel, the view-config preview, the IS-A related card and the FK dropdown, not the previous day

  A SQL `date` column arrives as UTC midnight, and every display path except the form field (fixed in #4177) formatted it in the reader's local zone, so a stored 2026-11-20 read as Nov 19 for everyone west of Greenwich and 2026-01-01 read as the previous year. The form and the list disagreed on the same row. `@memberjunction/core` now exports `IsDateOnlySQLType` and `FormatDateOnly`, its own `FormatValue` uses them for `date` types, and the grid, cards, detail panel, entity card and view-config preview branch on the field's declared SQL type. A `datetime` or `datetimeoffset` column is an instant and keeps local rendering with its time. `ng-entity-viewer` also exports `AggregateFieldName` and `AggregateField`, which read the column out of a single-field aggregate such as `MIN(IntakeDate)`, and the aggregate panel gains an optional `Entity` input: with it bound, a date aggregate renders as its day instead of the raw ISO string the wire carries, while a `COUNT` over a date column still renders as the count. A timestamp aggregate that arrives as that ISO string now renders in local time in grid cards rather than as the wire text. In `ng-base-forms`, the IS-A related card and the FK dropdown cells branch on the column's SQL type the same way. Closes MJ#4210.

- a3d6182: fix: a date-only (SQL `date`) column reads as its stored day in the query viewer, the record change history and restore preview, and the timeline, and exports as `YYYY-MM-DD`

  These paths still formatted a calendar day, which arrives as UTC midnight, in the reader's local zone, so a stored 2026-10-01 read as Sep 30 west of Greenwich: as "Sep 30, 2026" in a query viewer cell and row detail, as "Sep 30, 2026, 7:00 PM" in the change history, and in a "September 30" timeline segment. The query viewer now branches on `IsDateOnlySQLType` and formats with `FormatDateOnly`, and the row detail no longer adds an "hours ago" suffix to a day. The change history and the restore preview share one formatter, so a date-only field shows its day with no time, and the restore preview's live value for a date field is no longer blank. The timeline carries a date-only event as local midnight of its stored day, so its segments and labels land on that day. The export engine gains a `dateonly` column type: CSV and JSON write ISO 8601 `YYYY-MM-DD`, and Excel writes a date cell on the stored day. The entity grid and the query viewer mark SQL `date` columns with it, and the query viewer's export columns now set `dataType` (they set an ignored `type` key before).

  The entity viewer's Timeline view now reads its date field the same way: its rows are plain objects with no entity metadata, so the renderer hands the timeline group the entity (`TimelineGroup.EntityInfo`, used when a record carries none) and drops the time from the card date for a date-only field. The restore preview decides whether a field changed by value, not by its display string, so a timestamp that moved by under a minute is no longer reported unchanged and a snapshot day matches the same live day. The fallback export for Cards, Map and Timeline (the view workspace and Explorer's view resource) types its columns as the grid does, through a shared `ExportColumnTypeForSQLType`, so a date-only field exports as its day there too. The export engine writes a `dateonly` value whose leading `YYYY-MM-DD` is not a real day (`2026-13-45`, `2026-02-30`) as its original text instead of "Invalid Date" or a rolled-over day. The mobile app's entity explorer shows a date-only field in card subtitles and the record detail as its stored day. Closes MJ#4966.

- beacbb2: fix(ng-entity-viewer): Configure View "Save" on the default view no longer silently drops Smart/Traditional filters

  Fixes #4220. In the Data Explorer, opening **Configure View → Filters** while the entity's default (unsaved) view was selected, setting a Smart Filter prompt or building a Traditional Filter, and clicking **Save** did nothing visible: no view was created, no error shown, the grid stayed unfiltered. Data Explorer lands users on the default view, so this was the first thing a new user hit.
  - **A default-view Save that carries a filter now creates a named view.** The config panel always emitted `SmartFilterEnabled` / `SmartFilterPrompt` / `FilterState`; `OnSaveDefaultViewSettings` discarded them, because the `default-view-setting/<Entity>` user setting it writes is an `IGridState` with nowhere to put a filter. Such a save is really a view creation missing a name, so it now stages the panel's full configuration and opens the quick-save dialog to collect one, then routes through `OnSaveView` → `persistNewView`. Because it rejoins the normal save path, hosts that own their own persistence (`AutoSaveView` false) receive `SaveViewRequested` with the filter intact rather than a `SaveDefaultsRequested` that would drop it. A Save with no filter still writes the per-user preference exactly as before.
  - **The quick-save path no longer discards a smart filter.** `executeQuickSave` hard-coded `SmartFilterEnabled: false` and `SmartFilterPrompt: ''` when building its `ViewSaveEvent`, so a smart filter was lost on that route too, independently of the default-view bug.
  - **The name prompt suggests a name.** A smart filter describes the view better than anything generated, so the prompt becomes the name (`Accounts — active west coast accounts`, elided past 60 characters); a traditional filter gets `Accounts — Filtered`. The field is focused with its text selected, so the suggestion is one click to accept and one keystroke to replace. `QuickSaveDialogComponent` gains a `SuggestedName` input, which is ignored when editing an existing view.
  - **The dialog's "Customize columns, filters & sorting…" escape hatch keeps the filter.** The config panel resets its filter state whenever it opens without a `ViewEntity`, so returning to it from the name prompt would have dropped the filter that had just been configured — the same failure this fix exists to remove. `ViewConfigPanelComponent` gains `PendingNewViewFilterState`, `PendingNewViewSmartFilterEnabled` and `PendingNewViewSmartFilterPrompt`, alongside the `PendingNewView*` inputs already used for name, description and sharing, and reopens in the matching filter mode (traditional or smart). `ExternalFilterState` can't do this job: the staged filter is the same object the panel is already bound to, so the input never registers a change. This also repairs the pre-existing quick-save → Customize round trip, where a smart filter was lost the same way.
  - Abandoning the name prompt, or switching the workspace to a different entity, discards the staged configuration, so an abandoned filter cannot surface on the next save.
  - If the save fails or a host cancels it via `BeforeViewSave`, the name prompt reopens with the staged filter intact so the user can retry or cancel. `ViewWorkspaceComponent.OnSaveView` (and its deprecated `onSaveView` alias) now resolves `true`/`false` to report whether the view was saved.

- 2d4bf8d: Grid exports now carry the columns the grid shows, and "Send Message" is offered only for entities that support communication.
  - `EntityDataGridComponent.GetExportColumns()` (now public) reads the rendered AG Grid columns: on-screen order, visible columns only, on-screen headers, entity field spelling. It used to read the host-declared `Columns`, so a grid drawn from a saved grid state, or with a column the user had dragged, exported a different column set in a different order. The row-number and width-filler columns are left out. Columns no longer carry grid pixel widths, which Excel read as characters; Excel auto-fits them instead.
  - The workspace toolbar's Export uses the active renderer's columns through the new optional `IViewRenderer.GetExportColumns()` (implemented by the grid renderer, exposed as `EntityViewerComponent.GetExportColumns()`). For view types without a column layout it falls back to the view's saved columns, now sorted by `orderIndex`, headed by the user's rename, and matched to entity fields regardless of case. Settings for fields that no longer exist, and fields the user is denied read access to, are dropped, as the grid drops them.
  - "Send Message", in the toolbar and in the overflow menu, now shows only when the entity has an active Entity Communication Message Type (read from the `CommunicationEngineBase` instance for the grid's provider). Before, the overflow item appeared on every entity whenever a row was selected. Nothing in `ng-entity-viewer` handles `CommunicationRequested` yet, so hosts that show the button still own the dialog.
  - The grid's entity-action auto-load also reads `EntityActionEngineBase` for the grid's provider instead of the global singleton.

- 6c92b0d: Fix a test fixture type error (`EntityIDFieldName: null`) that broke `test:types` on `next` after #5953.
- 555a3f3: Add the Excel add-in's first release: a unified **Export ▾** toolbar menu across entity grids (both `(Default)` entity views and saved views) and query results grids offers **Open in Excel** alongside snapshot export, downloading a connected workbook that holds no rows and fills, in Excel, with what the person who opens it can see. Inside Excel, the MemberJunction task pane supports connecting to any MemberJunction server (via Office Dialog sign-in or external-browser encrypted connection-code handoff), browsing Applications, Entities, Saved Views, and Query Categories/Saved Queries with parameters directly from any workbook, and managing/refreshing all connected worksheets. New packages `@memberjunction/excel-addin` (workbook contract, typed `ExcelAddin.*` Remote Operations, encrypted sign-in handoff, the add-in pane) and `@memberjunction/excel-addin-server` (a Server Extension that serves the add-in and a per-host manifest, plus the operations' server bodies). Excel signs in through Explorer's new `office/connect` page, which Explorer renders on its own like the OAuth callback, and holds a per-user API key scoped to `view:run` and `query:run`. Off until a host configures the `ExcelAddinServerExtension`; see `guides/EXCEL_ADDIN_GUIDE.md`.
- c7418dc: Deleting a record in Explorer no longer leaves its form open on a blank record.
  - **The record's tab closes and you go back to where you opened it from**: the view (with its filters and position), the parent record, or the page you came from. A record loaded straight from a URL, with nowhere to go back to, lands on the Home dashboard (or the app's landing page when there is no Home app).
  - **The Data Explorer's preview panel closes and its grid reloads.** The deleted row drops out without losing your page or sort, and returning from the deleted record's tab can't reopen the preview on it.
  - **The Recycle Bin count updates** on any grid showing that entity, whether the record was deleted in this session or by someone else.
  - **Every other tab showing the record closes too**, however it was deleted: its form, a custom form, a grid row, or any other `BaseEntity.Delete()` in the session.
  - **Browser Back doesn't reopen it.** The deleted record's history entry is replaced.
  - **No crumb leads back to it.** A record opened from inside the deleted one now returns to where the deleted record itself came from.
  - **Deleted by someone else**: the tab stays open with a banner saying so, and a Close button, rather than vanishing while you read it.

  New exports: `NavigationService.OpenHomeDashboard()`; `ViewWorkspaceComponent.RefreshInPlace()`; `TabService.MarkRecordUrlForReplacement` / `ConsumeRecordUrlReplacement`; and `GetDeletedRecordFromEvent`, `RecordTabShowsRecord`, `RecordIdentityMatches`, `NormalizeRecordIdForMatch`, `RemoveDeletedRecordFromOrigin`, `OriginHasReturnTarget` and `OriginToTabConfiguration` from `@memberjunction/ng-shared`.

- 42df19d: Explorer surfaces stop reporting state the server never sent:
  - A client holding a metadata snapshot keeps serving it when the metadata status check cannot reach the server (connection refused, DNS failure, offline, or a gateway/timeout status), instead of failing with "System Error". Only a transport failure degrades this way (`IsTransportError` in `@memberjunction/core`; `SafeGraphQLError.IsTransportFailure` carries the verdict past the GraphQL error sanitizer); a server that answered — an access denial, a validation rejection — propagates as before.
  - A run the server force-failed no longer keeps spinning, and an agent run that ended by asking the user a question (AwaitingFeedback) or is parked on a workflow (Paused) is no longer painted as a failure.
  - A dashboard no longer reports 0% for a run of successes, and global search reports incomplete results through `EntitySearchProvider.OnIncompleteResults` and the log instead of dropping them silently (no UI shows the report yet).
  - An app with more than 1000 entities shows all of them, and an unwarmed template cache no longer crashes the form that fixes it.
  - Opening a record works on entities whose primary key is not called `ID`.
  - List membership filters run on PostgreSQL for uuid and integer keys (`ListMembershipFilter` in `@memberjunction/core`).
  - List sources resolve every match as the acting user, not the entity's UserViewMaxRows page.
- d67c8c0: Reveal hover-gated row actions on keyboard focus, and stop a card collapsing under
  its own content.
  - `view-selector` and `home-dashboard` gated row/pin actions on `:hover` alone. At
    `opacity: 0` they were pointer-only — invisible to a tabbing keyboard user and
    unreachable without a mouse. Added `:focus-within`.
  - `ps-catalog` cards had no `flex-shrink: 0`. The default shrink compressed the guide
    card below its own content at 1280x720 (46px vs 166px) and the overflow landed
    _behind_ the `position: relative` gallery cards, making filter chips genuinely
    unclickable.

  Note: roughly 20 other stylesheets still gate row actions on `:hover` alone. Not
  addressed here — worth a dedicated sweep.

- 0c634ba: Fix Explorer console errors: grant UI role create/update permissions on MJ: User Record Logs and guard RecentAccessService.LogAccess, emit Conversations$ synchronously on optimistic SaveConversation updates and run change detection on conversation rename/creation callbacks to prevent NG0100, fall back to user-settings persistence in EntityViewerComponent when UserCanEdit is false on a loaded UserView, and hide/omit Deprecated and Disabled entity fields in MjFormFieldComponent and AngularClientGeneratorBase.
- af9269e: Fix View Studio so switching from New Saved View to Personal Default Layout no longer overwrites the selected view, preserve declared view properties on Save-as-New, surface view save/delete/duplicate failures as error notifications, and align Custom SQL editing authorization with server-side Owner validation while allowing non-Owners to disable an existing Custom SQL override. (#6037)
- f215220: Record forms on a phone (<= 768px). The section rail becomes a single section picker that opens a searchable bottom sheet listing the first-class sections and the More folder's children; the sheet's search is cleared when a row is picked or the sheet is closed. The form toolbar auto-hides behind an [Edit | ...] pill in Read Mode, with per-entity and global "pin toolbar open" preferences stored in `UserInfoEngine` (`mj.form.toolbar.visibility`); hiding the toolbar on one form only unpins that entity, and focus moves between the pill and the toolbar's hide chevron when they swap. Desktop keeps the full toolbar. An entity with a custom view keeps it at phone width, and the standard-form switch moves into the toolbar's View sheet (honouring `ShowFormModeSwitch`) instead of rendering as a strip. Related-grid toolbars stay on one row and empty states are no longer clipped. `FormChromeCoordinator.Apply` keeps a More child active across a re-resolve instead of snapping back to the first group.
- 50241c8: fix(ng-entity-viewer): the entity grid's Merge button does something.

  `MergeRecordsRequested` had no subscriber anywhere and the record-merge panel never called `MergeRecords`, so merging was reachable only from Knowledge Hub's duplicate review. The grid view renderer now hosts the panel in `mj-dialog`, lets the user choose which record survives, previews how many linked records would move to it, and merges two selected rows — offered only where the entity allows merge and the user can both update and delete. Fields the ORM will not write (keys, `AllowUpdateAPI = 0`, timestamps) are read-only in the comparison. IS-A records are refused with an explanation, on the client and in `MergeRecords` itself: the merge re-points only the keys that target the merged entity, and the loser's delete would follow the shared key into subtype or parent rows whose references never moved.

  `mj-explorer-entity-data-grid` re-emits the same event rather than leaving a button that does nothing.

- fc24fc4: Stop `mj-entity-data-grid` computing a saved view's AGGREGATES against an entity they do not belong to. `buildAgColumnDefs()` already refuses a column state matching no field of the current entity (MemberJunction/MJ#4244), but nothing refused that same state's aggregates — and because they are raw SQL expressions carrying their own labels, the symptom is not a blank grid but a plausible number under someone else's label: `COUNT(*)` evaluates against any entity, so a card reading "Open Orders" rendered a real count of whatever the grid was actually showing. `buildCurrentGridState()` then carried the foreign config forward, so one column resize persisted the wrong aggregates into the new entity's own saved view. A single `gridStateDescribesCurrentEntity()` check now gates the aggregates fallback, the adoption in `onGridStateChanged()`, and the captured state, reusing the column-list evidence `buildAgColumnDefs()` already computes rather than parsing the SQL. A state with no `columnSettings` is no evidence either way and is still trusted, and an explicit `[AggregatesConfig]` still always wins. A refusal also no longer erases the loaded view's own aggregates on capture: when a grid bound directly with a saved-view `[Params]` refuses a foreign state, the captured state keeps the view record's aggregates instead of writing none, while any state that was not refused captures exactly as before.
- 6207578: Fix `mj-entity-data-grid` rendering **zero columns** when a stale grid state names none of the current entity's fields (MemberJunction/MJ#4244). One `<mj-entity-viewer>` rebound from entity A to entity B carried A's `columnSettings` into B's grid; `buildAgColumnDefsFromGridState()` drops every setting whose field the entity lacks, and `buildAgColumnDefs()` took the resulting empty array as the answer — so the grid loaded its rows and reported the right row count while rendering no header and no cells, with no error and no console warning. A grid-state result of zero columns is now treated as _no usable state_ and falls through to the column model and then to generation from entity metadata, the same floor `generateAgColumnDefs()` already applies to an entity with no `DefaultInView` fields. A state that matches at least one field is still honoured in full, so a saved view's column order and visibility continue to win. `EntityViewerComponent` also stops being the source of such a state: its `Entity` setter already dropped the per-view-type config map, the sort state, the loaded view record and the cached renderer instances on an entity change, but not the canonical `_gridState` that `resolveCanonicalGridState()` prefers over the new entity's own saved view. A grid state the viewer CAPTURED from the renderer is now dropped with the rest, which also closes the partial-overlap case the grid cannot detect — two entities sharing some field names previously rendered a silently truncated column set. A host-supplied `[GridState]` is deliberately left alone.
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

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 718b01c: - Suppress auto-appended related entity sections on custom-layout forms (`MJAIAgentFormComponentExtended`, `MJAIAgentSessionFormComponentExtended`, `MJAIPromptFormComponentExtended`, `MJAIPromptRunFormComponentExtended`, `MJActionFormComponentExtended`, `MJEntityActionFormComponentExtended`, `MJQueryFormComponentExtended`, and `MJTemplateFormComponentExtended`) by overriding `OwnsEntireFormBody` to return `true`.
  - Fix `NG0100: ExpressionChangedAfterItHasBeenCheckedError` on `MJAIAgentRunFormComponentExtended` (`OnPush`) by marking the view for check when `loadRunTree`, `loadAgent`, and `loadCostMetrics` mutate bound component state.
  - Exclude untouched non-Active (`Deprecated`/`Disabled`) fields from `GraphQLDataProvider.Save()` on `Create` so `entity.Get` is not called on untouched deprecated fields (such as `ArtifactID`, `ArtifactVersionID`, and `SuggestedResponses` on `MJ: Conversation Details`).
  - Move diagnostic browser console logs across metadata cache pre-validation, dataset status coalescing, fire-and-forget mutations, workspace bootstrap, agent client sessions, conversation agent routing, conversation streaming, and message input into `LogStatusEx({ ..., verboseOnly: true })`, while keeping the startup GraphQL setup summary log always visible.
  - Add polymorphic foreign key (`EntityField.EntityIDFieldName`) smart link rendering across `<mj-form-field>` (read-mode clickable entity icon + resolved record name + raw ID badge, edit-mode FK autocomplete picker scoped to the sibling `EntityID` field's target entity, and automatic coercion of generated `Type="textarea"` polymorphic `RecordID` fields to `'textbox'`) and `<mj-entity-data-grid>`, `<mj-entity-cards>`, and `<mj-entity-record-detail-panel>` (batch-resolved target record names via `GetEntityRecordNames` and clickable record navigation links, strictly gated on `EntityField.EntityIDFieldName` metadata with no heuristic fallback).
  - Populate `EntityField.EntityIDFieldName` metadata across 45 polymorphic FK fields on 41 core entities (`metadata/entities/.polymorphic-fk-entity-fields.json`).
  - Add cross-tab and cross-session live form auto-refresh in `MjRecordFormContainerComponent` & `GraphQLDataProvider`: generate a unique per-tab runtime `sessionId` so multi-tab edits broadcast across tabs, automatically reload open read-mode forms when a record is saved remotely, pulse-highlight changed `<mj-form-field>` elements for 2.5s, and display a non-intrusive slide-in update pill (with a manual "Reload" action if the user is actively editing).
- 374b1a4: Properties on user views (#4789, A14): a view can declare named, typed inputs, each of which adds one predicate on a field when a run gives it a value or it has a default. A property whose `AllowOverride` is false can be set only by server code. A view without properties runs, saves and caches exactly as before.
  - `@memberjunction/core`: `RunViewParams.Properties` (values a client may set) and `RunViewParams.ServerProperties` (server only; added to `SERVER_ONLY_RUN_VIEW_PARAMS`, so the REST view routes strip it). New `viewProperties` module: `ValidateUserViewProperties` (save-time checks), `ResolveViewPropertyValues` (value from server values, then client values, then the default; refuses unknown names, a client value for a locked property, a wrong type, and a required property with no value, each naming the property) and `BuildViewPropertyFilter` (typed literals through the platform dialect; `IN` takes a list). Both properties maps are part of the result-cache fingerprint and of `RunViewParams.Equals`. In the browser a run carrying properties is never merged with other callers' runs, never cached locally, and never sent through the cache-check transport (which carries dynamic runs only). `IsPropertyValueOfType` is exported from the context-token module.
  - `@memberjunction/core-entities`: `MJUserViewEntityExtended.Validate()` checks the view's `Properties`.
  - `@memberjunction/generic-database-provider`: a stored view's property predicates are ANDed after the view's own clause and `ExtraFilter`, screened, and field-security checked; row-level security applies on top unchanged. Before the cache lookup the provider works out the values (token defaults with the context user and the run's `TimeZone`, UTC when none), so the server cache keys on what the run uses; a run it would refuse skips the cache and is refused with its message.
  - `@memberjunction/server`: `RunViewByIDInput`, `RunViewByNameInput` and `RunViewGenericInput` accept `Properties` (JSON). No input accepts `ServerProperties`. `RunViewByID` / `RunViewByName` now return the provider's `ErrorMessage`.
  - `@memberjunction/graphql-dataprovider`: sends `Properties` on stored-view runs; throws for `Properties` on a dynamic run or any `ServerProperties`.
  - `@memberjunction/ng-entity-viewer`: a view with properties is run by its ID with the new `Properties` input, for every view type, paging, the count and the export; a read-only chip row lists each property (a locked one reads "set by server") and shows a refusal. The view config panel gets a Properties tab (add, edit and remove properties: name, type, description, default as a fixed value or a token with an offset, required, allow override, target field and operator), and the workspace saves them onto the view.
  - `@memberjunction/integration-test-suite`: IT136, `view-properties-client` (VP1–VP5, client transport).

- 8766e99: A view resource now reloads when rows of its entity change: a local save or delete, or a server-side write announced as `remote-invalidate` (for example a record clone). Bursts of changes are debounced into a single reload, which keeps the user's page, sort and filters (new `EntityViewerComponent.RefreshInPlace()`; `Refresh()` still starts at page 1).

  Cost: any local save or delete of a record, and any `remote-invalidate`, reloads every open view tab of that entity, background tabs included, so a user with several tabs on a busy entity sends one reload per tab per burst of changes. A refresh that arrives while a view is loading waits for that load, then reloads the same page.

- Updated dependencies [0d81c53]
- Updated dependencies [abf8778]
- Updated dependencies [622f166]
- Updated dependencies [1419ba7]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [e97d95c]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [a50948e]
- Updated dependencies [2552b1e]
- Updated dependencies [25bb295]
- Updated dependencies [432cb73]
- Updated dependencies [3080e83]
- Updated dependencies [4c6a28b]
- Updated dependencies [c93c0f8]
- Updated dependencies [6c36fb6]
- Updated dependencies [0eeb89d]
- Updated dependencies [ecf36eb]
- Updated dependencies [cc36de5]
- Updated dependencies [9cb815b]
- Updated dependencies [709de1a]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [1d6e3e8]
- Updated dependencies [d2db108]
- Updated dependencies [dfe40a4]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [d538c14]
- Updated dependencies [a3539d2]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [f7a43b2]
- Updated dependencies [0581392]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [7be1684]
- Updated dependencies [21f9e15]
- Updated dependencies [1090caa]
- Updated dependencies [c8c48e1]
- Updated dependencies [f2248d5]
- Updated dependencies [81aea34]
- Updated dependencies [7384dd6]
- Updated dependencies [6849b00]
- Updated dependencies [67f6c85]
- Updated dependencies [ac9b00b]
- Updated dependencies [eb3a8d3]
- Updated dependencies [5465489]
- Updated dependencies [3bace5a]
- Updated dependencies [88e6902]
- Updated dependencies [83486cf]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [e1fd4c1]
- Updated dependencies [a3d6182]
- Updated dependencies [4248fb3]
- Updated dependencies [e1dd673]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [8b62f8c]
- Updated dependencies [d122a41]
- Updated dependencies [490cd8d]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [0ff7523]
- Updated dependencies [520bd09]
- Updated dependencies [d86bcbc]
- Updated dependencies [555a3f3]
- Updated dependencies [307da67]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [0ab85d7]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [7316ac3]
- Updated dependencies [2274f42]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [e225ece]
- Updated dependencies [1cb1d52]
- Updated dependencies [f26084f]
- Updated dependencies [db39145]
- Updated dependencies [f48dffc]
- Updated dependencies [41c2c08]
- Updated dependencies [630bb88]
- Updated dependencies [e69634e]
- Updated dependencies [6779eed]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [29b6ec3]
- Updated dependencies [44faf83]
- Updated dependencies [17cc774]
- Updated dependencies [dae1d31]
- Updated dependencies [bfd67c6]
- Updated dependencies [80905a1]
- Updated dependencies [4c97994]
- Updated dependencies [397ae9a]
- Updated dependencies [08b3d7b]
- Updated dependencies [7e72c86]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [5e1e343]
- Updated dependencies [8420f36]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [66fd011]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [509d2aa]
- Updated dependencies [68f5c01]
- Updated dependencies [196160a]
- Updated dependencies [5513c2a]
- Updated dependencies [90829e3]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [bea2386]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [920bef8]
- Updated dependencies [60bd774]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [ac18db8]
- Updated dependencies [35da130]
- Updated dependencies [5b41d48]
- Updated dependencies [4b9542c]
- Updated dependencies [28c92e0]
- Updated dependencies [5f707d1]
- Updated dependencies [369e229]
- Updated dependencies [ba00ac7]
- Updated dependencies [8a5d2c0]
- Updated dependencies [d13cf6b]
- Updated dependencies [aca4317]
- Updated dependencies [d52f9ba]
- Updated dependencies [ec97ad4]
- Updated dependencies [0e5a4cd]
- Updated dependencies [291485d]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [718b01c]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
- Updated dependencies [da449bb]
- Updated dependencies [57fea6a]
- Updated dependencies [374b1a4]
- Updated dependencies [2c590b0]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
- Updated dependencies [2854a2e]
- Updated dependencies [b0b2cc9]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/actions-base@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/ng-shared-generic@6.2.0
  - @memberjunction/communication-types@6.2.0
  - @memberjunction/ng-ui-components@6.2.0
  - @memberjunction/export-engine@6.2.0
  - @memberjunction/ng-record-changes@6.2.0
  - @memberjunction/ng-timeline@6.2.0
  - @memberjunction/excel-addin@6.2.0
  - @memberjunction/ng-export-service@6.2.0
  - @memberjunction/ng-notifications@6.2.0
  - @memberjunction/ng-code-editor@6.2.0
  - @memberjunction/ng-entity-action-ux@6.2.0
  - @memberjunction/ng-filter-builder@6.2.0
  - @memberjunction/ng-list-management@6.2.0
  - @memberjunction/ng-base-types@6.2.0
  - @memberjunction/ng-map-view@6.2.0
  - @memberjunction/ng-record-merge@6.2.0
  - @memberjunction/ng-pagination@6.2.0

## 6.2.0-edge.8

### Patch Changes

- f215220: Record forms on a phone (<= 768px). The section rail becomes a single section picker that opens a searchable bottom sheet listing the first-class sections and the More folder's children; the sheet's search is cleared when a row is picked or the sheet is closed. The form toolbar auto-hides behind an [Edit | ...] pill in Read Mode, with per-entity and global "pin toolbar open" preferences stored in `UserInfoEngine` (`mj.form.toolbar.visibility`); hiding the toolbar on one form only unpins that entity, and focus moves between the pill and the toolbar's hide chevron when they swap. Desktop keeps the full toolbar. An entity with a custom view keeps it at phone width, and the standard-form switch moves into the toolbar's View sheet (honouring `ShowFormModeSwitch`) instead of rendering as a strip. Related-grid toolbars stay on one row and empty states are no longer clipped. `FormChromeCoordinator.Apply` keeps a More child active across a re-resolve instead of snapping back to the first group.
- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/actions-base@6.2.0-edge.8
  - @memberjunction/ng-base-types@6.2.0-edge.8
  - @memberjunction/ng-code-editor@6.2.0-edge.8
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.8
  - @memberjunction/ng-export-service@6.2.0-edge.8
  - @memberjunction/ng-filter-builder@6.2.0-edge.8
  - @memberjunction/ng-list-management@6.2.0-edge.8
  - @memberjunction/ng-map-view@6.2.0-edge.8
  - @memberjunction/ng-notifications@6.2.0-edge.8
  - @memberjunction/ng-record-changes@6.2.0-edge.8
  - @memberjunction/ng-record-merge@6.2.0-edge.8
  - @memberjunction/ng-shared-generic@6.2.0-edge.8
  - @memberjunction/ng-timeline@6.2.0-edge.8
  - @memberjunction/communication-types@6.2.0-edge.8
  - @memberjunction/excel-addin@6.2.0-edge.8
  - @memberjunction/ng-ui-components@6.2.0-edge.8
  - @memberjunction/ng-pagination@6.2.0-edge.8
  - @memberjunction/export-engine@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- 555a3f3: Add the Excel add-in's first release: a unified **Export ▾** toolbar menu across entity grids (both `(Default)` entity views and saved views) and query results grids offers **Open in Excel** alongside snapshot export, downloading a connected workbook that holds no rows and fills, in Excel, with what the person who opens it can see. Inside Excel, the MemberJunction task pane supports connecting to any MemberJunction server (via Office Dialog sign-in or external-browser encrypted connection-code handoff), browsing Applications, Entities, Saved Views, and Query Categories/Saved Queries with parameters directly from any workbook, and managing/refreshing all connected worksheets. New packages `@memberjunction/excel-addin` (workbook contract, typed `ExcelAddin.*` Remote Operations, encrypted sign-in handoff, the add-in pane) and `@memberjunction/excel-addin-server` (a Server Extension that serves the add-in and a per-host manifest, plus the operations' server bodies). Excel signs in through Explorer's new `office/connect` page, which Explorer renders on its own like the OAuth callback, and holds a per-user API key scoped to `view:run` and `query:run`. Off until a host configures the `ExcelAddinServerExtension`; see `guides/EXCEL_ADDIN_GUIDE.md`.
- 42df19d: Explorer surfaces stop reporting state the server never sent:
  - A client holding a metadata snapshot keeps serving it when the metadata status check cannot reach the server (connection refused, DNS failure, offline, or a gateway/timeout status), instead of failing with "System Error". Only a transport failure degrades this way (`IsTransportError` in `@memberjunction/core`; `SafeGraphQLError.IsTransportFailure` carries the verdict past the GraphQL error sanitizer); a server that answered — an access denial, a validation rejection — propagates as before.
  - A run the server force-failed no longer keeps spinning, and an agent run that ended by asking the user a question (AwaitingFeedback) or is parked on a workflow (Paused) is no longer painted as a failure.
  - A dashboard no longer reports 0% for a run of successes, and global search reports incomplete results through `EntitySearchProvider.OnIncompleteResults` and the log instead of dropping them silently (no UI shows the report yet).
  - An app with more than 1000 entities shows all of them, and an unwarmed template cache no longer crashes the form that fixes it.
  - Opening a record works on entities whose primary key is not called `ID`.
  - List membership filters run on PostgreSQL for uuid and integer keys (`ListMembershipFilter` in `@memberjunction/core`).
  - List sources resolve every match as the acting user, not the entity's UserViewMaxRows page.
- af9269e: Fix View Studio so switching from New Saved View to Personal Default Layout no longer overwrites the selected view, preserve declared view properties on Save-as-New, surface view save/delete/duplicate failures as error notifications, and align Custom SQL editing authorization with server-side Owner validation while allowing non-Owners to disable an existing Custom SQL override. (#6037)
- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- Updated dependencies [1419ba7]
- Updated dependencies [c93c0f8]
- Updated dependencies [ecf36eb]
- Updated dependencies [91cba84]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c8c48e1]
- Updated dependencies [3bace5a]
- Updated dependencies [f4cd5fb]
- Updated dependencies [555a3f3]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [f65fec7]
- Updated dependencies [0fb3649]
- Updated dependencies [4c0eaec]
- Updated dependencies [6779eed]
- Updated dependencies [397ae9a]
- Updated dependencies [89a5b59]
- Updated dependencies [4ef13d6]
- Updated dependencies [8b90b41]
- Updated dependencies [509d2aa]
- Updated dependencies [9a2d7cc]
- Updated dependencies [36a3f9e]
- Updated dependencies [4b9542c]
- Updated dependencies [ba00ac7]
- Updated dependencies [aca4317]
- Updated dependencies [da449bb]
- Updated dependencies [b0b2cc9]
  - @memberjunction/actions-base@6.2.0-edge.7
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/excel-addin@6.2.0-edge.7
  - @memberjunction/ng-export-service@6.2.0-edge.7
  - @memberjunction/ng-list-management@6.2.0-edge.7
  - @memberjunction/ng-shared-generic@6.2.0-edge.7
  - @memberjunction/ng-code-editor@6.2.0-edge.7
  - @memberjunction/ng-base-types@6.2.0-edge.7
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.7
  - @memberjunction/ng-map-view@6.2.0-edge.7
  - @memberjunction/ng-notifications@6.2.0-edge.7
  - @memberjunction/ng-record-changes@6.2.0-edge.7
  - @memberjunction/ng-record-merge@6.2.0-edge.7
  - @memberjunction/communication-types@6.2.0-edge.7
  - @memberjunction/ng-filter-builder@6.2.0-edge.7
  - @memberjunction/ng-timeline@6.2.0-edge.7
  - @memberjunction/ng-ui-components@6.2.0-edge.7
  - @memberjunction/ng-pagination@6.2.0-edge.7
  - @memberjunction/export-engine@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

- cc36de5: Add Alternate Base Views (MJ Canon Layer 1): allow entities to register governed SQL views (`MJ: Entity Alternate Base Views`) that maintain 100% column parity with the canonical `BaseView` while returning curated row subsets (such as `Active` members or `Open` orders), with full support across `RunView`, `RunViews`, `BaseEngine`, `LocalCacheManager`, `CodeGen` column-parity validation, `QueryEntity.AlternateBaseViewID` lineage extraction, `QueryGen`, `Lists`, `DataContext`, `GetEntityDetails`, and `MJExplorer` Data Explorer / Entity Viewer.
- 0581392: Adds a Calendar view type to the entity viewer. It places a view's records on a day, week or month layout by a start date field and an optional end date field, both named in the view's config (`{ startFieldName, endFieldName, mode }`). A record with an end spans its days; one without sits on its start. SQL `date` fields stay on their stored day in every time zone. Weeks start on Monday. It is available for any entity with a date field and appears once the `Calendar` row in `MJ: View Types` is pushed.

  `BuildCalendarWeeks` takes an optional `weekStartsOn` (0 = Sunday, the default and the datepicker's behaviour; 1 = Monday).

- 7d9b179: Add 5 record form, grid, version history, and AI overlay capabilities plus human-friendly record tab/browser titles:
  1. **Bidirectional `<mj-record-links>` & Universal `<mj-record-preview-popover>` (`@memberjunction/ng-base-forms`)**:
     - Extend `<mj-record-links>` to surface both **Outgoing ("On This Record")** links from populated hard FK and polymorphic FK fields (`EntityField.EntityIDFieldName`) on the open record and **Incoming ("Linked To This")** dependent records from `GetRecordDependencies`, with direction filter tabs (`All` / `On This Record` / `Linked To This`), search, and expandable entity cards.
     - Add `<mj-record-preview-popover>` hover preview card for FK and polymorphic FK links in `<mj-form-field>` and link items in `<mj-record-links>`, displaying the target record's entity badge, display name, copyable abbreviated primary key pill, top summary fields, last-updated timestamp, and quick navigation.
  2. **Pluggable Form Toolbar Button Registry & Pre-Warmed Link Count Badge (`@memberjunction/ng-base-forms`)**:
     - Introduce `BaseFormToolbarButton` and `FormToolbarButtonRegistry` (`@RegisterClass(BaseFormToolbarButton, buttonKey)`) supporting entity-scoped, pattern-scoped, and global custom toolbar buttons with `Prewarm` / `RefreshState` / `Execute` lifecycles and priority-aware subclass overrides.
     - Pre-warm `LinkCount` and `LinksSummary` when the Links button is pinned for the current user, backed by a 30s TTL dependency cache shared with `<mj-record-links>`.
  3. **World-Class `<mj-record-changes>` Drawer & In-Form "Time Travel" Historical Version Preview (`@memberjunction/ng-record-changes` & `@memberjunction/ng-base-forms`)**:
     - Redesign `<mj-record-changes>` header to show `EntityInfo.DisplayNameOrName`, a compact copyable ID pill, a collapsible Version Labels accordion, and an interactive SVG **Activity Over Time** sparkline bar chart.
     - Add `"Preview in Form"` toggle on version cards in `<mj-record-changes>`, closing the drawer so the form is unobstructed, rehydrating all stored snapshot fields from `FullRecordJSON` onto the entity record (so calculated and dependent fields update live), and rendering a floating glassmorphic **Time-Travel Dock** in `<mj-record-form-container>`.
  4. **Live `<mj-entity-data-grid>` Row Patching & Non-Disruptive Update Pill (`@memberjunction/ng-entity-viewer`)**:
     - Subscribe `<mj-entity-data-grid>` to `MJGlobal` `BaseEntity.BaseEventCode` (`save`, `delete`, `remote-invalidate`) events matching the grid's entity.
     - Patch updated visible rows in place via `gridApi.applyTransaction({ update })` without resetting scroll, sort, or selection, and surface a non-disruptive floating pill when records are created or deleted.
  5. **Active-Record + Links Context in `<mj-chat-agents-overlay>` (`@memberjunction/ng-conversations`, `@memberjunction/ng-base-forms`, `@memberjunction/ng-explorer-core`)**:
     - Enrich `FormCompositionSnapshot` / `FormAgentContext` with `RecordState` (edit mode, dirty fields, conflict state, active time-travel preview) and `Links` (total, outgoing, incoming, top entity groups).
     - Add an `"Ask AI"` button in `<mj-form-toolbar>` that expands the `<mj-chat-agents-overlay>` workspace via `ConversationsRuntime.Instance.Bridge.RequestExpandOverlay()` and displays an **Active Record Context** pill bar in the chat overlay.
  6. **Entity Display Name + Abbreviated UUID for Record Tab Headers & Browser Titles (`@memberjunction/ng-shared`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-base-forms`)**:
     - Add `FormatEntityRecordDisplayTitle` and `ResolveRecordTabDisplayTitle` so records without a human-readable `NameField` (or whose `NameField` resolves to a raw UUID, such as `MJ: Process Run Details`) display `<Entity Display Name> · <Abbreviated UUID>` (e.g., `Process Run Details · 9FAF60…C577`) across workspace tabs, browser window titles, origin breadcrumbs, and record link/preview cards.

### Patch Changes

- f2248d5: Context tokens, the caller's time zone, and provider threading for dashboard parts.
  - `@memberjunction/core` adds the context-token module: the closed `ContextToken` list, `PropertyDefault`, `UserViewProperty`, `ResolvePropertyDefault` / `ResolveContextToken` (user tokens; date tokens worked out in an IANA zone with Monday or Sunday week starts and day to year offsets), `ValidatePropertyDefault`, `IsValidTimeZone` and `GetLocalTimeZone`. `RunViewParams` and `RunQueryParams` gain a server-only `TimeZone`. Nothing reads them yet.
  - `GraphQLDataProvider` sends the runtime's IANA zone as `x-mj-timezone` on every HTTP request; MJServer validates it into `UserPayload.TimeZone`, and the view and query resolvers pass it on as `TimeZone`. An absent or invalid header leaves it unset (UTC).
  - The dashboard viewer hands its `Provider` to the parts it creates, the View, Query and Artifact parts pass it to their viewers, and the query viewer, its grid and info panel, and the entity viewer's recycle bin read through it. With no `Provider` set, behaviour is unchanged.
  - `SERVER_ONLY_RUN_VIEW_PARAMS` / `StripServerOnlyRunViewParams` name the run fields only server code sets. The REST view routes strip them from the request body, and the route's entity name now wins over an `EntityName` in the body (before, the body could replace it and skip the entity allowlist check).
  - **Deployments:** browser requests now carry an `x-mj-timezone` header. MJAPI's CORS setup reflects requested headers, so it needs nothing, but a proxy or gateway that pins `Access-Control-Allow-Headers` must add `x-mj-timezone`, or browser preflights will fail.

- 6c92b0d: Fix a test fixture type error (`EntityIDFieldName: null`) that broke `test:types` on `next` after #5953.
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

- 718b01c: - Suppress auto-appended related entity sections on custom-layout forms (`MJAIAgentFormComponentExtended`, `MJAIAgentSessionFormComponentExtended`, `MJAIPromptFormComponentExtended`, `MJAIPromptRunFormComponentExtended`, `MJActionFormComponentExtended`, `MJEntityActionFormComponentExtended`, `MJQueryFormComponentExtended`, and `MJTemplateFormComponentExtended`) by overriding `OwnsEntireFormBody` to return `true`.
  - Fix `NG0100: ExpressionChangedAfterItHasBeenCheckedError` on `MJAIAgentRunFormComponentExtended` (`OnPush`) by marking the view for check when `loadRunTree`, `loadAgent`, and `loadCostMetrics` mutate bound component state.
  - Exclude untouched non-Active (`Deprecated`/`Disabled`) fields from `GraphQLDataProvider.Save()` on `Create` so `entity.Get` is not called on untouched deprecated fields (such as `ArtifactID`, `ArtifactVersionID`, and `SuggestedResponses` on `MJ: Conversation Details`).
  - Move diagnostic browser console logs across metadata cache pre-validation, dataset status coalescing, fire-and-forget mutations, workspace bootstrap, agent client sessions, conversation agent routing, conversation streaming, and message input into `LogStatusEx({ ..., verboseOnly: true })`, while keeping the startup GraphQL setup summary log always visible.
  - Add polymorphic foreign key (`EntityField.EntityIDFieldName`) smart link rendering across `<mj-form-field>` (read-mode clickable entity icon + resolved record name + raw ID badge, edit-mode FK autocomplete picker scoped to the sibling `EntityID` field's target entity, and automatic coercion of generated `Type="textarea"` polymorphic `RecordID` fields to `'textbox'`) and `<mj-entity-data-grid>`, `<mj-entity-cards>`, and `<mj-entity-record-detail-panel>` (batch-resolved target record names via `GetEntityRecordNames` and clickable record navigation links, strictly gated on `EntityField.EntityIDFieldName` metadata with no heuristic fallback).
  - Populate `EntityField.EntityIDFieldName` metadata across 45 polymorphic FK fields on 41 core entities (`metadata/entities/.polymorphic-fk-entity-fields.json`).
  - Add cross-tab and cross-session live form auto-refresh in `MjRecordFormContainerComponent` & `GraphQLDataProvider`: generate a unique per-tab runtime `sessionId` so multi-tab edits broadcast across tabs, automatically reload open read-mode forms when a record is saved remotely, pulse-highlight changed `<mj-form-field>` elements for 2.5s, and display a non-intrusive slide-in update pill (with a manual "Reload" action if the user is actively editing).
- 374b1a4: Properties on user views (#4789, A14): a view can declare named, typed inputs, each of which adds one predicate on a field when a run gives it a value or it has a default. A property whose `AllowOverride` is false can be set only by server code. A view without properties runs, saves and caches exactly as before.
  - `@memberjunction/core`: `RunViewParams.Properties` (values a client may set) and `RunViewParams.ServerProperties` (server only; added to `SERVER_ONLY_RUN_VIEW_PARAMS`, so the REST view routes strip it). New `viewProperties` module: `ValidateUserViewProperties` (save-time checks), `ResolveViewPropertyValues` (value from server values, then client values, then the default; refuses unknown names, a client value for a locked property, a wrong type, and a required property with no value, each naming the property) and `BuildViewPropertyFilter` (typed literals through the platform dialect; `IN` takes a list). Both properties maps are part of the result-cache fingerprint and of `RunViewParams.Equals`. In the browser a run carrying properties is never merged with other callers' runs, never cached locally, and never sent through the cache-check transport (which carries dynamic runs only). `IsPropertyValueOfType` is exported from the context-token module.
  - `@memberjunction/core-entities`: `MJUserViewEntityExtended.Validate()` checks the view's `Properties`.
  - `@memberjunction/generic-database-provider`: a stored view's property predicates are ANDed after the view's own clause and `ExtraFilter`, screened, and field-security checked; row-level security applies on top unchanged. Before the cache lookup the provider works out the values (token defaults with the context user and the run's `TimeZone`, UTC when none), so the server cache keys on what the run uses; a run it would refuse skips the cache and is refused with its message.
  - `@memberjunction/server`: `RunViewByIDInput`, `RunViewByNameInput` and `RunViewGenericInput` accept `Properties` (JSON). No input accepts `ServerProperties`. `RunViewByID` / `RunViewByName` now return the provider's `ErrorMessage`.
  - `@memberjunction/graphql-dataprovider`: sends `Properties` on stored-view runs; throws for `Properties` on a dynamic run or any `ServerProperties`.
  - `@memberjunction/ng-entity-viewer`: a view with properties is run by its ID with the new `Properties` input, for every view type, paging, the count and the export; a read-only chip row lists each property (a locked one reads "set by server") and shows a refusal. The view config panel gets a Properties tab (add, edit and remove properties: name, type, description, default as a fixed value or a token with an offset, required, allow override, target field and operator), and the workspace saves them onto the view.
  - `@memberjunction/integration-test-suite`: IT136, `view-properties-client` (VP1–VP5, client transport).

- Updated dependencies [622f166]
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [d538c14]
- Updated dependencies [f7a43b2]
- Updated dependencies [0581392]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [f26084f]
- Updated dependencies [dae1d31]
- Updated dependencies [4c97994]
- Updated dependencies [7d9b179]
- Updated dependencies [db4e210]
- Updated dependencies [d296edd]
- Updated dependencies [6a5fb64]
- Updated dependencies [0e93e1f]
- Updated dependencies [68f5c01]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [0a348e2]
- Updated dependencies [33226e0]
- Updated dependencies [5b41d48]
- Updated dependencies [291485d]
- Updated dependencies [718b01c]
- Updated dependencies [374b1a4]
  - @memberjunction/actions-base@6.2.0-edge.6
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ng-shared-generic@6.2.0-edge.6
  - @memberjunction/communication-types@6.2.0-edge.6
  - @memberjunction/ng-ui-components@6.2.0-edge.6
  - @memberjunction/ng-notifications@6.2.0-edge.6
  - @memberjunction/ng-record-changes@6.2.0-edge.6
  - @memberjunction/ng-base-types@6.2.0-edge.6
  - @memberjunction/ng-code-editor@6.2.0-edge.6
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.6
  - @memberjunction/ng-list-management@6.2.0-edge.6
  - @memberjunction/ng-map-view@6.2.0-edge.6
  - @memberjunction/ng-record-merge@6.2.0-edge.6
  - @memberjunction/ng-filter-builder@6.2.0-edge.6
  - @memberjunction/ng-timeline@6.2.0-edge.6
  - @memberjunction/ng-export-service@6.2.0-edge.6
  - @memberjunction/ng-pagination@6.2.0-edge.6
  - @memberjunction/export-engine@6.2.0-edge.6

## 6.2.0-edge.5

### Patch Changes

- c7418dc: Deleting a record in Explorer no longer leaves its form open on a blank record.
  - **The record's tab closes and you go back to where you opened it from**: the view (with its filters and position), the parent record, or the page you came from. A record loaded straight from a URL, with nowhere to go back to, lands on the Home dashboard (or the app's landing page when there is no Home app).
  - **The Data Explorer's preview panel closes and its grid reloads.** The deleted row drops out without losing your page or sort, and returning from the deleted record's tab can't reopen the preview on it.
  - **The Recycle Bin count updates** on any grid showing that entity, whether the record was deleted in this session or by someone else.
  - **Every other tab showing the record closes too**, however it was deleted: its form, a custom form, a grid row, or any other `BaseEntity.Delete()` in the session.
  - **Browser Back doesn't reopen it.** The deleted record's history entry is replaced.
  - **No crumb leads back to it.** A record opened from inside the deleted one now returns to where the deleted record itself came from.
  - **Deleted by someone else**: the tab stays open with a banner saying so, and a Close button, rather than vanishing while you read it.

  New exports: `NavigationService.OpenHomeDashboard()`; `ViewWorkspaceComponent.RefreshInPlace()`; `TabService.MarkRecordUrlForReplacement` / `ConsumeRecordUrlReplacement`; and `GetDeletedRecordFromEvent`, `RecordTabShowsRecord`, `RecordIdentityMatches`, `NormalizeRecordIdForMatch`, `RemoveDeletedRecordFromOrigin`, `OriginHasReturnTarget` and `OriginToTabConfiguration` from `@memberjunction/ng-shared`.

- 0c634ba: Fix Explorer console errors: grant UI role create/update permissions on MJ: User Record Logs and guard RecentAccessService.LogAccess, emit Conversations$ synchronously on optimistic SaveConversation updates and run change detection on conversation rename/creation callbacks to prevent NG0100, fall back to user-settings persistence in EntityViewerComponent when UserCanEdit is false on a loaded UserView, and hide/omit Deprecated and Disabled entity fields in MjFormFieldComponent and AngularClientGeneratorBase.
- Updated dependencies [0d81c53]
- Updated dependencies [0cc6b08]
- Updated dependencies [0cc6b08]
- Updated dependencies [39b35f1]
- Updated dependencies [3080e83]
- Updated dependencies [c159e2f]
- Updated dependencies [29129bd]
- Updated dependencies [db39145]
- Updated dependencies [b14c72f]
- Updated dependencies [5e4205c]
- Updated dependencies [0cc6b08]
- Updated dependencies [81aea34]
- Updated dependencies [ac9b00b]
- Updated dependencies [5465489]
- Updated dependencies [83486cf]
- Updated dependencies [d29b5c2]
- Updated dependencies [8b62f8c]
- Updated dependencies [0ab85d7]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/actions-base@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/communication-types@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/ng-shared-generic@6.2.0-edge.5
  - @memberjunction/ng-ui-components@6.2.0-edge.5
  - @memberjunction/ng-notifications@6.2.0-edge.5
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.5
  - @memberjunction/ng-base-types@6.2.0-edge.5
  - @memberjunction/ng-list-management@6.2.0-edge.5
  - @memberjunction/ng-map-view@6.2.0-edge.5
  - @memberjunction/ng-record-changes@6.2.0-edge.5
  - @memberjunction/ng-record-merge@6.2.0-edge.5
  - @memberjunction/ng-filter-builder@6.2.0-edge.5
  - @memberjunction/ng-timeline@6.2.0-edge.5
  - @memberjunction/ng-export-service@6.2.0-edge.5
  - @memberjunction/ng-pagination@6.2.0-edge.5
  - @memberjunction/export-engine@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- fc24fc4: Stop `mj-entity-data-grid` computing a saved view's AGGREGATES against an entity they do not belong to. `buildAgColumnDefs()` already refuses a column state matching no field of the current entity (MemberJunction/MJ#4244), but nothing refused that same state's aggregates — and because they are raw SQL expressions carrying their own labels, the symptom is not a blank grid but a plausible number under someone else's label: `COUNT(*)` evaluates against any entity, so a card reading "Open Orders" rendered a real count of whatever the grid was actually showing. `buildCurrentGridState()` then carried the foreign config forward, so one column resize persisted the wrong aggregates into the new entity's own saved view. A single `gridStateDescribesCurrentEntity()` check now gates the aggregates fallback, the adoption in `onGridStateChanged()`, and the captured state, reusing the column-list evidence `buildAgColumnDefs()` already computes rather than parsing the SQL. A state with no `columnSettings` is no evidence either way and is still trusted, and an explicit `[AggregatesConfig]` still always wins. A refusal also no longer erases the loaded view's own aggregates on capture: when a grid bound directly with a saved-view `[Params]` refuses a foreign state, the captured state keeps the view record's aggregates instead of writing none, while any state that was not refused captures exactly as before.
- Updated dependencies [a709bb6]
- Updated dependencies [432cb73]
- Updated dependencies [1d6e3e8]
- Updated dependencies [49f26d9]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [490cd8d]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [7316ac3]
- Updated dependencies [08b3d7b]
- Updated dependencies [1ea4085]
- Updated dependencies [aee2d53]
- Updated dependencies [5e1e343]
- Updated dependencies [25f7b82]
- Updated dependencies [90829e3]
- Updated dependencies [aac148b]
- Updated dependencies [d52f9ba]
- Updated dependencies [0e5a4cd]
- Updated dependencies [b968642]
- Updated dependencies [68a7e3b]
- Updated dependencies [e7b2ebc]
- Updated dependencies [e0cf9ed]
- Updated dependencies [57fea6a]
- Updated dependencies [1ba9315]
- Updated dependencies [b8a9e5e]
- Updated dependencies [e8258a1]
  - @memberjunction/core-entities@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ng-shared-generic@6.2.0-edge.4
  - @memberjunction/ng-ui-components@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/actions-base@6.2.0-edge.4
  - @memberjunction/ng-base-types@6.2.0-edge.4
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.4
  - @memberjunction/ng-list-management@6.2.0-edge.4
  - @memberjunction/ng-map-view@6.2.0-edge.4
  - @memberjunction/ng-notifications@6.2.0-edge.4
  - @memberjunction/ng-record-changes@6.2.0-edge.4
  - @memberjunction/ng-record-merge@6.2.0-edge.4
  - @memberjunction/communication-types@6.2.0-edge.4
  - @memberjunction/ng-filter-builder@6.2.0-edge.4
  - @memberjunction/ng-timeline@6.2.0-edge.4
  - @memberjunction/ng-export-service@6.2.0-edge.4
  - @memberjunction/ng-pagination@6.2.0-edge.4
  - @memberjunction/export-engine@6.2.0-edge.4

## 6.2.0-edge.3

### Minor Changes

- 0f04590: JSONType accessors are now live views, and JSONTypes can opt in to validation.

  **Bug fix (silent data loss).** The generated `<Field>Object` accessor parsed the JSON once and only re-serialized in its setter, so `rec.ConfigObject.Pct = 5` or `rec.ItemsObject.push(x)` edited a throwaway copy and `Save()` wrote nothing. Accessors now delegate to new `BaseEntity.GetJSONFieldObject` / `SetJSONFieldObject` (backed by `JSONFieldBinding`): in-place edits at any depth dirty the raw field and persist, no-op writes stay clean, references re-parse and detach when the raw text is replaced by `Load`/`Set`/`Revert`, and a pre-`Validate()`/`Save()` flush catches edits made through the caller's own reference after assignment.

  **`ToPlainJSON<T>`** (`@memberjunction/core`) returns a plain deep copy. `structuredClone`, `postMessage` and IndexedDB reject a live value, so `MJComputerUse` `LoadScript` and `BaseAgent.cloneSubAgentPayload` now use it (the latter falls back to a JSON clone instead of returning the original).

  **Opt-in validation (CodeGen).** `@mjValidate [warn]` on a JSONType's root interface emits a structural Zod schema and a generated `Validate()` check; JSON-Schema-style tags (`@minimum`, `@pattern`, `@format`, ...) and `@CHECK ts:(...)` / `@CHECK (SQL)` rules refine it. SQL rules are translated by the new `CodeGen: JSON Check Parser` prompt, compile-checked, and cached in `GeneratedCode` under the new `CodeGen: JSON Validators` category. Untagged JSONTypes generate exactly what they did, apart from the accessor delegation.

  Ships new metadata (prompt, template, GeneratedCode category) and two integration tests (IT99, IT100). See `guides/JSONTYPE_GUIDE.md`.

  **Hardening from local verification.** Opted-in schemas compile in non-strict packages (`z.lazy(...) as z.ZodType<T>`; MJCoreEntities builds without `strictNullChecks`, where the annotation form failed). `@CHECK ts:` expressions are type-checked at CodeGen time and skipped with an error instead of breaking the build. Enum references are prefixed. Shared helper schemas and a definition bound to both an opted-in and an untagged root are emitted once. An invalid `@pattern` is reported at CodeGen time. The test-case sandbox bounds microtasks. The translation cache key includes the value's shape (and the entity for `row.` rules). A newly translated rule is emitted in the same full run.

  **`SQLServerDataProvider.Refresh()` now really reloads.** It was a silent no-op while any save was in flight, so a caller refreshing right after a fire-and-forget save kept stale metadata. Refresh now waits (bounded) for in-flight saves, saves are counted instead of toggling one flag, and `DatabaseProviderBase.Save` resumes exactly once per suspend.

  **Entity viewer:** grid state handed to the grid and config panel is a detached copy, so reordering aggregates no longer dirties the view on Cancel.

### Patch Changes

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [bea2386]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [ec97ad4]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/actions-base@6.2.0-edge.3
  - @memberjunction/ng-ui-components@6.2.0-edge.3
  - @memberjunction/ng-base-types@6.2.0-edge.3
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.3
  - @memberjunction/ng-list-management@6.2.0-edge.3
  - @memberjunction/ng-map-view@6.2.0-edge.3
  - @memberjunction/ng-notifications@6.2.0-edge.3
  - @memberjunction/ng-record-changes@6.2.0-edge.3
  - @memberjunction/ng-record-merge@6.2.0-edge.3
  - @memberjunction/ng-shared-generic@6.2.0-edge.3
  - @memberjunction/communication-types@6.2.0-edge.3
  - @memberjunction/ng-filter-builder@6.2.0-edge.3
  - @memberjunction/ng-timeline@6.2.0-edge.3
  - @memberjunction/ng-export-service@6.2.0-edge.3
  - @memberjunction/ng-pagination@6.2.0-edge.3
  - @memberjunction/export-engine@6.2.0-edge.3

## 6.2.0-edge.2

### Patch Changes

- a3d6182: fix: a date-only (SQL `date`) column reads as its stored day in the query viewer, the record change history and restore preview, and the timeline, and exports as `YYYY-MM-DD`

  These paths still formatted a calendar day, which arrives as UTC midnight, in the reader's local zone, so a stored 2026-10-01 read as Sep 30 west of Greenwich: as "Sep 30, 2026" in a query viewer cell and row detail, as "Sep 30, 2026, 7:00 PM" in the change history, and in a "September 30" timeline segment. The query viewer now branches on `IsDateOnlySQLType` and formats with `FormatDateOnly`, and the row detail no longer adds an "hours ago" suffix to a day. The change history and the restore preview share one formatter, so a date-only field shows its day with no time, and the restore preview's live value for a date field is no longer blank. The timeline carries a date-only event as local midnight of its stored day, so its segments and labels land on that day. The export engine gains a `dateonly` column type: CSV and JSON write ISO 8601 `YYYY-MM-DD`, and Excel writes a date cell on the stored day. The entity grid and the query viewer mark SQL `date` columns with it, and the query viewer's export columns now set `dataType` (they set an ignored `type` key before).

  The entity viewer's Timeline view now reads its date field the same way: its rows are plain objects with no entity metadata, so the renderer hands the timeline group the entity (`TimelineGroup.EntityInfo`, used when a record carries none) and drops the time from the card date for a date-only field. The restore preview decides whether a field changed by value, not by its display string, so a timestamp that moved by under a minute is no longer reported unchanged and a snapshot day matches the same live day. The fallback export for Cards, Map and Timeline (the view workspace and Explorer's view resource) types its columns as the grid does, through a shared `ExportColumnTypeForSQLType`, so a date-only field exports as its day there too. The export engine writes a `dateonly` value whose leading `YYYY-MM-DD` is not a real day (`2026-13-45`, `2026-02-30`) as its original text instead of "Invalid Date" or a rolled-over day. The mobile app's entity explorer shows a date-only field in card subtitles and the record detail as its stored day. Closes MJ#4966.

- 8766e99: A view resource now reloads when rows of its entity change: a local save or delete, or a server-side write announced as `remote-invalidate` (for example a record clone). Bursts of changes are debounced into a single reload, which keeps the user's page, sort and filters (new `EntityViewerComponent.RefreshInPlace()`; `Refresh()` still starts at page 1).

  Cost: any local save or delete of a record, and any `remote-invalidate`, reloads every open view tab of that entity, background tabs included, so a user with several tabs on a busy entity sends one reload per tab per burst of changes. A refresh that arrives while a view is loading waits for that load, then reloads the same page.

- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [21f9e15]
- Updated dependencies [a3d6182]
- Updated dependencies [4248fb3]
- Updated dependencies [0adaf76]
- Updated dependencies [ef43cf3]
- Updated dependencies [b44c7cf]
- Updated dependencies [705ab4e]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/export-engine@6.2.0-edge.2
  - @memberjunction/ng-record-changes@6.2.0-edge.2
  - @memberjunction/ng-timeline@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/ng-ui-components@6.2.0-edge.2
  - @memberjunction/actions-base@6.2.0-edge.2
  - @memberjunction/ng-base-types@6.2.0-edge.2
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.2
  - @memberjunction/ng-filter-builder@6.2.0-edge.2
  - @memberjunction/ng-list-management@6.2.0-edge.2
  - @memberjunction/ng-map-view@6.2.0-edge.2
  - @memberjunction/ng-notifications@6.2.0-edge.2
  - @memberjunction/ng-record-merge@6.2.0-edge.2
  - @memberjunction/ng-shared-generic@6.2.0-edge.2
  - @memberjunction/communication-types@6.2.0-edge.2
  - @memberjunction/ng-export-service@6.2.0-edge.2
  - @memberjunction/ng-pagination@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- a3539d2: Business-user vocabulary: surface the user's own domain nouns instead of platform jargon on the default data-browsing surfaces.
  - `EntityInfo.DisplayNamePlural` (`@memberjunction/core`): a business-friendly plural of the entity's display name ("Contacts", "Companies", "Addresses"), derived from `DisplayNameOrName` via the existing `GeneratePluralName` helper, so a per-deployment `DisplayName` override ("Member") flows through as "Members". It keeps the name's leading capital, so irregular plurals read "People" and "Children" rather than "people". Display-only; never a lookup key. Unit-tested.
  - Entity viewer, grid, and cards empty states now say "No Contacts to display" instead of "No records found" / "No data to display", falling back to the generic copy when no entity is in scope.
  - Data Explorer: the word "entity" is translated out of the default data-browsing app (both search placeholders, the sidebar's "Record Types" heading, loading text, counts, filter pill, empty states, recent section). Bindings, CSS classes, and agent-tool contracts are untouched.
  - Sharing Center: section headings show friendly labels ("Dashboards", "Artifacts", "Rules") via a display-only label map. The underlying `DomainName` stays as-is because it is the lookup key that drives Revoke, audit mapping, and icon selection. Unmapped custom domains have a trailing " Permissions" stripped. Sections are sorted by the label the user reads.
  - User Routines: softened the editor loading text.

  Ported from #3043 (the runtime, no-migration half). The stored `Entity.DisplayNamePlural` column, its CodeGen completion, and the non-English plural seam are tracked separately.

- beacbb2: fix(ng-entity-viewer): Configure View "Save" on the default view no longer silently drops Smart/Traditional filters

  Fixes #4220. In the Data Explorer, opening **Configure View → Filters** while the entity's default (unsaved) view was selected, setting a Smart Filter prompt or building a Traditional Filter, and clicking **Save** did nothing visible: no view was created, no error shown, the grid stayed unfiltered. Data Explorer lands users on the default view, so this was the first thing a new user hit.
  - **A default-view Save that carries a filter now creates a named view.** The config panel always emitted `SmartFilterEnabled` / `SmartFilterPrompt` / `FilterState`; `OnSaveDefaultViewSettings` discarded them, because the `default-view-setting/<Entity>` user setting it writes is an `IGridState` with nowhere to put a filter. Such a save is really a view creation missing a name, so it now stages the panel's full configuration and opens the quick-save dialog to collect one, then routes through `OnSaveView` → `persistNewView`. Because it rejoins the normal save path, hosts that own their own persistence (`AutoSaveView` false) receive `SaveViewRequested` with the filter intact rather than a `SaveDefaultsRequested` that would drop it. A Save with no filter still writes the per-user preference exactly as before.
  - **The quick-save path no longer discards a smart filter.** `executeQuickSave` hard-coded `SmartFilterEnabled: false` and `SmartFilterPrompt: ''` when building its `ViewSaveEvent`, so a smart filter was lost on that route too, independently of the default-view bug.
  - **The name prompt suggests a name.** A smart filter describes the view better than anything generated, so the prompt becomes the name (`Accounts — active west coast accounts`, elided past 60 characters); a traditional filter gets `Accounts — Filtered`. The field is focused with its text selected, so the suggestion is one click to accept and one keystroke to replace. `QuickSaveDialogComponent` gains a `SuggestedName` input, which is ignored when editing an existing view.
  - **The dialog's "Customize columns, filters & sorting…" escape hatch keeps the filter.** The config panel resets its filter state whenever it opens without a `ViewEntity`, so returning to it from the name prompt would have dropped the filter that had just been configured — the same failure this fix exists to remove. `ViewConfigPanelComponent` gains `PendingNewViewFilterState`, `PendingNewViewSmartFilterEnabled` and `PendingNewViewSmartFilterPrompt`, alongside the `PendingNewView*` inputs already used for name, description and sharing, and reopens in the matching filter mode (traditional or smart). `ExternalFilterState` can't do this job: the staged filter is the same object the panel is already bound to, so the input never registers a change. This also repairs the pre-existing quick-save → Customize round trip, where a smart filter was lost the same way.
  - Abandoning the name prompt, or switching the workspace to a different entity, discards the staged configuration, so an abandoned filter cannot surface on the next save.
  - If the save fails or a host cancels it via `BeforeViewSave`, the name prompt reopens with the staged filter intact so the user can retry or cancel. `ViewWorkspaceComponent.OnSaveView` (and its deprecated `onSaveView` alias) now resolves `true`/`false` to report whether the view was saved.

- 2d4bf8d: Grid exports now carry the columns the grid shows, and "Send Message" is offered only for entities that support communication.
  - `EntityDataGridComponent.GetExportColumns()` (now public) reads the rendered AG Grid columns: on-screen order, visible columns only, on-screen headers, entity field spelling. It used to read the host-declared `Columns`, so a grid drawn from a saved grid state, or with a column the user had dragged, exported a different column set in a different order. The row-number and width-filler columns are left out. Columns no longer carry grid pixel widths, which Excel read as characters; Excel auto-fits them instead.
  - The workspace toolbar's Export uses the active renderer's columns through the new optional `IViewRenderer.GetExportColumns()` (implemented by the grid renderer, exposed as `EntityViewerComponent.GetExportColumns()`). For view types without a column layout it falls back to the view's saved columns, now sorted by `orderIndex`, headed by the user's rename, and matched to entity fields regardless of case. Settings for fields that no longer exist, and fields the user is denied read access to, are dropped, as the grid drops them.
  - "Send Message", in the toolbar and in the overflow menu, now shows only when the entity has an active Entity Communication Message Type (read from the `CommunicationEngineBase` instance for the grid's provider). Before, the overflow item appeared on every entity whenever a row was selected. Nothing in `ng-entity-viewer` handles `CommunicationRequested` yet, so hosts that show the button still own the dialog.
  - The grid's entity-action auto-load also reads `EntityActionEngineBase` for the grid's provider instead of the global singleton.

- d67c8c0: Reveal hover-gated row actions on keyboard focus, and stop a card collapsing under
  its own content.
  - `view-selector` and `home-dashboard` gated row/pin actions on `:hover` alone. At
    `opacity: 0` they were pointer-only — invisible to a tabbing keyboard user and
    unreachable without a mouse. Added `:focus-within`.
  - `ps-catalog` cards had no `flex-shrink: 0`. The default shrink compressed the guide
    card below its own content at 1280x720 (46px vs 166px) and the overflow landed
    _behind_ the `position: relative` gallery cards, making filter chips genuinely
    unclickable.

  Note: roughly 20 other stylesheets still gate row actions on `:hover` alone. Not
  addressed here — worth a dedicated sweep.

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

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [520bd09]
- Updated dependencies [307da67]
- Updated dependencies [a7da50b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [920bef8]
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/actions-base@6.2.0-edge.1
  - @memberjunction/communication-types@6.2.0-edge.1
  - @memberjunction/export-engine@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.1
  - @memberjunction/ng-export-service@6.2.0-edge.1
  - @memberjunction/ng-filter-builder@6.2.0-edge.1
  - @memberjunction/ng-list-management@6.2.0-edge.1
  - @memberjunction/ng-notifications@6.2.0-edge.1
  - @memberjunction/ng-record-changes@6.2.0-edge.1
  - @memberjunction/ng-shared-generic@6.2.0-edge.1
  - @memberjunction/ng-timeline@6.2.0-edge.1
  - @memberjunction/ng-ui-components@6.2.0-edge.1
  - @memberjunction/ng-base-types@6.2.0-edge.1
  - @memberjunction/ng-map-view@6.2.0-edge.1
  - @memberjunction/ng-record-merge@6.2.0-edge.1
  - @memberjunction/ng-pagination@6.2.0-edge.1

## 6.2.0-edge.0

### Patch Changes

- e1fd4c1: fix: a date-only column renders as its stored calendar day in grids, cards, the record detail panel, aggregates, the aggregate panel, the view-config preview, the IS-A related card and the FK dropdown, not the previous day

  A SQL `date` column arrives as UTC midnight, and every display path except the form field (fixed in #4177) formatted it in the reader's local zone, so a stored 2026-11-20 read as Nov 19 for everyone west of Greenwich and 2026-01-01 read as the previous year. The form and the list disagreed on the same row. `@memberjunction/core` now exports `IsDateOnlySQLType` and `FormatDateOnly`, its own `FormatValue` uses them for `date` types, and the grid, cards, detail panel, entity card and view-config preview branch on the field's declared SQL type. A `datetime` or `datetimeoffset` column is an instant and keeps local rendering with its time. `ng-entity-viewer` also exports `AggregateFieldName` and `AggregateField`, which read the column out of a single-field aggregate such as `MIN(IntakeDate)`, and the aggregate panel gains an optional `Entity` input: with it bound, a date aggregate renders as its day instead of the raw ISO string the wire carries, while a `COUNT` over a date column still renders as the count. A timestamp aggregate that arrives as that ISO string now renders in local time in grid cards rather than as the wire text. In `ng-base-forms`, the IS-A related card and the FK dropdown cells branch on the column's SQL type the same way. Closes MJ#4210.

- 50241c8: fix(ng-entity-viewer): the entity grid's Merge button does something.

  `MergeRecordsRequested` had no subscriber anywhere and the record-merge panel never called `MergeRecords`, so merging was reachable only from Knowledge Hub's duplicate review. The grid view renderer now hosts the panel in `mj-dialog`, lets the user choose which record survives, previews how many linked records would move to it, and merges two selected rows — offered only where the entity allows merge and the user can both update and delete. Fields the ORM will not write (keys, `AllowUpdateAPI = 0`, timestamps) are read-only in the comparison. IS-A records are refused with an explanation, on the client and in `MergeRecords` itself: the merge re-points only the keys that target the merged entity, and the loser's delete would follow the shared key into subtype or parent rows whose references never moved.

  `mj-explorer-entity-data-grid` re-emits the same event rather than leaving a button that does nothing.

- 6207578: Fix `mj-entity-data-grid` rendering **zero columns** when a stale grid state names none of the current entity's fields (MemberJunction/MJ#4244). One `<mj-entity-viewer>` rebound from entity A to entity B carried A's `columnSettings` into B's grid; `buildAgColumnDefsFromGridState()` drops every setting whose field the entity lacks, and `buildAgColumnDefs()` took the resulting empty array as the answer — so the grid loaded its rows and reported the right row count while rendering no header and no cells, with no error and no console warning. A grid-state result of zero columns is now treated as _no usable state_ and falls through to the column model and then to generation from entity metadata, the same floor `generateAgColumnDefs()` already applies to an entity with no `DefaultInView` fields. A state that matches at least one field is still honoured in full, so a saved view's column order and visibility continue to win. `EntityViewerComponent` also stops being the source of such a state: its `Entity` setter already dropped the per-view-type config map, the sort state, the loaded view record and the cached renderer instances on an entity change, but not the canonical `_gridState` that `resolveCanonicalGridState()` prefers over the new entity's own saved view. A grid state the viewer CAPTURED from the renderer is now dropped with the rest, which also closes the partial-overlap case the grid cannot detect — two entities sharing some field names previously rendered a silently truncated column set. A host-supplied `[GridState]` is deliberately left alone.
- Updated dependencies [abf8778]
- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [e225ece]
- Updated dependencies [f48dffc]
- Updated dependencies [630bb88]
- Updated dependencies [44faf83]
- Updated dependencies [bfd67c6]
- Updated dependencies [a17a228]
- Updated dependencies [ee1f0d9]
- Updated dependencies [104125c]
- Updated dependencies [5513c2a]
- Updated dependencies [8a5d2c0]
- Updated dependencies [2c590b0]
  - @memberjunction/actions-base@6.2.0-edge.0
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/ng-shared-generic@6.2.0-edge.0
  - @memberjunction/ng-base-types@6.2.0-edge.0
  - @memberjunction/ng-entity-action-ux@6.2.0-edge.0
  - @memberjunction/ng-list-management@6.2.0-edge.0
  - @memberjunction/ng-map-view@6.2.0-edge.0
  - @memberjunction/ng-notifications@6.2.0-edge.0
  - @memberjunction/ng-record-changes@6.2.0-edge.0
  - @memberjunction/ng-record-merge@6.2.0-edge.0
  - @memberjunction/ng-filter-builder@6.2.0-edge.0
  - @memberjunction/ng-timeline@6.2.0-edge.0
  - @memberjunction/ng-export-service@6.2.0-edge.0
  - @memberjunction/ng-ui-components@6.2.0-edge.0
  - @memberjunction/ng-pagination@6.2.0-edge.0
  - @memberjunction/export-engine@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Minor Changes

- 394d276: UI capabilities hoisted from the BizApps accounting app (battle-tested there against live data):
  - **`mj-left-nav` desktop collapse (opt-in):** `[Collapsible]` + two-way `[(Collapsed)]` + `CollapsedWidth` render a locked-position double-angle toggle chip and an icons-only collapsed strip — labels visually hidden but kept in the a11y tree, section labels folded to divider lines, badges docked on the icon corner, per-item tooltips auto-enabled (`IconOnly` also available standalone for externally-narrowed rails). Consumer owns/persists the state; deliberately no hover-to-peek. Richer rail content is handled rather than assumed away: tree sections fold to their top level while collapsed (with a top-level item standing in as active — `aria-current="true"` — for an active descendant, and `ExpandedIds` untouched so the tree returns intact on expand), icon-less items render a label monogram instead of collapsing to a blank hit-target, and the whole collapsed behavior is viewport-gated to match its ≥701px styling, so a persisted `Collapsed` never follows the user into the ≤700px drawer.
  - **New `mj-workspace-card` + `mj-workspace-tab-strip` + `MJWorkspaceTabStore`:** the workspace pattern — browser-style draft tabs (open/switch/drag-reorder/close, dirty-dot, rejected/complete states) over a pure, exhaustively unit-tested tab state machine, wrapped in a slotted card frame (identity band, scrolling body, opt-in standardized confirm/draft/discard footer). Plus `mjTip`, a delayed non-interactive truncation tooltip.
  - **`mj-entity-data-grid`:** new `[FillWidth]` input appends an inert trailing filler column so row banding reaches the container edge without stretching real columns; `width: 'auto'` + `maxWidth` column configs now actually map to AG Grid flex sizing (previously silently ignored) and survive saved-grid-state restores; `computeFieldsList` exported from `record.util` and now takes the host's column list, so a page that declares `[Columns]` gets those fields SELECTed instead of rendering empty cells — including columns declared `visible: false`, which stay in the column model and can be re-shown, and with names resolved to the entity's own casing so a differently-cased column is never requested twice.

- c996a56: Field-Level Security: NOT NULL columns can now be restricted.

  **BREAKING (GraphQL schema).** Generated object types lose non-nullability on roughly **2,150 of
  4,650 restrictable fields, across all 384 generated object types** — `String!` becomes `String`, and
  likewise for the other scalars. Any external consumer holding GraphQL types generated against the
  previous schema will fail to compile against this one until those types are regenerated; a consumer
  that reads the fields without regenerating sees no runtime change. Input types are **not** affected,
  so no write contract changes. Non-nullability is retained only where field security is structurally
  incapable of stripping a value: primary keys and `__mj_` system columns.

  The guide previously said not to restrict a NOT NULL column, because the generated GraphQL object
  types marked those fields non-nullable and an FLS-omitted value then failed response serialization.
  That constraint is gone, and with it the largest gap in what the feature could actually protect —
  roughly 2,150 of 4,650 restrictable fields were off-limits, including the ~400 foreign-key display
  columns that inherit non-nullability from the key they display ("hide which client this contract
  belongs to" is a common ask, and it did not work).

  The underlying error was one wrong inference. A column's NOT NULL constraint and a GraphQL `!` say
  different things — "no ROW stores an empty value here" versus "every RESPONSE, to every caller,
  carries a value here" — and the second does not follow from the first. They coincided only while
  every caller saw every column of every row they could read, which is exactly what field security
  ends. Generated output types are now non-nullable only where FLS is structurally incapable of
  stripping a field: primary keys and `__mj_` system columns. **Input types are unchanged** — they
  carry the write contract, which the database constraint does still govern.

  Symptoms this removes, all of which required a denied NOT NULL column: single-record loads nulling
  the entire record, typed list queries nulling the entire query, and — the worst — a mutation whose
  write landed in the database while its response failed to serialize, so the client reported a
  failed save for an edit that had actually succeeded.

  **`ReadableFields___`** is added to every generated object type. Deleting a denied key server-side
  is not sufficient on its own: GraphQL emits every field the client _selected_, so a denied field
  that was asked for arrives as an explicit `null` indistinguishable from a genuine one. The client
  cannot settle that from its own metadata — that copy is stale in the window after a permission
  change, and may be filtered away entirely once metadata tiering lands. The server now states it
  in-band for the request that actually ran. It lists **readable** fields rather than denied ones
  deliberately: naming denied fields would hand back precisely what metadata filtering exists to
  withhold.

  Also in this release:
  - **Read-only fields no longer receive write permissions.** A joined display column or computed
    field cannot be written through the API by anyone, so Update and Create verbs on one decide
    nothing. Reconciliation was authoring `Allow` on both across ~1,000 such fields per qualifying
    role — rows that read as granted permissions and were inert. They are now `No Access`, the
    save-time guard refuses a rule that sets them, and the system-user access guard no longer reads
    their absence as lost access. Read is untouched.
  - **Two paths that returned a record's NAME without checking field security are closed.** The
    `GetEntityRecordName` query took no user context at all, so a caller denied read on an entity's
    name field could still obtain it — and the foreign-key control in forms falls through to that
    query _precisely when_ the joined display column is denied, so the fallback that exists to handle
    a denial was the thing that defeated it. Separately, `BaseEntity.GetRecordName()` read through
    `Get()`, which throws for a denied field, and it runs automatically after every load and save —
    so denying an entity's name field made every record on it fail to open. Both now degrade to the
    primary key.
  - **A write refusal on a field you can read now names the missing permission** rather than using
    the ambiguous "does not exist on entity … or you do not have access to it". That wording exists
    to stop a caller probing which columns a deployment treats as sensitive, which is a question
    about fields they cannot _read_; when they can see the field and its value, it only tells them a
    field they are looking at might not exist. Read denials keep the ambiguous wording.
  - **The view-configuration panel no longer offers denied fields as columns.**

- 6ecfaa0: Relationship `UI.sortKey` orders first-class related rail items after Details. Hug-height related grids use a top-aligned inline empty state. Left-nav labels cap at 200px and show the full title on hover.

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

- b895f92: Angular DOM unit-testing — Phase 4 coverage push. Dev-only (test files + test-config/CI-gate scoping); no runtime change.

  Drives the Generic DOM-coverage ratchet (`scripts/dom-test-report.mjs … --max-none`) from **185 → 137** by writing DOM specs, in usage-ranked order, for every Generic Angular component appropriate for a DOM unit test. Highlights:
  - **Highest-leverage primitives** — `MjFormFieldComponent` (the field renderer behind ~4,000 usages) across its read/edit type matrix; the `ui-components` design system (`MJEmptyStateComponent`, the `mj-page-*` chrome family, `MJDropdown`/`MJCombobox`/`MJFilterPopover` via a new CDK-overlay test helper in `ng-test-utils`, the `mj-dialog` family, tabs, filter panel, left-nav).
  - **Form host stack** — `MjRecordFormContainer`, `MjFormToolbar`, `MjEntityFormHost`, `MjIsaRelatedPanel`, `FormPanelSlot`, `ExplorerEntityDataGrid`, `InteractiveForm`.
  - **Viewers, grids & dialogs** — `EntityDataGrid` + `QueryDataGrid` (AG-Grid chrome), `EntityViewer`, `ArtifactViewerPanel`, the ERD component family (`ERDComposite`/`MJEntityERD`/`ERDDiagram`), plus a broad set of panels/editors/dialogs across agents, artifacts, search, composer, list-management, scheduling, record-process-studio, user-routines, entity-action-ux, actions, and testing.
  - **`Angular/Bootstrap` onboarded** — the last untracked library tree gains a DOM test tier (`MJAuthShell`, `MJBootstrap`) and its own `--max-none=0` CI gate, so every shipped Angular library tree (Explorer, Generic, Bootstrap) is now gated.

  Reusable patterns established for the harder components: drive internal state before the first render (`setup`) rather than mutating post-render (unreliable under zoneless CD); stub the heavy core (AG-Grid, React bridge, SVG layout, plugin viewers) and spy async loaders so specs exercise the component's own chrome/wiring; add each component **and its injected services** to enumerated `tsconfig.spec.json` files (or AOT drops decorator metadata → NG0202).

  Deliberately **not** covered, and left at the 137 floor: five integration/e2e-tier orchestrators (`ConversationChatArea`, `MessageInput`, `RealtimeWhiteboardBoard`, `AITestHarness`, `RealtimeSessionOverlay`) — 1,800–4,600-line components with realtime/WebRTC/canvas cores or 14–30 dependencies, which belong in the browser regression suite rather than DOM units.

- e9c5b90: Add EntityViewerConfig.chrome (`workspace` | `embedded`). Embedded hides filter, view-mode toggle, record count, and pagination, and seeds the Grid plug-in with toolbar and pager off. Hosted grids no longer show a second Search box — the container already owns filter text.
- 78ea840: The entity data grid's load-error state now leads with a human message ("The server may be busy or briefly unreachable — retrying usually fixes this") instead of the raw transport error, keeps the technical detail as a de-emphasized parenthetical, and logs every load failure via LogError.
- 469461a: Photo/logo/avatar cells crop, center, and scale to the cell (28px circle in the grid, 48px circle on cards, 40px circle on timeline). AG Grid injects HTML without Angular attributes, so size is also inlined on the img. Timeline auto-binds PhotoURL/LogoURL as the card image. The header/pager total is a `count_only` RunView with IgnoreMaxRows so UserViewMaxRows (default 1000) cannot cap the count.
- 2d14c62: Add Image, Color, and JSON to EntityField.ExtendedType. Forms render an image thumbnail (including inline base64 / data URIs) with an edit-mode upload capped at the field's MaxLength, a color swatch + hex editor, and a pretty-printed JSON textarea. Entity-viewer grid/cards/timeline key image cells off ExtendedType rather than field-name heuristics. PhotoURL, LogoURL, and ImageURL are reclassified to Image with AutoUpdateExtendedType locked so CodeGen cannot overwrite them.
- 8d880cc: Split geo **read** (`SupportsGeoCoding`, maps, distance, virtual PrimaryAddress / `__mj_Latitude_{FK}`) from geo **write** (GeoCodeSyncService only when 1+ writable Geo\* fields exist; skip provider when native lat/lng already set). mj-sync `push.skipGeoCoding` per entity. Parallel push default 10 uses `CreateIndependentInstance()` (shared pool, own TX) instead of defaulting to 1. Durable AfterCreate without a queue submitter defers until transaction depth is 0 (fire-and-forget), not nested in the save.
- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- b46330e: Skip ClassFactory.CreateInstance when a view-type DriverClass has no registered descriptor. Seeded rows like TagCloudViewType no longer dump a fallback warning at Explorer boot.
- Updated dependencies [4273317]
- Updated dependencies [394d276]
- Updated dependencies [834f8d7]
- Updated dependencies [a987913]
- Updated dependencies [e533ce5]
- Updated dependencies [b1b24d7]
- Updated dependencies [2c826f7]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [b915983]
- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [b7819d2]
- Updated dependencies [394d276]
- Updated dependencies [c42c0e8]
- Updated dependencies [c1fea88]
- Updated dependencies [4586215]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [1a2ce13]
- Updated dependencies [4c1de04]
- Updated dependencies [0d3094c]
- Updated dependencies [255d506]
- Updated dependencies [0ec1980]
- Updated dependencies [1940a4d]
- Updated dependencies [07cb22e]
- Updated dependencies [1d2ffd4]
- Updated dependencies [c09c818]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [59def38]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [43f9133]
- Updated dependencies [469461a]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [de6eb14]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [8ec1515]
- Updated dependencies [9a905e8]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [c996a56]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [8d880cc]
- Updated dependencies [1fa6f6b]
- Updated dependencies [cefc302]
- Updated dependencies [841e6ea]
- Updated dependencies [394d276]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [080f4cd]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [d66a26a]
- Updated dependencies [c643ba3]
- Updated dependencies [e9e9873]
- Updated dependencies [1d88e00]
- Updated dependencies [647bd71]
- Updated dependencies [8288711]
- Updated dependencies [be0bdb2]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [d26e202]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [27e4d09]
- Updated dependencies [d90a3ea]
- Updated dependencies [23c2521]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [8ad04e8]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [98841bb]
- Updated dependencies [53c341c]
- Updated dependencies [394d276]
- Updated dependencies [b46330e]
- Updated dependencies [fccd0b2]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [0db4f4f]
- Updated dependencies [53d256f]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [cf2484c]
- Updated dependencies [7f3c60c]
- Updated dependencies [97aefcc]
- Updated dependencies [0967ba7]
- Updated dependencies [f5ec13b]
- Updated dependencies [de343b5]
- Updated dependencies [5fc861f]
- Updated dependencies [1748491]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fefca2]
- Updated dependencies [a1a8989]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
- Updated dependencies [905820a]
- Updated dependencies [394d276]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-shared-generic@6.1.0
  - @memberjunction/ng-ui-components@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ng-base-types@6.1.0
  - @memberjunction/ng-entity-action-ux@6.1.0
  - @memberjunction/ng-export-service@6.1.0
  - @memberjunction/ng-filter-builder@6.1.0
  - @memberjunction/ng-list-management@6.1.0
  - @memberjunction/ng-map-view@6.1.0
  - @memberjunction/ng-notifications@6.1.0
  - @memberjunction/ng-pagination@6.1.0
  - @memberjunction/ng-record-changes@6.1.0
  - @memberjunction/ng-timeline@6.1.0
  - @memberjunction/actions-base@6.1.0
  - @memberjunction/export-engine@6.1.0

## 6.1.0-edge.7

### Minor Changes

- c996a56: Field-Level Security: NOT NULL columns can now be restricted.

  **BREAKING (GraphQL schema).** Generated object types lose non-nullability on roughly **2,150 of
  4,650 restrictable fields, across all 384 generated object types** — `String!` becomes `String`, and
  likewise for the other scalars. Any external consumer holding GraphQL types generated against the
  previous schema will fail to compile against this one until those types are regenerated; a consumer
  that reads the fields without regenerating sees no runtime change. Input types are **not** affected,
  so no write contract changes. Non-nullability is retained only where field security is structurally
  incapable of stripping a value: primary keys and `__mj_` system columns.

  The guide previously said not to restrict a NOT NULL column, because the generated GraphQL object
  types marked those fields non-nullable and an FLS-omitted value then failed response serialization.
  That constraint is gone, and with it the largest gap in what the feature could actually protect —
  roughly 2,150 of 4,650 restrictable fields were off-limits, including the ~400 foreign-key display
  columns that inherit non-nullability from the key they display ("hide which client this contract
  belongs to" is a common ask, and it did not work).

  The underlying error was one wrong inference. A column's NOT NULL constraint and a GraphQL `!` say
  different things — "no ROW stores an empty value here" versus "every RESPONSE, to every caller,
  carries a value here" — and the second does not follow from the first. They coincided only while
  every caller saw every column of every row they could read, which is exactly what field security
  ends. Generated output types are now non-nullable only where FLS is structurally incapable of
  stripping a field: primary keys and `__mj_` system columns. **Input types are unchanged** — they
  carry the write contract, which the database constraint does still govern.

  Symptoms this removes, all of which required a denied NOT NULL column: single-record loads nulling
  the entire record, typed list queries nulling the entire query, and — the worst — a mutation whose
  write landed in the database while its response failed to serialize, so the client reported a
  failed save for an edit that had actually succeeded.

  **`ReadableFields___`** is added to every generated object type. Deleting a denied key server-side
  is not sufficient on its own: GraphQL emits every field the client _selected_, so a denied field
  that was asked for arrives as an explicit `null` indistinguishable from a genuine one. The client
  cannot settle that from its own metadata — that copy is stale in the window after a permission
  change, and may be filtered away entirely once metadata tiering lands. The server now states it
  in-band for the request that actually ran. It lists **readable** fields rather than denied ones
  deliberately: naming denied fields would hand back precisely what metadata filtering exists to
  withhold.

  Also in this release:
  - **Read-only fields no longer receive write permissions.** A joined display column or computed
    field cannot be written through the API by anyone, so Update and Create verbs on one decide
    nothing. Reconciliation was authoring `Allow` on both across ~1,000 such fields per qualifying
    role — rows that read as granted permissions and were inert. They are now `No Access`, the
    save-time guard refuses a rule that sets them, and the system-user access guard no longer reads
    their absence as lost access. Read is untouched.
  - **Two paths that returned a record's NAME without checking field security are closed.** The
    `GetEntityRecordName` query took no user context at all, so a caller denied read on an entity's
    name field could still obtain it — and the foreign-key control in forms falls through to that
    query _precisely when_ the joined display column is denied, so the fallback that exists to handle
    a denial was the thing that defeated it. Separately, `BaseEntity.GetRecordName()` read through
    `Get()`, which throws for a denied field, and it runs automatically after every load and save —
    so denying an entity's name field made every record on it fail to open. Both now degrade to the
    primary key.
  - **A write refusal on a field you can read now names the missing permission** rather than using
    the ambiguous "does not exist on entity … or you do not have access to it". That wording exists
    to stop a caller probing which columns a deployment treats as sensitive, which is a question
    about fields they cannot _read_; when they can see the field and its value, it only tells them a
    field they are looking at might not exist. Read denials keep the ambiguous wording.
  - **The view-configuration panel no longer offers denied fields as columns.**

### Patch Changes

- Updated dependencies [a987913]
- Updated dependencies [61b5612]
- Updated dependencies [ee15cf7]
- Updated dependencies [c996a56]
- Updated dependencies [c996a56]
- Updated dependencies [076fa5d]
- Updated dependencies [cf2484c]
- Updated dependencies [97aefcc]
- Updated dependencies [4cdfdcf]
- Updated dependencies [7fcdc2d]
  - @memberjunction/core-entities@6.1.0-edge.7
  - @memberjunction/core@6.1.0-edge.7
  - @memberjunction/ng-ui-components@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/actions-base@6.1.0-edge.7
  - @memberjunction/ng-base-types@6.1.0-edge.7
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.7
  - @memberjunction/ng-list-management@6.1.0-edge.7
  - @memberjunction/ng-map-view@6.1.0-edge.7
  - @memberjunction/ng-notifications@6.1.0-edge.7
  - @memberjunction/ng-record-changes@6.1.0-edge.7
  - @memberjunction/ng-shared-generic@6.1.0-edge.7
  - @memberjunction/ng-filter-builder@6.1.0-edge.7
  - @memberjunction/ng-timeline@6.1.0-edge.7
  - @memberjunction/ng-export-service@6.1.0-edge.7
  - @memberjunction/ng-pagination@6.1.0-edge.7
  - @memberjunction/export-engine@6.1.0-edge.7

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

- e9c5b90: Add EntityViewerConfig.chrome (`workspace` | `embedded`). Embedded hides filter, view-mode toggle, record count, and pagination, and seeds the Grid plug-in with toolbar and pager off. Hosted grids no longer show a second Search box — the container already owns filter text.
- 78ea840: The entity data grid's load-error state now leads with a human message ("The server may be busy or briefly unreachable — retrying usually fixes this") instead of the raw transport error, keeps the technical detail as a de-emphasized parenthetical, and logs every load failure via LogError.
- 469461a: Photo/logo/avatar cells crop, center, and scale to the cell (28px circle in the grid, 48px circle on cards, 40px circle on timeline). AG Grid injects HTML without Angular attributes, so size is also inlined on the img. Timeline auto-binds PhotoURL/LogoURL as the card image. The header/pager total is a `count_only` RunView with IgnoreMaxRows so UserViewMaxRows (default 1000) cannot cap the count.
- 2d14c62: Add Image, Color, and JSON to EntityField.ExtendedType. Forms render an image thumbnail (including inline base64 / data URIs) with an edit-mode upload capped at the field's MaxLength, a color swatch + hex editor, and a pretty-printed JSON textarea. Entity-viewer grid/cards/timeline key image cells off ExtendedType rather than field-name heuristics. PhotoURL, LogoURL, and ImageURL are reclassified to Image with AutoUpdateExtendedType locked so CodeGen cannot overwrite them.
- 8d880cc: Split geo **read** (`SupportsGeoCoding`, maps, distance, virtual PrimaryAddress / `__mj_Latitude_{FK}`) from geo **write** (GeoCodeSyncService only when 1+ writable Geo\* fields exist; skip provider when native lat/lng already set). mj-sync `push.skipGeoCoding` per entity. Parallel push default 10 uses `CreateIndependentInstance()` (shared pool, own TX) instead of defaulting to 1. Durable AfterCreate without a queue submitter defers until transaction depth is 0 (fire-and-forget), not nested in the save.
- 92f2ac9: Repo-wide sweep of code that assumed an entity's primary key is a single column named `ID`, plus a `PrimaryKeyCompliance` gate in `@memberjunction/core` so the pattern cannot come back.

  MJ supports primary keys with any column name(s) and type(s). Every MJ core entity happens to use `ID`, so hardcoding it works across the whole core product and silently breaks on customer entities mapped from external schemas — `Load()` rejects the invented field name, or a composite key is truncated to its first column. #4179 (search result click-through) was one instance; this sweep found the same shape in ~90 files and fixes all of it on top of the `CompositeKey.FromURLSegment` / `FromEntityRecord` / `ToCompactURLSegment` primitives introduced with that fix.

  **What changed, by kind**
  - **Literal `ID` key construction** (`{ FieldName: 'ID', Value: x }`, `LoadFromSingleKeyValuePair('ID', …)`, `FromKeyValuePair('ID', …)`) — ~135 sites. Where the entity is a literal MJ core entity the key is now `CompositeKey.FromID(x)`, the one sanctioned way to say "this entity's key is `ID`". Where the entity is a variable (an event's `EntityName`, an `entityInfo`, a configured entity) the key is `CompositeKey.FromURLSegment(entityInfo, recordId)`, which reads a bare value or a `F1|v1||F2|v2` segment against the entity's real primary key(s).
  - **`PrimaryKeys[0]` → `FirstPrimaryKey`** — 39 sites. Same semantics, a named accessor the gate can track. IS-A shared-key and keyset uses are annotated `// first-pk-ok`.
  - **Real defects fixed** (arbitrary entity keyed as `ID`): Mobile app record load/edit/offline sync; the generic form overlay; the ERD "open record" path; version-history label/diff/micro-view links (which stripped `ID|` off a stored key and re-wrapped the value as `ID`); `RestoreEngine` and `buildPrimaryKeyForLoad`; the Apollo enrichment connector (six `GetEntityObject(configuredEntity, FromID(record.ID))` calls); geocoding record reload; List Detail record-open (composite keys now open instead of showing a notice); `EmbeddedRecord`; `DatabaseReferenceScanner`; hardcoded `ID` filters on a variable entity in Data Explorer's record load, Predictive Studio's label lookup, the realtime-widget visitor identity lookup, `DuplicateRecordDetector.LoadRecordsByListID`, and MetadataSync's `@lookup` GUID conversion.
  - **REST API**: `EntityCRUDHandler` / `RESTEndpointHandler` built the key from the `:id` segment for single-column keys only and threw "Composite primary keys are not supported". Both now accept a bare value or a URL-encoded `Field1|Value1||Field2|Value2` segment. Single-column behavior is unchanged.
  - **One serializer instead of eight**: `ListOperations.serializeRecordId`, `list-set-operations.serializeRecordId`, RecordSetProcessor's `serializeRecordId`, `GetListRecordsAction`'s inline copy, `MJListDetailEntityExtended.BuildRecordID` / `GetCompositeKey`, `record.util.buildCompositeKey`, `VersionHistory.buildCompositeKeyFromRecord` and `ChangeDetector.buildDeleteItem` all delegate to `CompositeKey.FromEntityRecord(...).ToCompactURLSegment()` / `FromURLSegment(...)`. Output is byte-identical for single-column keys.

  **`FirstPrimaryKey` triage** — every one of the ~390 `FirstPrimaryKey` / `FromID` uses in the repo was read in context and either rewritten or annotated with a reason (154 annotations). Real defects found and fixed along the way, all of the shape "first key column used as the whole key" on an entity that can be composite-keyed:
  - **Data providers**: the deterministic `ORDER BY` fallback for row-limited queries ordered by the first key column only, leaving composite-key pages in undefined order; it now orders by every key column. Saved-view run logging / exclusion and the `{%UserView%}` template subquery, whose persisted `RecordID` cannot hold a composite key, now refuse loudly instead of excluding wrong rows. The dependency-link subquery now predicates on the full key. Single-column SQL is byte-identical.
  - **CodeGen**: generated cascade delete/update procs bound the child FK to `@<firstPK>` regardless of which parent key column the FK references; a composite key containing an identity column dropped the other key columns from the generated INSERT (both providers); the PostgreSQL JSON-arg `spCreate` inserted only the first key column; the generated join-grid/timeline filters and the GraphQL audit-log `RecordID` truncated composite keys. Single-key generator output verified byte-identical against `HEAD` (168 shapes).
  - **Smart cache** (`ProviderBase` differential merge): keyed rows on the first PK, so composite-key deletes never applied and rows sharing the first column collapsed.
  - **Integration push sync**: composed record identity from the first key column while the record map stores all columns joined, so every already-synced composite-key row was re-created externally as a duplicate on each full push; the changed-record path silently dropped rows.
  - **Scheduled geocoding orphan cleanup** (destructive): compared a cast of the first key column to a `RecordID` holding all columns, so every geocode row for a composite-key entity was deleted on each run.
  - **Lists**: list membership, export and add-record paths filtered on the first key column and wrote only its value into `ListDetail.RecordID`; Explorer "open record" paths on user-selected entities, duplicate detection, omnibar record search, Data Explorer deep links, the sharing center revoke, recent-access, tree dropdowns, the mobile app's record ids and offline queue.
  - **AI**: duplicate detection, vector sync record ids, Predictive Studio list scope and write-back; the Recommendations engine also wrote a record id into `SourceEntityID` (an FK to Entities) and never set `SourceEntityRecordID`.
  - **Apollo enrichment**: `Accounts` (a customer entity) loaded by literal `ID`; the contacts path read its key off an entity that had never been loaded.
  - Every `entityInfo.FirstPrimaryKey?.Name ?? 'ID'` fallback is gone; where the entity can be missing the code now fails loudly instead of inventing `ID`.

  **The gate** — `packages/MJCore/src/__tests__/PrimaryKeyCompliance.test.ts`, modelled on `MultiProviderCompliance` / `UUIDCompliance`:
  1. _Strict_: a key built with a literal `ID` field name. Marker `// pk-literal-ok: <reason>`.
  2. _Strict_: `PrimaryKeys[0]` / `PrimaryKeys.at(0)`.
  3. _Strict_: `FirstPrimaryKey` and `CompositeKey.FromID(`. These are legitimate only where MJ is single-column by design (foreign-key targets, keyset `ORDER BY` / `AfterKey`, IS-A shared keys, core entities), so every use must be self-evidently on a core entity or say why: `FromID` is exempt when a `'MJ: …'` entity literal is on the same line or within 8 lines above (the `GetEntityObject` / `OpenEntityRecord` naming the core entity); everything else carries `// first-pk-ok: <reason>` on the same line, reason mandatory.
  4. _Strict_: an `ID = …` / `ID IN (…)` `ExtraFilter` or `Fields: ['ID']` within eight lines of an `EntityName:` that is a variable rather than a string literal or ALL_CAPS constant. Marker `// pk-filter-ok: <reason>`.

  Generated code, tests, `dist/`, and the `TestingFramework` / `UnitTesting` packages are not scanned. The rule is written up in `.claude/rules/data-access.md` § "Primary keys: never assume a column named ID". There is no baseline file: all four gates are strict.

  No public signatures change; every edit is additive or a same-shape substitution, so this is `patch` throughout.

- Updated dependencies [2c826f7]
- Updated dependencies [b915983]
- Updated dependencies [b7819d2]
- Updated dependencies [c1fea88]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [4c1de04]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [43f9133]
- Updated dependencies [469461a]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [38d4482]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [9f73528]
- Updated dependencies [63bc733]
- Updated dependencies [92f2ac9]
- Updated dependencies [98841bb]
- Updated dependencies [0677595]
- Updated dependencies [2be2960]
- Updated dependencies [7f3c60c]
- Updated dependencies [1748491]
- Updated dependencies [7fefca2]
- Updated dependencies [b00a985]
- Updated dependencies [041865c]
  - @memberjunction/core-entities@6.1.0-edge.6
  - @memberjunction/ng-base-types@6.1.0-edge.6
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.6
  - @memberjunction/ng-export-service@6.1.0-edge.6
  - @memberjunction/ng-filter-builder@6.1.0-edge.6
  - @memberjunction/ng-list-management@6.1.0-edge.6
  - @memberjunction/ng-map-view@6.1.0-edge.6
  - @memberjunction/ng-notifications@6.1.0-edge.6
  - @memberjunction/ng-pagination@6.1.0-edge.6
  - @memberjunction/ng-record-changes@6.1.0-edge.6
  - @memberjunction/ng-shared-generic@6.1.0-edge.6
  - @memberjunction/ng-timeline@6.1.0-edge.6
  - @memberjunction/ng-ui-components@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/actions-base@6.1.0-edge.6
  - @memberjunction/export-engine@6.1.0-edge.6

## 6.1.0-edge.5

### Patch Changes

- Updated dependencies [4273317]
- Updated dependencies [b1b24d7]
- Updated dependencies [c42c0e8]
- Updated dependencies [1a2ce13]
- Updated dependencies [1940a4d]
- Updated dependencies [1d2ffd4]
- Updated dependencies [c09c818]
- Updated dependencies [d66a26a]
- Updated dependencies [23c2521]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/ng-shared-generic@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ng-ui-components@6.1.0-edge.5
  - @memberjunction/ng-list-management@6.1.0-edge.5
  - @memberjunction/ng-map-view@6.1.0-edge.5
  - @memberjunction/ng-record-changes@6.1.0-edge.5
  - @memberjunction/actions-base@6.1.0-edge.5
  - @memberjunction/ng-base-types@6.1.0-edge.5
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.5
  - @memberjunction/ng-notifications@6.1.0-edge.5
  - @memberjunction/ng-filter-builder@6.1.0-edge.5
  - @memberjunction/ng-timeline@6.1.0-edge.5
  - @memberjunction/ng-export-service@6.1.0-edge.5
  - @memberjunction/ng-pagination@6.1.0-edge.5
  - @memberjunction/export-engine@6.1.0-edge.5

## 6.1.0-edge.4

### Patch Changes

- Updated dependencies [e533ce5]
- Updated dependencies [4586215]
- Updated dependencies [e2ad3c0]
- Updated dependencies [a5f92d2]
- Updated dependencies [de6eb14]
- Updated dependencies [1fa6f6b]
- Updated dependencies [00a2483]
- Updated dependencies [8f199e2]
- Updated dependencies [647bd71]
- Updated dependencies [d90a3ea]
- Updated dependencies [8ad04e8]
- Updated dependencies [53c341c]
- Updated dependencies [0db4f4f]
- Updated dependencies [a1a8989]
- Updated dependencies [d078c54]
  - @memberjunction/core-entities@6.1.0-edge.4
  - @memberjunction/global@6.1.0-edge.4
  - @memberjunction/core@6.1.0-edge.4
  - @memberjunction/actions-base@6.1.0-edge.4
  - @memberjunction/ng-base-types@6.1.0-edge.4
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.4
  - @memberjunction/ng-list-management@6.1.0-edge.4
  - @memberjunction/ng-map-view@6.1.0-edge.4
  - @memberjunction/ng-notifications@6.1.0-edge.4
  - @memberjunction/ng-record-changes@6.1.0-edge.4
  - @memberjunction/ng-shared-generic@6.1.0-edge.4
  - @memberjunction/ng-filter-builder@6.1.0-edge.4
  - @memberjunction/ng-timeline@6.1.0-edge.4
  - @memberjunction/ng-export-service@6.1.0-edge.4
  - @memberjunction/ng-ui-components@6.1.0-edge.4
  - @memberjunction/ng-pagination@6.1.0-edge.4
  - @memberjunction/export-engine@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- 6ecfaa0: Relationship `UI.sortKey` orders first-class related rail items after Details. Hug-height related grids use a top-aligned inline empty state. Left-nav labels cap at 200px and show the full title on hover.

### Patch Changes

- b46330e: Skip ClassFactory.CreateInstance when a view-type DriverClass has no registered descriptor. Seeded rows like TagCloudViewType no longer dump a fallback warning at Explorer boot.
- Updated dependencies [834f8d7]
- Updated dependencies [07cb22e]
- Updated dependencies [711c208]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [06ccfb2]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [8ec1515]
- Updated dependencies [f5ec13b]
- Updated dependencies [50987c4]
- Updated dependencies [7b4abe7]
- Updated dependencies [051e0ff]
- Updated dependencies [95fc3e6]
- Updated dependencies [cefc302]
- Updated dependencies [bbb7fcc]
- Updated dependencies [b8130f3]
- Updated dependencies [c643ba3]
- Updated dependencies [be0bdb2]
- Updated dependencies [68b9cf0]
- Updated dependencies [2741d46]
- Updated dependencies [048c5ce]
- Updated dependencies [7300953]
- Updated dependencies [7300953]
- Updated dependencies [b46330e]
- Updated dependencies [84f276e]
- Updated dependencies [6ecfaa0]
- Updated dependencies [53d256f]
- Updated dependencies [f5ec13b]
- Updated dependencies [ca3657d]
- Updated dependencies [1bd9674]
- Updated dependencies [d0a2a55]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ng-base-types@6.1.0-edge.3
  - @memberjunction/ng-notifications@6.1.0-edge.3
  - @memberjunction/ng-ui-components@6.1.0-edge.3
  - @memberjunction/actions-base@6.1.0-edge.3
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.3
  - @memberjunction/ng-list-management@6.1.0-edge.3
  - @memberjunction/ng-map-view@6.1.0-edge.3
  - @memberjunction/ng-record-changes@6.1.0-edge.3
  - @memberjunction/ng-shared-generic@6.1.0-edge.3
  - @memberjunction/ng-filter-builder@6.1.0-edge.3
  - @memberjunction/ng-timeline@6.1.0-edge.3
  - @memberjunction/ng-export-service@6.1.0-edge.3
  - @memberjunction/ng-pagination@6.1.0-edge.3
  - @memberjunction/export-engine@6.1.0-edge.3

## 6.1.0-edge.2

### Patch Changes

- Updated dependencies [255d506]
- Updated dependencies [59def38]
- Updated dependencies [080f4cd]
- Updated dependencies [8288711]
- Updated dependencies [48ff99f]
- Updated dependencies [fccd0b2]
- Updated dependencies [0967ba7]
- Updated dependencies [de343b5]
- Updated dependencies [15319b4]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/core-entities@6.1.0-edge.2
  - @memberjunction/actions-base@6.1.0-edge.2
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/ng-base-types@6.1.0-edge.2
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.2
  - @memberjunction/ng-list-management@6.1.0-edge.2
  - @memberjunction/ng-map-view@6.1.0-edge.2
  - @memberjunction/ng-notifications@6.1.0-edge.2
  - @memberjunction/ng-record-changes@6.1.0-edge.2
  - @memberjunction/ng-shared-generic@6.1.0-edge.2
  - @memberjunction/ng-filter-builder@6.1.0-edge.2
  - @memberjunction/ng-timeline@6.1.0-edge.2
  - @memberjunction/ng-export-service@6.1.0-edge.2
  - @memberjunction/ng-ui-components@6.1.0-edge.2
  - @memberjunction/ng-pagination@6.1.0-edge.2
  - @memberjunction/export-engine@6.1.0-edge.2

## 6.1.0-edge.1

### Minor Changes

- 394d276: UI capabilities hoisted from the BizApps accounting app (battle-tested there against live data):
  - **`mj-left-nav` desktop collapse (opt-in):** `[Collapsible]` + two-way `[(Collapsed)]` + `CollapsedWidth` render a locked-position double-angle toggle chip and an icons-only collapsed strip — labels visually hidden but kept in the a11y tree, section labels folded to divider lines, badges docked on the icon corner, per-item tooltips auto-enabled (`IconOnly` also available standalone for externally-narrowed rails). Consumer owns/persists the state; deliberately no hover-to-peek. Richer rail content is handled rather than assumed away: tree sections fold to their top level while collapsed (with a top-level item standing in as active — `aria-current="true"` — for an active descendant, and `ExpandedIds` untouched so the tree returns intact on expand), icon-less items render a label monogram instead of collapsing to a blank hit-target, and the whole collapsed behavior is viewport-gated to match its ≥701px styling, so a persisted `Collapsed` never follows the user into the ≤700px drawer.
  - **New `mj-workspace-card` + `mj-workspace-tab-strip` + `MJWorkspaceTabStore`:** the workspace pattern — browser-style draft tabs (open/switch/drag-reorder/close, dirty-dot, rejected/complete states) over a pure, exhaustively unit-tested tab state machine, wrapped in a slotted card frame (identity band, scrolling body, opt-in standardized confirm/draft/discard footer). Plus `mjTip`, a delayed non-interactive truncation tooltip.
  - **`mj-entity-data-grid`:** new `[FillWidth]` input appends an inert trailing filler column so row banding reaches the container edge without stretching real columns; `width: 'auto'` + `maxWidth` column configs now actually map to AG Grid flex sizing (previously silently ignored) and survive saved-grid-state restores; `computeFieldsList` exported from `record.util` and now takes the host's column list, so a page that declares `[Columns]` gets those fields SELECTed instead of rendering empty cells — including columns declared `visible: false`, which stay in the column model and can be re-shown, and with names resolved to the entity's own casing so a differently-cased column is never requested twice.

### Patch Changes

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
- Updated dependencies [394d276]
  - @memberjunction/ng-ui-components@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ng-base-types@6.1.0-edge.1
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.1
  - @memberjunction/ng-export-service@6.1.0-edge.1
  - @memberjunction/ng-filter-builder@6.1.0-edge.1
  - @memberjunction/ng-list-management@6.1.0-edge.1
  - @memberjunction/ng-map-view@6.1.0-edge.1
  - @memberjunction/ng-notifications@6.1.0-edge.1
  - @memberjunction/ng-pagination@6.1.0-edge.1
  - @memberjunction/ng-record-changes@6.1.0-edge.1
  - @memberjunction/ng-shared-generic@6.1.0-edge.1
  - @memberjunction/ng-timeline@6.1.0-edge.1
  - @memberjunction/actions-base@6.1.0-edge.1
  - @memberjunction/export-engine@6.1.0-edge.1
  - @memberjunction/global@6.1.0-edge.1

## 6.1.0-edge.0

### Patch Changes

- b895f92: Angular DOM unit-testing — Phase 4 coverage push. Dev-only (test files + test-config/CI-gate scoping); no runtime change.

  Drives the Generic DOM-coverage ratchet (`scripts/dom-test-report.mjs … --max-none`) from **185 → 137** by writing DOM specs, in usage-ranked order, for every Generic Angular component appropriate for a DOM unit test. Highlights:
  - **Highest-leverage primitives** — `MjFormFieldComponent` (the field renderer behind ~4,000 usages) across its read/edit type matrix; the `ui-components` design system (`MJEmptyStateComponent`, the `mj-page-*` chrome family, `MJDropdown`/`MJCombobox`/`MJFilterPopover` via a new CDK-overlay test helper in `ng-test-utils`, the `mj-dialog` family, tabs, filter panel, left-nav).
  - **Form host stack** — `MjRecordFormContainer`, `MjFormToolbar`, `MjEntityFormHost`, `MjIsaRelatedPanel`, `FormPanelSlot`, `ExplorerEntityDataGrid`, `InteractiveForm`.
  - **Viewers, grids & dialogs** — `EntityDataGrid` + `QueryDataGrid` (AG-Grid chrome), `EntityViewer`, `ArtifactViewerPanel`, the ERD component family (`ERDComposite`/`MJEntityERD`/`ERDDiagram`), plus a broad set of panels/editors/dialogs across agents, artifacts, search, composer, list-management, scheduling, record-process-studio, user-routines, entity-action-ux, actions, and testing.
  - **`Angular/Bootstrap` onboarded** — the last untracked library tree gains a DOM test tier (`MJAuthShell`, `MJBootstrap`) and its own `--max-none=0` CI gate, so every shipped Angular library tree (Explorer, Generic, Bootstrap) is now gated.

  Reusable patterns established for the harder components: drive internal state before the first render (`setup`) rather than mutating post-render (unreliable under zoneless CD); stub the heavy core (AG-Grid, React bridge, SVG layout, plugin viewers) and spy async loaders so specs exercise the component's own chrome/wiring; add each component **and its injected services** to enumerated `tsconfig.spec.json` files (or AOT drops decorator metadata → NG0202).

  Deliberately **not** covered, and left at the 137 floor: five integration/e2e-tier orchestrators (`ConversationChatArea`, `MessageInput`, `RealtimeWhiteboardBoard`, `AITestHarness`, `RealtimeSessionOverlay`) — 1,800–4,600-line components with realtime/WebRTC/canvas cores or 14–30 dependencies, which belong in the browser regression suite rather than DOM units.

- Updated dependencies [b895f92]
- Updated dependencies [b895f92]
- Updated dependencies [2412415]
- Updated dependencies [9699d0e]
- Updated dependencies [052b4c7]
- Updated dependencies [9a905e8]
- Updated dependencies [841e6ea]
- Updated dependencies [1d88e00]
- Updated dependencies [d26e202]
- Updated dependencies [27e4d09]
  - @memberjunction/ng-ui-components@6.1.0-edge.0
  - @memberjunction/ng-entity-action-ux@6.1.0-edge.0
  - @memberjunction/ng-list-management@6.1.0-edge.0
  - @memberjunction/ng-record-changes@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/actions-base@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/ng-filter-builder@6.1.0-edge.0
  - @memberjunction/ng-timeline@6.1.0-edge.0
  - @memberjunction/ng-base-types@6.1.0-edge.0
  - @memberjunction/ng-map-view@6.1.0-edge.0
  - @memberjunction/ng-notifications@6.1.0-edge.0
  - @memberjunction/ng-shared-generic@6.1.0-edge.0
  - @memberjunction/ng-export-service@6.1.0-edge.0
  - @memberjunction/ng-pagination@6.1.0-edge.0
  - @memberjunction/export-engine@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/actions-base@6.0.0
  - @memberjunction/ng-base-types@6.0.0
  - @memberjunction/ng-entity-action-ux@6.0.0
  - @memberjunction/ng-filter-builder@6.0.0
  - @memberjunction/ng-list-management@6.0.0
  - @memberjunction/ng-map-view@6.0.0
  - @memberjunction/ng-notifications@6.0.0
  - @memberjunction/ng-record-changes@6.0.0
  - @memberjunction/ng-shared-generic@6.0.0
  - @memberjunction/ng-timeline@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/ng-export-service@6.0.0
  - @memberjunction/ng-pagination@6.0.0
  - @memberjunction/ng-ui-components@6.0.0
  - @memberjunction/export-engine@6.0.0
  - @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/actions-base@5.51.0
  - @memberjunction/ng-base-types@5.51.0
  - @memberjunction/ng-entity-action-ux@5.51.0
  - @memberjunction/ng-filter-builder@5.51.0
  - @memberjunction/ng-list-management@5.51.0
  - @memberjunction/ng-map-view@5.51.0
  - @memberjunction/ng-notifications@5.51.0
  - @memberjunction/ng-record-changes@5.51.0
  - @memberjunction/ng-shared-generic@5.51.0
  - @memberjunction/ng-timeline@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/ng-export-service@5.51.0
  - @memberjunction/ng-pagination@5.51.0
  - @memberjunction/ng-ui-components@5.51.0
  - @memberjunction/export-engine@5.51.0
  - @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

- 0ba33b3: Client-issue batch fixes. Exports (Query viewer, Data Explorer, and User Views) now cover the FULL result set — capped at 100k with an over-cap warning — instead of just the on-screen page, and the Data Explorer toolbar Export button opens a unified Excel/CSV/JSON dialog for every view type (Grid/Cards/Map/Timeline). UI-role users can now create and manage Lists, with owner-scoped delete (or Developer/Integration) enforced server-side on BOTH Lists and List Details — a List Detail's authorization is scoped through its parent List's owner, so a user can't delete membership rows of lists they don't own. Also: grid quick-filter matches hidden columns, primary-key integer columns render without thousands separators, the Queries search-box icon/placeholder overlap is fixed, and the streaming thinking-tag stripper no longer leaks partial `<think>`/`</think>` tags split across chunks — and now flushes a genuine trailing tag-prefix (e.g. a response ending in `<`) at end of stream instead of dropping it.
- Updated dependencies [938ae80]
- Updated dependencies [623dfc5]
- Updated dependencies [8ce3356]
- Updated dependencies [12691e3]
- Updated dependencies [1afdc40]
- Updated dependencies [ce6374c]
- Updated dependencies [deb02b4]
- Updated dependencies [764d6f6]
- Updated dependencies [0ba33b3]
- Updated dependencies [dd04a24]
  - @memberjunction/core-entities@5.50.0
  - @memberjunction/core@5.50.0
  - @memberjunction/actions-base@5.50.0
  - @memberjunction/ng-base-types@5.50.0
  - @memberjunction/ng-entity-action-ux@5.50.0
  - @memberjunction/ng-list-management@5.50.0
  - @memberjunction/ng-map-view@5.50.0
  - @memberjunction/ng-notifications@5.50.0
  - @memberjunction/ng-record-changes@5.50.0
  - @memberjunction/ng-shared-generic@5.50.0
  - @memberjunction/ng-filter-builder@5.50.0
  - @memberjunction/ng-timeline@5.50.0
  - @memberjunction/ng-export-service@5.50.0
  - @memberjunction/ng-ui-components@5.50.0
  - @memberjunction/ng-pagination@5.50.0
  - @memberjunction/export-engine@5.50.0
  - @memberjunction/global@5.50.0

## 5.49.0

### Patch Changes

- Updated dependencies [463aa51]
- Updated dependencies [c5e4b9e]
- Updated dependencies [4c441dd]
- Updated dependencies [1e5b9b2]
- Updated dependencies [a8cb2b6]
- Updated dependencies [13d9b8e]
- Updated dependencies [505c8b5]
- Updated dependencies [1a15bd2]
- Updated dependencies [85575cf]
- Updated dependencies [9c07270]
- Updated dependencies [e945700]
- Updated dependencies [1475e6c]
- Updated dependencies [6d0ec83]
- Updated dependencies [70c658c]
  - @memberjunction/core@5.49.0
  - @memberjunction/core-entities@5.49.0
  - @memberjunction/global@5.49.0
  - @memberjunction/ng-export-service@5.49.0
  - @memberjunction/ng-list-management@5.49.0
  - @memberjunction/ng-map-view@5.49.0
  - @memberjunction/ng-record-changes@5.49.0
  - @memberjunction/ng-shared-generic@5.49.0
  - @memberjunction/ng-timeline@5.49.0
  - @memberjunction/ng-ui-components@5.49.0
  - @memberjunction/actions-base@5.49.0
  - @memberjunction/ng-base-types@5.49.0
  - @memberjunction/ng-entity-action-ux@5.49.0
  - @memberjunction/ng-filter-builder@5.49.0
  - @memberjunction/ng-pagination@5.49.0
  - @memberjunction/export-engine@5.49.0

## 5.48.0

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/ng-list-management@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/actions-base@5.48.0
  - @memberjunction/ng-base-types@5.48.0
  - @memberjunction/ng-entity-action-ux@5.48.0
  - @memberjunction/ng-filter-builder@5.48.0
  - @memberjunction/ng-map-view@5.48.0
  - @memberjunction/ng-record-changes@5.48.0
  - @memberjunction/ng-shared-generic@5.48.0
  - @memberjunction/ng-timeline@5.48.0
  - @memberjunction/ng-export-service@5.48.0
  - @memberjunction/ng-pagination@5.48.0
  - @memberjunction/ng-ui-components@5.48.0
  - @memberjunction/export-engine@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/actions-base@5.47.0
  - @memberjunction/ng-base-types@5.47.0
  - @memberjunction/ng-entity-action-ux@5.47.0
  - @memberjunction/ng-filter-builder@5.47.0
  - @memberjunction/ng-list-management@5.47.0
  - @memberjunction/ng-map-view@5.47.0
  - @memberjunction/ng-record-changes@5.47.0
  - @memberjunction/ng-shared-generic@5.47.0
  - @memberjunction/ng-timeline@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/ng-export-service@5.47.0
  - @memberjunction/ng-pagination@5.47.0
  - @memberjunction/ng-ui-components@5.47.0
  - @memberjunction/export-engine@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/actions-base@5.46.0
  - @memberjunction/ng-base-types@5.46.0
  - @memberjunction/ng-entity-action-ux@5.46.0
  - @memberjunction/ng-filter-builder@5.46.0
  - @memberjunction/ng-list-management@5.46.0
  - @memberjunction/ng-map-view@5.46.0
  - @memberjunction/ng-record-changes@5.46.0
  - @memberjunction/ng-shared-generic@5.46.0
  - @memberjunction/ng-timeline@5.46.0
  - @memberjunction/ng-export-service@5.46.0
  - @memberjunction/ng-pagination@5.46.0
  - @memberjunction/ng-ui-components@5.46.0
  - @memberjunction/export-engine@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ng-list-management@5.45.1
- @memberjunction/ng-entity-action-ux@5.45.1
- @memberjunction/ng-record-changes@5.45.1
- @memberjunction/actions-base@5.45.1
- @memberjunction/ng-base-types@5.45.1
- @memberjunction/ng-export-service@5.45.1
- @memberjunction/ng-filter-builder@5.45.1
- @memberjunction/ng-map-view@5.45.1
- @memberjunction/ng-pagination@5.45.1
- @memberjunction/ng-shared-generic@5.45.1
- @memberjunction/ng-timeline@5.45.1
- @memberjunction/ng-ui-components@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/core-entities@5.45.1
- @memberjunction/export-engine@5.45.1
- @memberjunction/global@5.45.1

## 5.45.0

### Patch Changes

- Updated dependencies [45d121b]
- Updated dependencies [21e33fe]
- Updated dependencies [b7cf50f]
- Updated dependencies [13716e4]
- Updated dependencies [f4f11fa]
- Updated dependencies [e370816]
- Updated dependencies [fbee64c]
- Updated dependencies [b2927f1]
- Updated dependencies [6125dcd]
- Updated dependencies [c1f2d3d]
- Updated dependencies [0b1e009]
  - @memberjunction/core@5.45.0
  - @memberjunction/ng-ui-components@5.45.0
  - @memberjunction/core-entities@5.45.0
  - @memberjunction/global@5.45.0
  - @memberjunction/actions-base@5.45.0
  - @memberjunction/ng-base-types@5.45.0
  - @memberjunction/ng-entity-action-ux@5.45.0
  - @memberjunction/ng-filter-builder@5.45.0
  - @memberjunction/ng-list-management@5.45.0
  - @memberjunction/ng-map-view@5.45.0
  - @memberjunction/ng-record-changes@5.45.0
  - @memberjunction/ng-shared-generic@5.45.0
  - @memberjunction/ng-timeline@5.45.0
  - @memberjunction/ng-export-service@5.45.0
  - @memberjunction/ng-pagination@5.45.0
  - @memberjunction/export-engine@5.45.0

## 5.44.0

### Patch Changes

- e84c85b: Fix saved views not appearing in the view selector until a page reload. The selector now reacts to UserViewEngine cache changes via ObserveProperty, so created/updated/duplicated/deleted views refresh the dropdown immediately, eliminating the stale-cache race after a save.
- f8be8a0: Consolidate collapsible/disclosure UI onto the canonical `<mj-accordion-panel>` across MJ Explorer, and level up the accordion component itself.

  **`@memberjunction/ng-ui-components` (the component):**
  - New **`MJAccordionModule`** — bundles the panel + all three slot directives (`mjAccordionTitle`, `mjAccordionActions`, `mjAccordionBody`) so consumers import one symbol instead of four (works in both NgModule and standalone `imports`). An NgModule is used because AOT can't expand a value-array across a compiled-package boundary (NG1010) and an `as const` tuple is rejected by the `imports` type (TS2322).
  - New lazy **`[mjAccordionBody]`** slot — heavy bodies (code editors, grids, charts) instantiate on first expand and stay alive for animated re-toggle, so consumers don't have to reason about content weight or hand-write `@if (expanded)`.
  - Hardening: `--sm`/`--disabled`/`--muted-icon` modifiers scoped to child combinators (no nested-panel style bleed); `hasBeenExpanded` made non-public per naming conventions; added a DOM test proving the module exposes every declarable.

  **~50 disclosure surfaces migrated** from bespoke `<div (click)>`-header + `@if` markup to `<mj-accordion-panel>` across 20 Angular packages — dashboard-viewer config panels, DevTools Class Registry, Version History diff/snapshot groups, the test-run dialog, Explorer section toggles (about-dialog, sql-logging, SystemDiagnostics, App Roles, Home add-pin, Integration activity, Actions/Permissions/Credentials/Testing/ComponentStudio), and Generic components (agents, clustering, conversations, search, entity-viewer, filter-builder, record-tags, resource-permissions, core-entity-forms). Each replaces a non-focusable `<div (click)>` header with a real `<button [attr.aria-expanded]>` — a genuine accessibility improvement, not cosmetic — and deletes the per-consumer collapse chrome CSS. Card-based collapsibles, trees, and fill-panes are intentionally out of scope (they route to their own primitives).

  No public API changes in the consumer packages (internal refactor). Verified: all affected package test suites pass, CI UI gates green (design tokens + button overrides), and a full audit confirmed side-effects preserved with two visual regressions caught and fixed (SystemDiagnostics severity tint restored with semantic tokens; cluster-scatter members list scroll-confined via `[Fill]`).
  </content>

- 0476455: Migrate inline empty-state placeholders to the canonical `<mj-empty-state>` component across Explorer and Generic Angular packages (UI-consistency objective O4), wiring the component into the packages that needed it (and adding `@memberjunction/ng-ui-components` as a dependency where missing). Also fixes reset-filter CTA correctness in three picker dialogs (sub-agent selector, add-action, action gallery) where the handler cleared only a subset of the active filter dimensions, and refines the UI adoption measurement script with a transparent three-tier empty-state count (raw widened → non-placeholder false-positives → wrappers-around-migrated → genuine).
- 9f96357: Fix MJ Explorer view configuration (#2974): "Visible Columns" edits now reflect in the grid (the grid view type is backed by the canonical UserView.GridState rather than a divergent per-view-type copy), and the "Manage Columns" toolbar item now opens the config panel instead of doing nothing. Embedded/related-entity grids (custom-form and list-detail) suppress the column chooser since they aren't saved User Views.
- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [f8be8a0]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [1e5e449]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [0476455]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ng-ui-components@5.44.0
  - @memberjunction/ng-filter-builder@5.44.0
  - @memberjunction/ng-entity-action-ux@5.44.0
  - @memberjunction/ng-list-management@5.44.0
  - @memberjunction/ng-record-changes@5.44.0
  - @memberjunction/ng-timeline@5.44.0
  - @memberjunction/actions-base@5.44.0
  - @memberjunction/ng-base-types@5.44.0
  - @memberjunction/ng-map-view@5.44.0
  - @memberjunction/ng-shared-generic@5.44.0
  - @memberjunction/ng-export-service@5.44.0
  - @memberjunction/ng-pagination@5.44.0
  - @memberjunction/export-engine@5.44.0

## 5.43.0

### Patch Changes

- Updated dependencies [40eb4e0]
- Updated dependencies [9f6aa87]
- Updated dependencies [9200b13]
- Updated dependencies [ad8d8f1]
- Updated dependencies [a4cdfb0]
- Updated dependencies [54183aa]
  - @memberjunction/core@5.43.0
  - @memberjunction/global@5.43.0
  - @memberjunction/core-entities@5.43.0
  - @memberjunction/ng-ui-components@5.43.0
  - @memberjunction/ng-pagination@5.43.0
  - @memberjunction/actions-base@5.43.0
  - @memberjunction/ng-base-types@5.43.0
  - @memberjunction/ng-entity-action-ux@5.43.0
  - @memberjunction/ng-filter-builder@5.43.0
  - @memberjunction/ng-list-management@5.43.0
  - @memberjunction/ng-map-view@5.43.0
  - @memberjunction/ng-record-changes@5.43.0
  - @memberjunction/ng-shared-generic@5.43.0
  - @memberjunction/ng-timeline@5.43.0
  - @memberjunction/ng-export-service@5.43.0
  - @memberjunction/export-engine@5.43.0

## 5.42.0

### Patch Changes

- ccaf49b: Fix view-config drawer overlapping the dashboard header in Data Explorer: stack `.content-body` above `.content-header`, position the sliding panel below the 60px shell header, and update view-workspace flex sizing to fill the new flex row.
- Updated dependencies [313c1c5]
- Updated dependencies [9b9b484]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/ng-ui-components@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/ng-list-management@5.42.0
  - @memberjunction/ng-record-changes@5.42.0
  - @memberjunction/ng-base-types@5.42.0
  - @memberjunction/ng-filter-builder@5.42.0
  - @memberjunction/ng-map-view@5.42.0
  - @memberjunction/ng-shared-generic@5.42.0
  - @memberjunction/ng-timeline@5.42.0
  - @memberjunction/ng-export-service@5.42.0
  - @memberjunction/ng-pagination@5.42.0
  - @memberjunction/export-engine@5.42.0

## 5.41.0

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [2e48d1a]
- Updated dependencies [cd6c5f0]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/ng-base-types@5.41.0
  - @memberjunction/ng-filter-builder@5.41.0
  - @memberjunction/ng-list-management@5.41.0
  - @memberjunction/ng-map-view@5.41.0
  - @memberjunction/ng-record-changes@5.41.0
  - @memberjunction/ng-shared-generic@5.41.0
  - @memberjunction/ng-timeline@5.41.0
  - @memberjunction/ng-export-service@5.41.0
  - @memberjunction/ng-pagination@5.41.0
  - @memberjunction/ng-ui-components@5.41.0
  - @memberjunction/export-engine@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ng-base-types@5.40.2
- @memberjunction/ng-export-service@5.40.2
- @memberjunction/ng-filter-builder@5.40.2
- @memberjunction/ng-list-management@5.40.2
- @memberjunction/ng-map-view@5.40.2
- @memberjunction/ng-pagination@5.40.2
- @memberjunction/ng-record-changes@5.40.2
- @memberjunction/ng-shared-generic@5.40.2
- @memberjunction/ng-timeline@5.40.2
- @memberjunction/ng-ui-components@5.40.2
- @memberjunction/core@5.40.2
- @memberjunction/core-entities@5.40.2
- @memberjunction/export-engine@5.40.2
- @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ng-base-types@5.40.1
  - @memberjunction/ng-filter-builder@5.40.1
  - @memberjunction/ng-list-management@5.40.1
  - @memberjunction/ng-map-view@5.40.1
  - @memberjunction/ng-record-changes@5.40.1
  - @memberjunction/ng-shared-generic@5.40.1
  - @memberjunction/ng-timeline@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/ng-export-service@5.40.1
  - @memberjunction/ng-pagination@5.40.1
  - @memberjunction/ng-ui-components@5.40.1
  - @memberjunction/export-engine@5.40.1
  - @memberjunction/global@5.40.1

## 5.40.0

### Minor Changes

- 253a188: Knowledge Hub Classify redesign
  - **Clustering**: new `@memberjunction/clustering-engine` (framework-agnostic fetch → cluster → reduce → LLM-name pipeline), a "Run Cluster Analysis" action, a `RunClusterAnalysis` GraphQL resolver, a `GraphQLClusterClient` transport, and the Angular `ClusteringService` thinned to delegate to the server.
  - **View-type plug-in architecture (entity viewer)**: `ViewType` registry + `ViewTypeEngine` + `IViewTypeDescriptor`/`IViewRenderer`/`IViewPropSheet` contracts in `ng-entity-viewer`, with Grid/Cards/Timeline/Map descriptors. The host now **dynamic-mounts** any registered plug-in view type (via `ViewContainerRef`) with zero host changes, and the switcher shows the active type's icon + label, collapsing from an icon strip to a dropdown as the list grows. **Cluster view type** added in `@memberjunction/ng-clustering` (descriptor + `IViewRenderer` wrapper over the scatter + `IViewPropSheet` + an Entity-Document availability engine) — available on any entity with vectors, reusing the same `ClusteringService`. The active view type persists to `UserView.ViewTypeID` (new source of truth; backfilled from the legacy `DisplayState.defaultMode`) and per-view-type config to `UserView.DisplayState.viewTypeConfigs` (new typed `IViewTypeConfigEntry`). `ViewType.Icon` is now `ExtendedType='Icon'` for the admin icon picker. See `packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`.
  - **Classify UX**: per-tab scroll fix, Refresh buttons, meaningful content-item display names, loading states, `BaseEntityEvent` reactivity, and load-more pagination.
  - **Audit & analytics**: direct tag→prompt-run lineage (`AIPromptRunID` + `Reasoning` on Content Item Tags), `ClassifyAnalyticsEngine`, reusable item grid + drilldown, and an Overview analytics section.
  - **Setup & onboarding**: contextual prompt injection (org/content-type/source aggregation), `generateSeedTaxonomy` (clustering-backed) + resolver, source-form domain-context UI, org-context editor, inline Entity Document creation, seed-taxonomy review, and a guided setup wizard.
  - **Visualize surface**: Knowledge Hub "Clusters" tab generalized to a "Visualize" host with Clusters / Tag Cloud modes, a `TagCloudEngine`, and a shared record drilldown.
  - **Foundations**: `ApplicationSettingEngine` (global + app-scoped settings), and the `tag-engine` → `tag-engine-base` split so browser code no longer pulls server-only AI dependencies.
  - **Fix**: stop server-only packages (`templates` → `aiengine`/`ai-provider-bundle`, storage, vector-DB and LLM provider SDKs) from leaking into the browser class-registration manifest, which previously broke the MJExplorer cold build. Added CLAUDE.md guardrails to the Bootstrap and BootstrapLite packages.

### Patch Changes

- 804f9f6: Security audit fixes: parameterize SQL queries in GraphQL resolvers to prevent injection, validate entity read permissions on query execution, centralize permission logic in UserCanRun with recursive dependency checks, and fix UUID/multi-provider compliance violations.
- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/ng-base-types@5.40.0
  - @memberjunction/ng-filter-builder@5.40.0
  - @memberjunction/ng-list-management@5.40.0
  - @memberjunction/ng-map-view@5.40.0
  - @memberjunction/ng-record-changes@5.40.0
  - @memberjunction/ng-shared-generic@5.40.0
  - @memberjunction/ng-timeline@5.40.0
  - @memberjunction/ng-export-service@5.40.0
  - @memberjunction/ng-pagination@5.40.0
  - @memberjunction/ng-ui-components@5.40.0
  - @memberjunction/export-engine@5.40.0
  - @memberjunction/global@5.40.0

## 5.39.0

### Patch Changes

- 3b29882: feat: render any entity form as a tab, dialog, or slide-in (Generic, no regeneration)

  Adds a presentation-agnostic form stack to `@memberjunction/ng-base-forms`:
  - **`MjEntityFormHostComponent`** — headless host that resolves the form
    (generated / custom / interactive override + variants), loads the record,
    dynamically creates + binds the form, re-emits its events, and tears down.
    Extracted from Explorer's `SingleRecordComponent`, which is now a thin wrapper.
  - **`MjFormDialogComponent` / `MjFormSlideInComponent`** + **`MJFormPresenterService`**
    — declarative and imperative ways to open any entity form as a modal dialog or
    slide-in panel.
  - **`EntityFormConfig`** + presets — per-instance control over toolbar visibility,
    related-entity sections, section collapsibility, width, and in-form navigation.
    Applied via the form reference so existing generated forms honor it **without
    regeneration**.
  - **`FormResolverService`** moved from `ng-explorer-core` into `ng-base-forms`
    (it had no Explorer/Router coupling), making the interactive-form + variant
    pathway first-class on every surface.
  - **`MjSlidePanelComponent`** relocated from `ng-versions` into `ng-ui-components`
    as a first-class shared primitive; `ng-versions` and the other consumers
    (record-changes, record-tags, entity-viewer, dashboards, core-entity-forms) now
    import it from there.

  Phase-1 consumer migrations: the Query Categories create flow now uses
  `<mj-form-dialog>`, and editing the selected category uses `MJFormPresenterService`
  slide-in — replacing the bespoke `query-category-dialog`.

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [bd95e83]
- Updated dependencies [1b69c68]
- Updated dependencies [3c53858]
- Updated dependencies [4bc6fb4]
- Updated dependencies [3b29882]
- Updated dependencies [db4addf]
- Updated dependencies [0f9acba]
- Updated dependencies [ae74fd5]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/ng-ui-components@5.39.0
  - @memberjunction/ng-map-view@5.39.0
  - @memberjunction/ng-shared-generic@5.39.0
  - @memberjunction/ng-record-changes@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ng-base-types@5.39.0
  - @memberjunction/ng-filter-builder@5.39.0
  - @memberjunction/ng-timeline@5.39.0
  - @memberjunction/ng-export-service@5.39.0
  - @memberjunction/ng-pagination@5.39.0
  - @memberjunction/export-engine@5.39.0

## 5.38.0

### Patch Changes

- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [6a3ac36]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/ng-base-types@5.38.0
  - @memberjunction/ng-filter-builder@5.38.0
  - @memberjunction/ng-map-view@5.38.0
  - @memberjunction/ng-record-changes@5.38.0
  - @memberjunction/ng-shared-generic@5.38.0
  - @memberjunction/ng-timeline@5.38.0
  - @memberjunction/ng-versions@5.38.0
  - @memberjunction/ng-export-service@5.38.0
  - @memberjunction/ng-pagination@5.38.0
  - @memberjunction/export-engine@5.38.0

## 5.37.0

### Patch Changes

- Updated dependencies [4f15f31]
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/ng-versions@5.37.0
  - @memberjunction/ng-base-types@5.37.0
  - @memberjunction/ng-filter-builder@5.37.0
  - @memberjunction/ng-map-view@5.37.0
  - @memberjunction/ng-record-changes@5.37.0
  - @memberjunction/ng-shared-generic@5.37.0
  - @memberjunction/ng-timeline@5.37.0
  - @memberjunction/ng-export-service@5.37.0
  - @memberjunction/ng-pagination@5.37.0
  - @memberjunction/export-engine@5.37.0
  - @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- e215af2: Stop related-entity grid panels in generated forms from fetching data on form open, and decouple panel-height persistence from expansion state.
  - `IsSectionExpanded()` now honors the collapsed default seeded by `initSections()` instead of falling back to the global expanded default, and the entity data grid defers its auto-load decision one microtask so a later `[AllowLoad]="false"` binding is applied before the load check runs.
  - Fixed the underlying bug where persisting a panel's height silently marked the section expanded: a `ResizeObserver` fired on initial measurement and `updateSectionState` merged `DEFAULT_SECTION_STATE` (`isExpanded: true`) into a height-only write, so on the next form open that persisted value won over the seeded collapsed default. `FormSectionState.isExpanded` is now optional (`undefined` = no explicit user choice), `updateSectionState` no longer seeds the default, and the `ResizeObserver` skips its initial fire and only persists while expanded.
  - Related-entity grids now lazy-load via an `IntersectionObserver` in `ExplorerEntityDataGridComponent`: a grid fetches only once its host scrolls into view, so off-screen and collapsed panels never fire a `RunView` on form open.
  - CodeGen now seeds all field panels expanded by default (except System Metadata), with related-entity grids collapsed. **Visible UX change:** generated forms that previously opened with related-entity sections expanded will now show those sections collapsed. Regenerate forms to pick up the new defaults.

- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ng-versions@5.36.0
  - @memberjunction/ng-base-types@5.36.0
  - @memberjunction/ng-map-view@5.36.0
  - @memberjunction/ng-record-changes@5.36.0
  - @memberjunction/ng-shared-generic@5.36.0
  - @memberjunction/ng-filter-builder@5.36.0
  - @memberjunction/ng-timeline@5.36.0
  - @memberjunction/ng-export-service@5.36.0
  - @memberjunction/ng-pagination@5.36.0
  - @memberjunction/export-engine@5.36.0
  - @memberjunction/global@5.36.0

## 5.35.0

### Patch Changes

- Updated dependencies [6fa8e13]
- Updated dependencies [31f2a7f]
- Updated dependencies [c1f1cad]
- Updated dependencies [32c4a02]
- Updated dependencies [9580189]
- Updated dependencies [207cba4]
- Updated dependencies [aedd4dc]
- Updated dependencies [ac4b9a5]
  - @memberjunction/core@5.35.0
  - @memberjunction/core-entities@5.35.0
  - @memberjunction/global@5.35.0
  - @memberjunction/ng-base-types@5.35.0
  - @memberjunction/ng-filter-builder@5.35.0
  - @memberjunction/ng-map-view@5.35.0
  - @memberjunction/ng-record-changes@5.35.0
  - @memberjunction/ng-shared-generic@5.35.0
  - @memberjunction/ng-timeline@5.35.0
  - @memberjunction/ng-versions@5.35.0
  - @memberjunction/ng-export-service@5.35.0
  - @memberjunction/ng-pagination@5.35.0
  - @memberjunction/export-engine@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
  - @memberjunction/core@5.34.1
  - @memberjunction/ng-base-types@5.34.1
  - @memberjunction/ng-filter-builder@5.34.1
  - @memberjunction/ng-map-view@5.34.1
  - @memberjunction/ng-record-changes@5.34.1
  - @memberjunction/ng-shared-generic@5.34.1
  - @memberjunction/ng-timeline@5.34.1
  - @memberjunction/ng-versions@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/ng-export-service@5.34.1
  - @memberjunction/ng-pagination@5.34.1
  - @memberjunction/export-engine@5.34.1
  - @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- Updated dependencies [b03bfb4]
- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/ng-pagination@5.34.0
  - @memberjunction/ng-base-types@5.34.0
  - @memberjunction/ng-export-service@5.34.0
  - @memberjunction/ng-filter-builder@5.34.0
  - @memberjunction/ng-map-view@5.34.0
  - @memberjunction/ng-record-changes@5.34.0
  - @memberjunction/ng-shared-generic@5.34.0
  - @memberjunction/ng-timeline@5.34.0
  - @memberjunction/ng-versions@5.34.0
  - @memberjunction/export-engine@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- 3e84676: Fix map-view regressions in Regions and Boundary modes, drop text-based location guessing in favor of pre-geocoded coordinates only, and auto-resolve lat/lng field names from EntityField.ExtendedType so entities like MJ: Countries / State Provinces use their direct Latitude/Longitude columns. Hides the Boundary toolbar button on entities without per-record GeoJSON, tears the map engine down on Entity change to fix blank-map regressions, and reloads data when crossing the grid ↔ map boundary.
- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
- Updated dependencies [3e84676]
  - @memberjunction/core@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/ng-map-view@5.33.0
  - @memberjunction/ng-versions@5.33.0
  - @memberjunction/ng-base-types@5.33.0
  - @memberjunction/ng-filter-builder@5.33.0
  - @memberjunction/ng-record-changes@5.33.0
  - @memberjunction/ng-shared-generic@5.33.0
  - @memberjunction/ng-timeline@5.33.0
  - @memberjunction/core-entities@5.33.0
  - @memberjunction/ng-export-service@5.33.0
  - @memberjunction/ng-pagination@5.33.0
  - @memberjunction/export-engine@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ng-base-types@5.32.0
  - @memberjunction/ng-filter-builder@5.32.0
  - @memberjunction/ng-map-view@5.32.0
  - @memberjunction/ng-record-changes@5.32.0
  - @memberjunction/ng-shared-generic@5.32.0
  - @memberjunction/ng-timeline@5.32.0
  - @memberjunction/ng-versions@5.32.0
  - @memberjunction/core-entities@5.32.0
  - @memberjunction/ng-export-service@5.32.0
  - @memberjunction/ng-pagination@5.32.0
  - @memberjunction/export-engine@5.32.0
  - @memberjunction/global@5.32.0

## 5.31.0

### Patch Changes

- 7ed7a4b: no metadata/migration changes
- Updated dependencies [fc8b9b8]
- Updated dependencies [cde4d2c]
- Updated dependencies [7ed7a4b]
- Updated dependencies [60e7541]
- Updated dependencies [18be074]
- Updated dependencies [17b8087]
- Updated dependencies [6779c1e]
- Updated dependencies [de34786]
- Updated dependencies [5db36d9]
- Updated dependencies [0e3365f]
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/ng-base-types@5.31.0
  - @memberjunction/ng-export-service@5.31.0
  - @memberjunction/ng-filter-builder@5.31.0
  - @memberjunction/ng-map-view@5.31.0
  - @memberjunction/ng-pagination@5.31.0
  - @memberjunction/ng-record-changes@5.31.0
  - @memberjunction/ng-shared-generic@5.31.0
  - @memberjunction/ng-timeline@5.31.0
  - @memberjunction/ng-versions@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/export-engine@5.31.0
  - @memberjunction/global@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ng-export-service@5.30.1
- @memberjunction/ng-filter-builder@5.30.1
- @memberjunction/ng-map-view@5.30.1
- @memberjunction/ng-pagination@5.30.1
- @memberjunction/ng-record-changes@5.30.1
- @memberjunction/ng-shared-generic@5.30.1
- @memberjunction/ng-timeline@5.30.1
- @memberjunction/ng-versions@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/export-engine@5.30.1
- @memberjunction/global@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [00b5c26]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ng-map-view@5.30.0
  - @memberjunction/ng-record-changes@5.30.0
  - @memberjunction/ng-shared-generic@5.30.0
  - @memberjunction/ng-versions@5.30.0
  - @memberjunction/ng-filter-builder@5.30.0
  - @memberjunction/ng-timeline@5.30.0
  - @memberjunction/ng-export-service@5.30.0
  - @memberjunction/ng-pagination@5.30.0
  - @memberjunction/export-engine@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ng-filter-builder@5.29.0
  - @memberjunction/ng-map-view@5.29.0
  - @memberjunction/ng-record-changes@5.29.0
  - @memberjunction/ng-shared-generic@5.29.0
  - @memberjunction/ng-timeline@5.29.0
  - @memberjunction/ng-versions@5.29.0
  - @memberjunction/ng-export-service@5.29.0
  - @memberjunction/ng-pagination@5.29.0
  - @memberjunction/export-engine@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [115e4da]
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ng-filter-builder@5.28.0
  - @memberjunction/ng-map-view@5.28.0
  - @memberjunction/ng-record-changes@5.28.0
  - @memberjunction/ng-shared-generic@5.28.0
  - @memberjunction/ng-timeline@5.28.0
  - @memberjunction/ng-versions@5.28.0
  - @memberjunction/ng-export-service@5.28.0
  - @memberjunction/ng-pagination@5.28.0
  - @memberjunction/export-engine@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ng-map-view@5.27.1
  - @memberjunction/ng-shared-generic@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1
  - @memberjunction/ng-filter-builder@5.27.1
  - @memberjunction/ng-timeline@5.27.1
  - @memberjunction/ng-export-service@5.27.1
  - @memberjunction/ng-pagination@5.27.1
  - @memberjunction/export-engine@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/ng-export-service@5.27.0
- @memberjunction/ng-filter-builder@5.27.0
- @memberjunction/ng-map-view@5.27.0
- @memberjunction/ng-pagination@5.27.0
- @memberjunction/ng-shared-generic@5.27.0
- @memberjunction/ng-timeline@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/core-entities@5.27.0
- @memberjunction/export-engine@5.27.0
- @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/ng-shared-generic@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ng-map-view@5.26.0
  - @memberjunction/ng-filter-builder@5.26.0
  - @memberjunction/ng-timeline@5.26.0
  - @memberjunction/ng-export-service@5.26.0
  - @memberjunction/ng-pagination@5.26.0
  - @memberjunction/export-engine@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- 1eb9f6e: no migration/metadata
- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [7ddf732]
- Updated dependencies [1eb9f6e]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/ng-map-view@5.25.0
  - @memberjunction/ng-filter-builder@5.25.0
  - @memberjunction/ng-shared-generic@5.25.0
  - @memberjunction/ng-timeline@5.25.0
  - @memberjunction/ng-export-service@5.25.0
  - @memberjunction/ng-pagination@5.25.0
  - @memberjunction/export-engine@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/ng-filter-builder@5.24.0
  - @memberjunction/ng-shared-generic@5.24.0
  - @memberjunction/ng-timeline@5.24.0
  - @memberjunction/ng-export-service@5.24.0
  - @memberjunction/ng-pagination@5.24.0
  - @memberjunction/export-engine@5.24.0
  - @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ng-filter-builder@5.23.0
  - @memberjunction/ng-shared-generic@5.23.0
  - @memberjunction/ng-timeline@5.23.0
  - @memberjunction/ng-export-service@5.23.0
  - @memberjunction/ng-pagination@5.23.0
  - @memberjunction/export-engine@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/ng-filter-builder@5.22.0
  - @memberjunction/ng-shared-generic@5.22.0
  - @memberjunction/ng-timeline@5.22.0
  - @memberjunction/core-entities@5.22.0
  - @memberjunction/ng-export-service@5.22.0
  - @memberjunction/ng-pagination@5.22.0
  - @memberjunction/export-engine@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/ng-filter-builder@5.21.0
  - @memberjunction/ng-shared-generic@5.21.0
  - @memberjunction/ng-timeline@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/ng-export-service@5.21.0
  - @memberjunction/ng-pagination@5.21.0
  - @memberjunction/export-engine@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/ng-filter-builder@5.20.0
  - @memberjunction/ng-shared-generic@5.20.0
  - @memberjunction/ng-timeline@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/ng-export-service@5.20.0
  - @memberjunction/ng-pagination@5.20.0
  - @memberjunction/export-engine@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ng-export-service@5.19.0
- @memberjunction/ng-filter-builder@5.19.0
- @memberjunction/ng-pagination@5.19.0
- @memberjunction/ng-shared-generic@5.19.0
- @memberjunction/ng-timeline@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/export-engine@5.19.0
- @memberjunction/global@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/ng-export-service@5.18.0
- @memberjunction/ng-filter-builder@5.18.0
- @memberjunction/ng-pagination@5.18.0
- @memberjunction/ng-shared-generic@5.18.0
- @memberjunction/ng-timeline@5.18.0
- @memberjunction/core@5.18.0
- @memberjunction/core-entities@5.18.0
- @memberjunction/export-engine@5.18.0
- @memberjunction/global@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [9881045]
  - @memberjunction/core@5.17.0
  - @memberjunction/ng-filter-builder@5.17.0
  - @memberjunction/ng-shared-generic@5.17.0
  - @memberjunction/ng-timeline@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/ng-export-service@5.17.0
  - @memberjunction/ng-pagination@5.17.0
  - @memberjunction/export-engine@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ng-filter-builder@5.16.0
  - @memberjunction/ng-shared-generic@5.16.0
  - @memberjunction/ng-timeline@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/ng-export-service@5.16.0
  - @memberjunction/ng-pagination@5.16.0
  - @memberjunction/export-engine@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/ng-filter-builder@5.15.0
  - @memberjunction/ng-shared-generic@5.15.0
  - @memberjunction/ng-timeline@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/ng-export-service@5.15.0
  - @memberjunction/ng-pagination@5.15.0
  - @memberjunction/export-engine@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
  - @memberjunction/core@5.14.0
  - @memberjunction/ng-filter-builder@5.14.0
  - @memberjunction/ng-shared-generic@5.14.0
  - @memberjunction/ng-timeline@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/ng-export-service@5.14.0
  - @memberjunction/ng-pagination@5.14.0
  - @memberjunction/export-engine@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ng-filter-builder@5.13.0
  - @memberjunction/ng-shared-generic@5.13.0
  - @memberjunction/ng-timeline@5.13.0
  - @memberjunction/core-entities@5.13.0
  - @memberjunction/ng-export-service@5.13.0
  - @memberjunction/ng-pagination@5.13.0
  - @memberjunction/export-engine@5.13.0

## 5.12.0

### Minor Changes

- 05f19ff: Add composable query system with semantic catalog search, CTE composition engine, server-side paging, query caching with TTL/dependency invalidation, and agent directive surfacing. Includes QueryCacheManager wrapper over LocalCacheManager, QueryPagingEngine for SQL-level OFFSET/FETCH paging, QueryCompositionEngine for platform-aware CTE generation, and SearchQueryCatalog action for vector-based query discovery. Renames PaginationComponent to DataPagerComponent and extracts into shared module.

### Patch Changes

- a57b8d5: Migrate all hardcoded CSS colors to design tokens for dark mode and white-label support. Introduces `--mj-*` semantic CSS custom properties in `_tokens.scss` with full `[data-theme="dark"]` overrides. Migrates 1,544 of 1,659 hardcoded hex values (93%) across 72+ CSS files to semantic tokens. Adds logo token system (`--mj-logo-mark`, `--mj-logo-color`) for themeable branding. Fixes dark mode theming for CodeMirror, AG Grid v35, and Kendo popups. No API or behavioral changes — CSS only.
- e87d153: design tokens phase 1
- Updated dependencies [05f19ff]
- Updated dependencies [a57b8d5]
- Updated dependencies [e87d153]
- Updated dependencies [d92502e]
- Updated dependencies [1567293]
- Updated dependencies [1e5d181]
  - @memberjunction/core@5.12.0
  - @memberjunction/ng-shared-generic@5.12.0
  - @memberjunction/ng-pagination@5.12.0
  - @memberjunction/ng-export-service@5.12.0
  - @memberjunction/ng-filter-builder@5.12.0
  - @memberjunction/ng-timeline@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/export-engine@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/ng-filter-builder@5.11.0
  - @memberjunction/ng-shared-generic@5.11.0
  - @memberjunction/ng-timeline@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/ng-export-service@5.11.0
  - @memberjunction/export-engine@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ng-export-service@5.10.1
- @memberjunction/ng-filter-builder@5.10.1
- @memberjunction/ng-shared-generic@5.10.1
- @memberjunction/ng-timeline@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/export-engine@5.10.1
- @memberjunction/global@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ng-filter-builder@5.10.0
  - @memberjunction/ng-shared-generic@5.10.0
  - @memberjunction/ng-timeline@5.10.0
  - @memberjunction/ng-export-service@5.10.0
  - @memberjunction/export-engine@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [89b6abe]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/ng-filter-builder@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/ng-shared-generic@5.9.0
  - @memberjunction/ng-timeline@5.9.0
  - @memberjunction/ng-export-service@5.9.0
  - @memberjunction/export-engine@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/ng-filter-builder@5.8.0
  - @memberjunction/ng-shared-generic@5.8.0
  - @memberjunction/ng-timeline@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/ng-export-service@5.8.0
  - @memberjunction/export-engine@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [642c4df]
  - @memberjunction/core@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/ng-filter-builder@5.7.0
  - @memberjunction/ng-shared-generic@5.7.0
  - @memberjunction/ng-timeline@5.7.0
  - @memberjunction/ng-export-service@5.7.0
  - @memberjunction/export-engine@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ng-filter-builder@5.6.0
  - @memberjunction/ng-shared-generic@5.6.0
  - @memberjunction/ng-timeline@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/ng-export-service@5.6.0
  - @memberjunction/export-engine@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- 7ca2459: Viewing System fixes, CodeGen cleanup, startup performance
- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ng-export-service@5.5.0
  - @memberjunction/ng-filter-builder@5.5.0
  - @memberjunction/ng-shared-generic@5.5.0
  - @memberjunction/ng-timeline@5.5.0
  - @memberjunction/export-engine@5.5.0

## 5.4.1

### Patch Changes

- @memberjunction/ng-export-service@5.4.1
- @memberjunction/ng-filter-builder@5.4.1
- @memberjunction/ng-shared-generic@5.4.1
- @memberjunction/ng-timeline@5.4.1
- @memberjunction/core@5.4.1
- @memberjunction/core-entities@5.4.1
- @memberjunction/export-engine@5.4.1
- @memberjunction/global@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ng-shared-generic@5.4.0
  - @memberjunction/ng-export-service@5.4.0
  - @memberjunction/ng-filter-builder@5.4.0
  - @memberjunction/ng-timeline@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/export-engine@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ng-export-service@5.3.1
- @memberjunction/ng-filter-builder@5.3.1
- @memberjunction/ng-shared-generic@5.3.1
- @memberjunction/ng-timeline@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/export-engine@5.3.1
- @memberjunction/global@5.3.1

## 5.3.0

### Patch Changes

- 1692c53: Viewing System fixes for sorting and filtering. Memory manager SQL fix.
- Updated dependencies [1692c53]
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ng-shared-generic@5.3.0
  - @memberjunction/ng-export-service@5.3.0
  - @memberjunction/ng-filter-builder@5.3.0
  - @memberjunction/ng-timeline@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/export-engine@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- 5e5fab6: Standardize entity subclass naming with MJ-prefix rename map in CodeGen, update cross-package references to use new names, add share/edit/delete UI triggers to collections dashboard, add dbEncrypt CLI config, and fix stale entity name references in migration JSON config columns
- 4618227: Fix Angular 21/zone.js 0.15 change detection regressions, improve conversation caching performance, and resolve blank tabs in artifacts and entity viewer
- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/ng-shared-generic@5.2.0
  - @memberjunction/ng-filter-builder@5.2.0
  - @memberjunction/ng-timeline@5.2.0
  - @memberjunction/ng-export-service@5.2.0
  - @memberjunction/export-engine@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0
  - @memberjunction/ng-filter-builder@5.1.0
  - @memberjunction/ng-shared-generic@5.1.0
  - @memberjunction/ng-timeline@5.1.0
  - @memberjunction/ng-export-service@5.1.0
  - @memberjunction/export-engine@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- 3cca644: no migration
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/ng-export-service@5.0.0
  - @memberjunction/ng-filter-builder@5.0.0
  - @memberjunction/ng-shared-generic@5.0.0
  - @memberjunction/ng-timeline@5.0.0
  - @memberjunction/export-engine@5.0.0
  - @memberjunction/global@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ng-filter-builder@4.4.0
  - @memberjunction/ng-shared-generic@4.4.0
  - @memberjunction/ng-timeline@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/ng-export-service@4.4.0
  - @memberjunction/export-engine@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- @memberjunction/ng-export-service@4.3.1
- @memberjunction/ng-filter-builder@4.3.1
- @memberjunction/ng-shared-generic@4.3.1
- @memberjunction/ng-timeline@4.3.1
- @memberjunction/core@4.3.1
- @memberjunction/core-entities@4.3.1
- @memberjunction/export-engine@4.3.1
- @memberjunction/global@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ng-filter-builder@4.3.0
  - @memberjunction/ng-shared-generic@4.3.0
  - @memberjunction/ng-timeline@4.3.0
  - @memberjunction/ng-export-service@4.3.0
  - @memberjunction/export-engine@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ng-export-service@4.2.0
- @memberjunction/ng-filter-builder@4.2.0
- @memberjunction/ng-shared-generic@4.2.0
- @memberjunction/ng-timeline@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/export-engine@4.2.0
- @memberjunction/global@4.2.0

## 4.1.0

### Patch Changes

- Updated dependencies [77839a9]
- Updated dependencies [9fab8ca]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/core@4.1.0
  - @memberjunction/export-engine@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ng-filter-builder@4.1.0
  - @memberjunction/ng-shared-generic@4.1.0
  - @memberjunction/ng-timeline@4.1.0
  - @memberjunction/ng-export-service@4.1.0
  - @memberjunction/global@4.1.0

## 4.0.0

### Major Changes

- 8366d44: we goin' to 4.0!
- fe73344: Angular 21/Node 24/ESM everywhere, and more
- 5f6306c: 4.0

### Minor Changes

- e06f81c: changed SO much!

### Patch Changes

- Updated dependencies [8366d44]
- Updated dependencies [f159146]
- Updated dependencies [718b0ee]
- Updated dependencies [5c7f6ab]
- Updated dependencies [b503400]
- Updated dependencies [fe73344]
- Updated dependencies [5f6306c]
- Updated dependencies [e06f81c]
  - @memberjunction/ng-export-service@4.0.0
  - @memberjunction/ng-filter-builder@4.0.0
  - @memberjunction/ng-shared-generic@4.0.0
  - @memberjunction/ng-timeline@4.0.0
  - @memberjunction/core@4.0.0
  - @memberjunction/core-entities@4.0.0
  - @memberjunction/export-engine@4.0.0
  - @memberjunction/global@4.0.0

## 3.4.0

### Patch Changes

- Updated dependencies [18b4e65]
- Updated dependencies [a3961d5]
  - @memberjunction/core-entities@3.4.0
  - @memberjunction/core@3.4.0
  - @memberjunction/ng-shared-generic@3.4.0
  - @memberjunction/ng-filter-builder@3.4.0
  - @memberjunction/ng-timeline@3.4.0
  - @memberjunction/ng-export-service@3.4.0
  - @memberjunction/export-engine@3.4.0
  - @memberjunction/global@3.4.0

## 3.3.0

### Minor Changes

- 27a65b9: migration from metadata updates

### Patch Changes

- Updated dependencies [ca551dd]
  - @memberjunction/core-entities@3.3.0
  - @memberjunction/ng-shared-generic@3.3.0
  - @memberjunction/ng-export-service@3.3.0
  - @memberjunction/ng-filter-builder@3.3.0
  - @memberjunction/ng-timeline@3.3.0
  - @memberjunction/core@3.3.0
  - @memberjunction/export-engine@3.3.0
  - @memberjunction/global@3.3.0

## 3.2.0

### Patch Changes

- Updated dependencies [039983c]
- Updated dependencies [6806a6c]
- Updated dependencies [582ca0c]
  - @memberjunction/core-entities@3.2.0
  - @memberjunction/ng-shared-generic@3.2.0
  - @memberjunction/ng-export-service@3.2.0
  - @memberjunction/ng-filter-builder@3.2.0
  - @memberjunction/ng-timeline@3.2.0
  - @memberjunction/core@3.2.0
  - @memberjunction/export-engine@3.2.0
  - @memberjunction/global@3.2.0

## 3.1.1

### Patch Changes

- @memberjunction/ng-export-service@3.1.1
- @memberjunction/ng-filter-builder@3.1.1
- @memberjunction/ng-shared-generic@3.1.1
- @memberjunction/ng-timeline@3.1.1
- @memberjunction/core@3.1.1
- @memberjunction/core-entities@3.1.1
- @memberjunction/export-engine@3.1.1
- @memberjunction/global@3.1.1

## 3.0.0

### Patch Changes

- @memberjunction/ng-export-service@3.0.0
- @memberjunction/ng-filter-builder@3.0.0
- @memberjunction/ng-shared-generic@3.0.0
- @memberjunction/ng-timeline@3.0.0
- @memberjunction/core@3.0.0
- @memberjunction/core-entities@3.0.0
- @memberjunction/export-engine@3.0.0
- @memberjunction/global@3.0.0

## 2.133.0

### Minor Changes

- 43df8f4: migration

### Patch Changes

- Updated dependencies [c00bd13]
  - @memberjunction/core@2.133.0
  - @memberjunction/ng-filter-builder@2.133.0
  - @memberjunction/ng-shared-generic@2.133.0
  - @memberjunction/ng-timeline@2.133.0
  - @memberjunction/core-entities@2.133.0
  - @memberjunction/ng-export-service@2.133.0
  - @memberjunction/export-engine@2.133.0
  - @memberjunction/global@2.133.0

## 2.132.0

### Patch Changes

- Updated dependencies [55a2b08]
  - @memberjunction/core@2.132.0
  - @memberjunction/ng-shared-generic@2.132.0
  - @memberjunction/ng-timeline@2.132.0
  - @memberjunction/core-entities@2.132.0
  - @memberjunction/global@2.132.0

## 2.131.0

### Patch Changes

- Updated dependencies [280a4c7]
- Updated dependencies [81598e3]
  - @memberjunction/core@2.131.0
  - @memberjunction/ng-shared-generic@2.131.0
  - @memberjunction/ng-timeline@2.131.0
  - @memberjunction/core-entities@2.131.0
  - @memberjunction/global@2.131.0

## 2.130.1

### Patch Changes

- @memberjunction/ng-shared-generic@2.130.1
- @memberjunction/ng-timeline@2.130.1
- @memberjunction/core@2.130.1
- @memberjunction/core-entities@2.130.1
- @memberjunction/global@2.130.1

## 2.130.0

### Patch Changes

- Updated dependencies [9f2ece4]
- Updated dependencies [02e84a2]
  - @memberjunction/core@2.130.0
  - @memberjunction/core-entities@2.130.0
  - @memberjunction/ng-shared-generic@2.130.0
  - @memberjunction/ng-timeline@2.130.0
  - @memberjunction/global@2.130.0

## 2.129.0

### Minor Changes

- c7e38aa: migration

### Patch Changes

- Updated dependencies [c391d7d]
- Updated dependencies [8c412cf]
- Updated dependencies [fbae243]
- Updated dependencies [0fb62af]
- Updated dependencies [7d42aa5]
- Updated dependencies [c7e38aa]
- Updated dependencies [7a39231]
  - @memberjunction/core@2.129.0
  - @memberjunction/global@2.129.0
  - @memberjunction/core-entities@2.129.0
  - @memberjunction/ng-shared-generic@2.129.0
  - @memberjunction/ng-timeline@2.129.0

## 2.128.0

### Patch Changes

- Updated dependencies [f407abe]
  - @memberjunction/core@2.128.0
  - @memberjunction/core-entities@2.128.0
  - @memberjunction/ng-shared-generic@2.128.0
  - @memberjunction/ng-timeline@2.128.0
  - @memberjunction/global@2.128.0

## 2.127.0

### Patch Changes

- Updated dependencies [c7c3378]
- Updated dependencies [b748848]
  - @memberjunction/core@2.127.0
  - @memberjunction/global@2.127.0
  - @memberjunction/core-entities@2.127.0
  - @memberjunction/ng-shared-generic@2.127.0
  - @memberjunction/ng-timeline@2.127.0

## 2.126.1

### Patch Changes

- @memberjunction/ng-shared-generic@2.126.1
- @memberjunction/ng-timeline@2.126.1
- @memberjunction/core@2.126.1
- @memberjunction/core-entities@2.126.1
- @memberjunction/global@2.126.1

## 2.126.0

### Patch Changes

- Updated dependencies [703221e]
  - @memberjunction/core@2.126.0
  - @memberjunction/ng-shared-generic@2.126.0
  - @memberjunction/ng-timeline@2.126.0
  - @memberjunction/core-entities@2.126.0
  - @memberjunction/global@2.126.0

## 2.125.0

### Patch Changes

- Updated dependencies [bd4aa3d]
  - @memberjunction/core@2.125.0
  - @memberjunction/core-entities@2.125.0
  - @memberjunction/ng-shared-generic@2.125.0
  - @memberjunction/ng-timeline@2.125.0
  - @memberjunction/global@2.125.0

## 2.124.0

### Patch Changes

- Updated dependencies [75058a9]
  - @memberjunction/core@2.124.0
  - @memberjunction/core-entities@2.124.0
  - @memberjunction/ng-shared-generic@2.124.0
  - @memberjunction/ng-timeline@2.124.0
  - @memberjunction/global@2.124.0

## 2.123.1

### Patch Changes

- @memberjunction/ng-shared-generic@2.123.1
- @memberjunction/ng-timeline@2.123.1
- @memberjunction/core@2.123.1
- @memberjunction/core-entities@2.123.1
- @memberjunction/global@2.123.1

## 2.123.0

### Minor Changes

- 0944f59: migrations

### Patch Changes

- Updated dependencies [0944f59]
  - @memberjunction/ng-timeline@2.123.0
  - @memberjunction/ng-shared-generic@2.123.0
  - @memberjunction/core@2.123.0
  - @memberjunction/core-entities@2.123.0
  - @memberjunction/global@2.123.0

## 2.122.2

### Patch Changes

- Updated dependencies [81f0c44]
  - @memberjunction/core-entities@2.122.2
  - @memberjunction/ng-shared-generic@2.122.2
  - @memberjunction/core@2.122.2
  - @memberjunction/global@2.122.2

## 2.122.1

### Patch Changes

- @memberjunction/ng-shared-generic@2.122.1
- @memberjunction/core@2.122.1
- @memberjunction/core-entities@2.122.1
- @memberjunction/global@2.122.1

## 2.122.0

### Patch Changes

- Updated dependencies [6de83ec]
- Updated dependencies [c989c45]
  - @memberjunction/core@2.122.0
  - @memberjunction/core-entities@2.122.0
  - @memberjunction/ng-shared-generic@2.122.0
  - @memberjunction/global@2.122.0
