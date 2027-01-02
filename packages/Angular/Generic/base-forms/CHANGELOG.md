# @memberjunction/ng-base-forms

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

- 89077b6: Move "Manage this form" from a standalone toolbar button next to View into the bottom of the View dropdown menu labeled `Advanced...` after a divider bar, gated by the new `Forms: Manage Form` authorization (`Developer` and `Integration` roles granted by default). When unauthorized or hidden, neither `Advanced...` nor a trailing divider renders.
- 024dae9: Retire the standalone `Record Digests` application and relocate its three surfaces to their native MJExplorer homes:
  - **Entity Record Forms**: Add unpinned-by-default `RecordDigestsToolbarAction` (`Key: 'digests'`, `Order: 68`), right-side slide-in drawer rendering the digest inside MJ's real MJ Doc Viewer (`<mj-markdown-artifact-viewer>`) with an **Open in MJ Docs** button, Citations & Source Provenance rail, immutable `vN-1 <-> vN` diff toggle, and live build cancellation, plus a strictly self-hiding wildcard `RecordDigestFormPanel` (`slot: 'after-fields'`).
  - **Knowledge Hub -> `Digests`**: Mount `RecordDigestStudioResource` immediately after `Feature Pipelines` with immutable-ID multi-type switching, Draft creation with required Reader Role selection, atomic `TransactionGroup` Revision CAS policy persistence, and a **View Batch Runs** cross-link.
  - **Admin -> `System & Dev` -> `Record Processes`**: Generalize `RecordProcessesQueueResource` across all 8 `RecordProcess.WorkType` workloads with per-process scoped run/schedule queries, `ProcessScheduleState` slot hydration, authoritative control transitions, and `?workType=` / `?processId=` deep links.
  - **Security & Library Isolation**: Enforce `BuildUser ∩ ReaderRole` entity and field-level security intersection in `RecordDigestEngine`, authorize form discovery via `RecordDigest.GetHistory`, ensure `System Only` Record Digest artifacts stay excluded from Library browse/shared feeds, and ship dual-engine SQL Server & PostgreSQL retirement migrations covering all incoming `Application` foreign keys plus `guides/RECORD_DIGESTS_GUIDE.md`.

### Patch Changes

- 5db905b: Consistent handling of encrypted fields in record change history, snapshots, restores and archives:
  - One shared rule for encrypted (`Encrypt = true`) fields, including fields inherited through IS-A, in `MJ: Record Changes` (`FullRecordJSON`, `ChangesJSON`, `ChangesDescription`) on create, update and delete. Values are stored in their stored encrypted form or as the `[!ENCRYPTED$]` placeholder. Empty values are left as they are.
  - Version label snapshots store encrypted fields in their stored encrypted form, so labels can restore them. A label restore reads the stored snapshot on the server (still leaving out fields the user may not read) and decrypts fields that are marked Encrypt, including fields inherited through IS-A. A field that is no longer marked Encrypt keeps its current value and is reported when its snapshot value is in stored encrypted form. Restores never write the placeholder or a value that can't be decrypted: those fields keep their current value and are listed in the result and in the restore audit record.
  - The record changes and form restore UIs skip only the placeholder; values in their stored encrypted form are restored.
  - Archive documents, including cascade batches of dependent records, store encrypted fields in their stored encrypted form. Archiving fails instead of storing the placeholder. Archive documents record which fields were encrypted (`encryptedFields`), and restores decrypt only those fields; other values are written as they are. Documents written before this was recorded decrypt only fields that are marked Encrypt now. A placeholder or a value that can't be decrypted leaves the field unchanged and is listed in the result (`FieldsNotRestored`, `Warning`) and in the restore action's message.
  - External change detection decrypts inherited encrypted fields before comparing, and logs the entity and field name when a value can't be decrypted.
  - New `mj encrypt scrub-record-changes` command (dry run by default, `--commit` to apply) and a matching action bring existing history rows in line. Rows that can't be read are reported as failed with their IDs. Enabling encryption on a field runs the same step, and works with keys stored in environment variables.

  Upgrade notes:
  - `BaseArchiveDriver.BuildArchiveDocument` is now async. Custom archive drivers that call it must `await` it.
  - Archive files and version label snapshots written by earlier versions keep their original content; the scrub command covers `MJ: Record Changes` only.
  - `mj encrypt scrub-record-changes --commit` can't be undone. Take a database backup first.

- Updated dependencies [de4e013]
- Updated dependencies [7b03e2c]
- Updated dependencies [91c8f10]
- Updated dependencies [dfb7548]
- Updated dependencies [2c38356]
- Updated dependencies [d131c0f]
- Updated dependencies [45830d2]
- Updated dependencies [2f3929d]
- Updated dependencies [b09fde2]
- Updated dependencies [5bed7dd]
- Updated dependencies [2109c11]
- Updated dependencies [ca5e5af]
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
- Updated dependencies [0fc1764]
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
- Updated dependencies [c9e096d]
  - @memberjunction/core-entities@6.3.0-edge.9
  - @memberjunction/core@6.3.0-edge.9
  - @memberjunction/graphql-dataprovider@6.3.0-edge.9
  - @memberjunction/ng-entity-viewer@6.3.0-edge.9
  - @memberjunction/ng-react@6.3.0-edge.9
  - @memberjunction/viewing-core@6.3.0-edge.9
  - @memberjunction/ng-file-storage@6.3.0-edge.9
  - @memberjunction/ng-record-changes@6.3.0-edge.9
  - @memberjunction/ng-ui-components@6.3.0-edge.9
  - @memberjunction/global@6.3.0-edge.9
  - @memberjunction/ng-shared-generic@6.3.0-edge.9
  - @memberjunction/ng-base-types@6.3.0-edge.9
  - @memberjunction/ng-code-editor@6.3.0-edge.9
  - @memberjunction/ng-list-management@6.3.0-edge.9
  - @memberjunction/ng-notifications@6.3.0-edge.9
  - @memberjunction/ng-record-clone@6.3.0-edge.9
  - @memberjunction/ng-record-tags@6.3.0-edge.9
  - @memberjunction/interactive-component-types@6.3.0-edge.9
  - @memberjunction/ng-markdown@6.3.0-edge.9
  - @memberjunction/ng-html-editor@6.3.0-edge.9
  - @memberjunction/forms-core@6.3.0-edge.9
  - @memberjunction/ui-primitives-core@6.3.0-edge.9
  - @memberjunction/record-preview-core@6.3.0-edge.9

## 6.3.0-edge.8

### Minor Changes

- c14f0dd: IS-A soft-delete groundwork and role-model delete semantics (#6805 PR 1, #3607):
  - **Ancestor soft-delete filtering in CodeGen child base views**: IS-A child base views continue to `INNER JOIN` each ancestor's `BaseTable` directly (`__mj_isa_p1`, `__mj_isa_p2`, ...) and now emit explicit `<alias>.__mj_DeletedAt IS NULL` predicates for every soft-delete ancestor in the `WHERE` clause, hiding descendants of soft-deleted parents without the PostgreSQL planner penalty of composing recursive/lateral parent views.
  - **Core Conversations family soft-delete alignment**: Switch `MJ: Comments`, `MJ: Field Suggestions`, and `MJ: Agent Channels` to `DeleteType = 'Soft'` with `AllowRecordMerge = true`, `__mj_DeletedAt`, `SubtypeSelector.RequireResolvedSubtype = true` on `MJ: Conversations` and `MJ: Comments`, and regenerated base views and soft-delete `spDelete` routines across SQL Server and PostgreSQL.
  - **View-only IS-A child discovery & secured `ISAEntityResolver`**: Child discovery always queries child `BaseView`s directly (no `_IncludeDeleted` companion views). `ISAEntityResolver` now enforces caller authentication, parent and child `CanRead` permissions, row-level visibility when read filters apply, and sanitized error messages. `DeleteOptionsInput.SanitizeFromWire` strips both `IsChildCascadeDelete` and `IsParentEntityDelete` from wire requests.
  - **Role-model IS-A delete semantics, `CascadeDeletes`, & `RequireResolvedSubtype`**:
    - Deleting a role-model parent entity honors `Entity.CascadeDeletes`: when `CascadeDeletes = true`, it cascades downward through all live IS-A descendants bottom-up in a single transaction (discovering live children without caller RLS hiding them, then running each child's own permissions, RLS, validation, and actions so unreadable children fail and roll back rather than skipping); when `CascadeDeletes = false`, deleting a role-model parent while live child records exist is refused.
    - Deleting a child entity removes only that child by default, leaving the parent intact unless the disjoint parent declares `SubtypeSelector.RequireResolvedSubtype: true` — meaning whenever the selector resolves to a subtype entity, that subtype is required on save (and in `MjFoldedSubtypeSectionComponent` when `BaseEntity` will not resolve it automatically), deleting a child directly cascades upward to delete its parent, and deleting the parent cascades downward to its child regardless of `CascadeDeletes` (so `MJ: Conversations` parent deletes such as `ConversationEngine.DeleteConversation` continue to work for Comment/Agent Channel conversations while `MJ: Conversations.CascadeDeletes` remains `false`).
    - Mixed Hard-parent → Soft-child hierarchies emit bottom-up physical purge of already soft-deleted Soft descendants inside the Hard parent's generated `spDelete`.
    - CodeGen validates IS-A hierarchy rules (`ValidateISAHierarchyRules`): warns on mixed Hard/Soft delete types and parent/child delete-permission mismatches, and fails CodeGen on invalid `RequireResolvedSubtype` declarations.

### Patch Changes

- d7b364c: Upgrade AI Agent Run skill observability and add a custom left-nav `MJ: AI Skills` form:
  - Fix timeline skill pill spacing, make pills clickable to open `MJ: AI Skills` without selecting the step row, and attach a cached rich Skill Hovercard (`AISkillRecordPreviewPopoverComponent`) displaying Activation Mode, Category/Status, Description snippet, Linked Actions & Bound Agents counts, and a leftmost primary "Open Skill →" action.
  - Upgrade the AI Agent Run step inspector Skills tab with the same Skill Hovercard + "Open Skill" navigation link, fix horizontal right-edge clipping in the Provenance of Authority card, and prevent raw JSON from rendering beneath the Skills/Workflow tabs.
  - Introduce a modern left-nav `MJ: AI Skills` form (`MJAISkillFormComponentExtended`, `AISkillFormPolicy`, `AISkillOverviewPanel`, `AISkillInstructionsPanel`, `AISkillActionsPanel`, `AISkillAgentsPanel`) with inline edit support, KPI stat chips, quick-jump action/agent links, and full MJ Forms Architecture integration.
- 49c01cc: Fix async state transition and concurrency races across Explorer shell, tab container, component cache, server connectivity, entity viewer and grid pagination/kanban/auto-save, document collaboration sessions, slide deck version checkpoints, workspace layout journaling, org-governed application loading, form coordinators and foreign-key fields, and whiteboard widget reload and scene delta tracking (along with DesktopApp and MobileApp Explorer hook state race fixes).
- 37c534b: Fix Computer Use Tier-3-to-Tier-1 replay recording and playback parity, normalize numeric provider error codes, add Computer Use runtime model/effort overrides, fix `NoConsoleErrorsOracle` warning handling, and resolve MJ Explorer production bugs surfaced by full regression testing (Work Queue resource registration and root DI provider, `BaseFormComponent` minified lazy loading, CSV `Tags` parsing on `MJ: Tests`, chart legend drill-down on inferred categories, L2A Data Explorer grid Export button visibility, L2A Add-to-List bare primary key IDs, Data Explorer new-record owning-tab routing, and GraphQL syntax support in `<mj-code-editor>`).
- f32ebe9: Expose the server's active database platform via `CurrentDatabasePlatform` (batched into `CurrentUserAndRoles`), store and report it from `GraphQLDataProvider.PlatformKey` (inherited by `AngularGraphQLDataProvider`), and resolve per-platform `PlatformSQL` `OrderBy` objects (`{ default, postgresql, sqlserver }`) in `EntityDataGridComponent` using `ResolvePlatformKey` instead of always returning `default`. Also update the stale `plainSQL` comment in `form-panel-host-props.builder.ts`. (#5813)
- 133cb5f: Introduce the L0-L2 framework-agnostic MJ Forms architecture (`@memberjunction/forms-core`, `@memberjunction/entity-forms-core`, `@memberjunction/forms-react`, `@memberjunction/forms-svelte`), add Svelte UI layer support (`L1S`-`L5S`) to `@memberjunction/standards`, delegate shared pure helpers in `@memberjunction/ng-base-forms` without breaking changes, and wire a live `<EntityForm />` drawer into `@memberjunction/react-display-showcase`.
- 09aa2ec: Record forms load again after a page refresh or from a direct link in a minified build. The on-demand forms bundle is found by its base class's name, which minifying shortens, so `BaseFormComponent`, `BaseFormSectionComponent`, `BaseFormPanel` and `BaseFormToolbarAction` now record their real names with `StampClassName`.
- 51f2df9: Add `data-testid` hooks (and safe `aria-label` / `role` attributes where they do not alter existing replay targets or introduce non-keyboard `role="button"` / `tabindex="0"`) to form fields, ERD diagram nodes, the Query Browser drawer, and DevTools inspectors so browser replay can target those controls cleanly (zero visual changes).

  **Pending live replay recording waiver (`F-7`):** No fabricated replay traces are included in this static PR. The following tests remain on the LLM tier pending live recording on the booted `:4095`/`:4295` regression stack:
  - **7 missing replay scripts:** `T171`, `T175`, `T177`, `T178`, `T179`, `T180`, `T190`
  - **8 `not-scriptable.json` entries:** `T013`, `T027`, `T037`, `T047`, `T078`, `T081`, `T181`, `T182`
  - **31 new `REG-MJ` tests:** `REG-MJ-0194`–`0211` and `REG-MJ-0213`–`0225` (no `Configuration.ReplayScript` yet; run on the LLM tier until recorded live on the booted stack)

- 7c557f6: `mj-entity-data-grid` now honors the host's column options: `formatter`, `cellClass`, `cellStyle`, `headerClass`, `align`, `headerAlign`, `cellTemplate`, `headerTemplate` and `type` + `format`, and keeps them when a saved grid state rebuilds the columns. A declared column type replaces the field-name currency guess. `mj-explorer-entity-data-grid` gains `Columns` and `GridState` inputs.
- a7c4ce5: `mj-entity-data-grid` gains an opt-in Filter button (`ShowFilterButton`, off by default) with a filter builder over the entity's fields, a `UserFilter` input and `UserFilterChange` output, and removable chips for the active filter. The user's filter is combined with the host's `ExtraFilter` as `(host) AND (user)` for rows, totals and the Excel source, never replacing it. `mj-explorer-entity-data-grid` forwards the three. The view config panel and the grid share `BuildFilterFields`. `ng-ui-components` now exports `MJAppliedFiltersComponent`.
- 9400d64: Record form display and error fixes: a cleared textbox on a UUID, date, number or boolean field stores null instead of an empty string; a refused delete (and save) shows the server's reason from `LatestResult.CompleteMessage`; a new record's edit banner and tab title read "New <singular display name>" (new `GenerateSingularName` in `@memberjunction/global`), and a saved record with no name shows its bare key; the IS-A breadcrumb shows entity display names; an IS-A child entity with no form of its own opens with its nearest parent's class form.
- d1000a6: A section hidden by a Form Chrome Rule `None` no longer mounts or loads. The chrome coordinator gains `RulesResolved` and `IsSuppressed(sectionKey)`; the form container pushes that state to the form (`BaseFormComponent.SetChromeSuppression`), and `IsSectionExpanded` reports a suppressed section collapsed, and a lazily loaded section collapsed while the rules are still loading, so stock related grids and `BaseFormPanel` contributions do not run their RunView. A suppressed panel renders no body, and is hidden in accordion layout too.
- 9592353: Form rail membership by record state and populated-first related sections. A `BaseFormPanel` registration can set `visibleWhen: 'always' | 'saved' | 'new'`; a contribution that does not apply to the record's state is dropped before the rail is worked out and is not mounted, and the form re-resolves on first save. A form can opt in to populated-first related sections (`PopulatedRelatedSectionsFirst`, off by default, left-nav only): once the counts load, related sections with no rows gather into one "No records" rail item after the others, decided once per record.
- 8e603d2: Cached Explorer tabs can refresh on reattach: `BaseResourceComponent` gains `OnReattached()`, `WatchEntities()` and `OnStaleOnReattach()`, and the Knowledge Hub configuration reloads its credential list when a credential changed while the tab was cached. The form overlay and the test-harness window dock now ask for a render after async changes.
- a9aeb09: Share record preview rendering, positioning, hover intent and Quick Edit between Angular and React. Add a disconnected interactive preview to the React display showcase.
- 7d98275: Migrate all 102 legacy `mjUILayer` declarations (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L3`, `L3A`, `L4A`, `L5A`, `L5R`) based on an explicit dependency and source-import audit (`scripts/audit-ui-layers.mjs` + `plans/archive/UI_LAYER_MIGRATION_TABLE.md`). Adds per-subpath `mjUILayerExports` to `@memberjunction/ui-primitives-core` and updates `UI_LAYERING_GUIDE.md`, `CLAUDE.md`, `AGENTS.md`, and Angular nested guides.
- 617a495: Upgrade Grid Master-Detail row expansion to support 4-channel inbound FK discovery (1:N regardless of `DisplayInForm`, multi-FK OR groups, M:N `joinView` subqueries, and polymorphic `EntityIDFieldName` links), any accessible saved `MJ: User View` across all 13 built-in display modalities (plus `inherit`), and any registered Form Contribution (`BaseFormPanel` or metadata `MJ: Entity Form Contributions`) via a decoupled `BaseFormDetailContributionDriver` with frameless `EmbeddedInDetailRow` rendering and zero circular dependencies.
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
- Updated dependencies [49c01cc]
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
- Updated dependencies [9ba09c1]
- Updated dependencies [7b4afd3]
- Updated dependencies [f32b2cd]
- Updated dependencies [fa1e499]
- Updated dependencies [a62e908]
- Updated dependencies [2d92085]
- Updated dependencies [0e8dbd5]
- Updated dependencies [f32ebe9]
- Updated dependencies [f185101]
- Updated dependencies [e46f23a]
- Updated dependencies [f6f497a]
- Updated dependencies [6588fbe]
- Updated dependencies [c83d105]
- Updated dependencies [61532b0]
- Updated dependencies [bdff0b8]
- Updated dependencies [53de261]
- Updated dependencies [133cb5f]
- Updated dependencies [06ac398]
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
- Updated dependencies [e2fffa6]
- Updated dependencies [7f52fcb]
- Updated dependencies [07f701b]
- Updated dependencies [e7e0848]
- Updated dependencies [ab6c3ca]
- Updated dependencies [ce90e62]
- Updated dependencies [5c73090]
- Updated dependencies [5ff32e5]
- Updated dependencies [4a01865]
- Updated dependencies [27113b0]
- Updated dependencies [c693312]
- Updated dependencies [8d4c404]
- Updated dependencies [326b44a]
- Updated dependencies [9be51bb]
- Updated dependencies [cd5a96a]
- Updated dependencies [788fd55]
- Updated dependencies [cc3d62a]
- Updated dependencies [a0a744f]
- Updated dependencies [66701e9]
- Updated dependencies [b968fbe]
- Updated dependencies [43a2a7c]
- Updated dependencies [fd45e9d]
- Updated dependencies [247b8ba]
- Updated dependencies [e0e6006]
- Updated dependencies [5460078]
- Updated dependencies [0ceb39d]
- Updated dependencies [0aa0fa3]
- Updated dependencies [5695bf3]
- Updated dependencies [b801051]
- Updated dependencies [7c557f6]
- Updated dependencies [2f74bd6]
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
- Updated dependencies [6677273]
- Updated dependencies [7d98275]
- Updated dependencies [617a495]
- Updated dependencies [e041051]
- Updated dependencies [311ef47]
- Updated dependencies [22a2db3]
  - @memberjunction/core@6.3.0-edge.8
  - @memberjunction/core-entities@6.3.0-edge.8
  - @memberjunction/global@6.3.0-edge.8
  - @memberjunction/ng-entity-viewer@6.3.0-edge.8
  - @memberjunction/ng-base-types@6.3.0-edge.8
  - @memberjunction/viewing-core@6.3.0-edge.8
  - @memberjunction/ng-code-editor@6.3.0-edge.8
  - @memberjunction/ui-primitives-core@6.3.0-edge.8
  - @memberjunction/graphql-dataprovider@6.3.0-edge.8
  - @memberjunction/forms-core@6.3.0-edge.8
  - @memberjunction/ng-react@6.3.0-edge.8
  - @memberjunction/record-preview-core@6.3.0-edge.8
  - @memberjunction/ng-html-editor@6.3.0-edge.8
  - @memberjunction/ng-ui-components@6.3.0-edge.8
  - @memberjunction/ng-file-storage@6.3.0-edge.8
  - @memberjunction/ng-shared-generic@6.3.0-edge.8
  - @memberjunction/interactive-component-types@6.3.0-edge.8
  - @memberjunction/ng-list-management@6.3.0-edge.8
  - @memberjunction/ng-markdown@6.3.0-edge.8
  - @memberjunction/ng-notifications@6.3.0-edge.8
  - @memberjunction/ng-record-changes@6.3.0-edge.8
  - @memberjunction/ng-record-clone@6.3.0-edge.8
  - @memberjunction/ng-record-tags@6.3.0-edge.8

## 6.3.0-edge.7

### Minor Changes

- 44f9588: Add Contract 1 (`B/S-1`) up-front additive schema and `JSONType` sweep for Unified MJ Testing, Replay, Live AI Canaries, and Harbor Interoperability:
  - Add `SplitTestRunObservation` and `SplitTestRunScore` tables with `ServerOperationOnly` write authority, fenced `ClaimToken`/`ClaimedAt` lease columns, `CHECK (IsPrimarySubjectObservation = 0 OR ExposedAt IS NOT NULL)`, filtered unique and composite query indexes, and dual-dialect RLS filters bound via `MJ: Entity Permissions`.
  - Add nullable `EvaluatedDenominator` to `SplitTestSnapshot` and nullable `Configuration` columns to `SplitTestSnapshot`, `SplitTestAssignment`, `TestRun`, `TestRunFeedback`, and `TestRunOutput`, with a matching `pg-migrate-v2` PostgreSQL migration (`migrations-pg/v6/`).
  - Extend existing `JSONType` definitions (`ITestConfiguration`, `ISplitTestConfiguration`, `ISplitTestVariantConfiguration`, `ISplitTestGoalConfiguration`) and add the 10 new `JSONType` definitions covering all 14 evaluation and canary entities.
  - Add a minimal read-only Run Observations grid section to the custom `MJ: Split Tests` Explorer form.

- bdedecb: Add the Guided Tours framework primitive (Phases 0–3) and extract `@memberjunction/graph` as a standalone zero-dependency graph engine.
  - **`@memberjunction/graph`**: Extract generic DAG/state-machine traversal (`IGraphRepository`, `FindEligibleNodes`, `EvaluateOutgoingEdges`, `IsJoinSatisfied`, `DetectCycle`), topological/reachability/dominator algorithms, and pure Sugiyama layered layout (`LayoutGraphNodes`, `RankGraphNodes`, `GraphLayoutBounds`) from `@memberjunction/ai-core-plus` into a standalone L0 package shared by Flow agents, TaskGraph, and Guided Tours.
  - **Guided Tours schema, JSONTypes & Remote Operations**: Add the 14-table Guided Tours schema (`Tour`, `TourVersion`, `TourStep`, `TourStepPath`, `TourStepType`, `TourTrigger`, `TourPrerequisite`, `TourSurface`, `TourSurfaceTour`, `LearningPath`, `LearningPathTour`, `TourRun`, `TourRunStep`, `TourOverride`), strongly typed `Configuration` / `Anchor` / `Completion` / `Goal` / `Prepare` / `LaunchPolicy` / `Definition` `JSONType` interfaces, and 5 `Tours.*` Remote Operations (`RecordEvents`, `EvaluatePredicates`, `GetSurfaceTours`, `ClaimGuestRuns`, `PublishTour`).
  - **`@memberjunction/tours-runtime` & `TourEngine`**: Add the pure TypeScript `TourSession` runtime with pluggable step logic (`Spotlight`, `Action`, `Modal`, `Banner`, `Beacon`, `Choice`, `Media`, `AskAgent`, `EmbeddedComponent`), 13 anchor strategies, 10 completion checks, 7 smart triggers, eligibility & interruption-budget chain, `Visual` / `Verify` / `Recorder` directors, `TourAgentToolkit`, and `TourEngine` client metadata/progress cache with optimistic run overlays.
  - **`@memberjunction/ng-tours` & `<mj-tour-host>` web element**: Add Light DOM tour overlays isolated via `@layer mj-tours-defaults` + `mjt-` classes + `--mj-z-tour-*` tokens, SVG `evenodd` spotlight cutout, `SiblingInertManager` / `TourFocusManager` (including `ArrowLeft`/`ArrowRight` navigation), runtime `ComponentSpec` interactive steps (`<mj-react-component>`), and a two-stage standalone `<mj-tour-host>` custom element (`mj-tours.js` shell + lazy `mj-tours-session.js` + split step chunks).
  - **`@memberjunction/tours-server` & shared embed sessions**: Add `MJTourEntityServer` / `MJTourStepEntityServer` / `MJTourVersionEntityServer` immutability & canonical SHA-256 snapshotting, server predicates, Remote Operations (with automatic initial v1 snapshotting on first run and `UI`-role ownership enforcement), Actions, `TourSurface` (`ts_*`) guest session support in `WidgetSessionService` with RV4 guest-to-user claim and RV5 erasure, 36 core shipped tours (155 steps), 2 interactive `ComponentSpec` tour widgets, 11 learning paths, and deterministic server integration bundle `IT244` (`guided-tours`).
  - **MJ Explorer, Tour Studio, Embedded Sage (`Chrome="bar"`) & `tour-anchors` check**: Integrate `ExplorerTourHost`, shell User Menu Tours & Learning Paths launcher, Omnibar tour search & `"how do I"` signal, 4-tab `TourStudioDashboard`, compact `Chrome="bar"` mode on `<mj-realtime-session-overlay>` & `<mj-realtime-widget>` gated behind `Tours.SageVoiceGuide.Enabled` (default `false`), headless `TourChannel` driving verbs (`highlight`, `selectChoice`, `advanceStep`, `goBack`, `demonstrateStep`) with a 3-tier safety gate, `FormAnchorNavigator`, and the `tour-anchors` static standards check.

- 8dfd21b: Unified commenting, in-place WYSIWYG suggestions, dedicated `Comment Mention` notifications with end-to-end anchor deep-links, and calm fire-and-forget `@Agent` comment execution across MJ Docs, MJ Sheets, MJ Slides, and Data Entity Records.
  - Added the dedicated `Comment Mention` notification type and `Comment Mention - Email` template in `metadata/notifications/` and `metadata/templates/`, decoupled from `Resource Shared`.
  - Fixed mention notification routing (`Entity` name on record comments, `Artifacts` resource type for `MJ: Artifacts` / `MJ: Conversation Artifacts`, `{ type: 'conversation', conversationId, messageId }` for unanchored chat mentions), `NavigationService.OpenEntityRecord` / `OpenArtifact` query-param forwarding, and `RecordResource` / `ArtifactResource` anchor deep-link round-tripping.
  - Added the unified fire-and-forget `InvokeAgentInCommentThread` GraphQL mutation with `AgentRunStatusPublisher` + `StartLivenessPulse` calm working state, `AgentRunner.persistProgressToDetail` option (preventing noisy step-by-step progress overwrites in comment threads), A19 `MarkServerAuthoredReply()` fixes across `DocumentCollaborationResolver` and `artifact-comment-suggestion-helper`, and resolve/reopen authorization for collaborators on plain anchored comments.
  - Added reusable L2 `<mj-comment-composer>` and `<mj-comment-mention-text>` components (shared across Docs, Sheets, Slides, and Record Comments), upgraded inline `MJ: Field Suggestions` previews on form fields, and upgraded MJ Docs, MJ Sheets, and MJ Slides with in-place WYSIWYG track-changes/redlines, Suggesting/Clean Preview toggles, and anchored margin comment cards.

### Patch Changes

- 186da38: Fix three live-testing UX issues in unified Docs/Sheets/Slides commenting and Library document import:
  - Prevent raw `@{"type":"agent",...}` wire mention JSON from flashing in the Docs comment composer while posting (and add defense-in-depth normalization in `CommentComposerComponent.DraftText`).
  - Rename Docs right-click context menu items from "Add Anchored Comment" to "Add Comment" and auto-focus the comment composer textarea across Docs, Sheets, and Slides when adding a comment.
  - Transition immediately to the full-canvas Artifact Viewer after creating, importing, or synthesizing a Library document (reloading workspace data in the background) and show explicit "Importing…" progress inside the upload/import dialog.

- cb4a668: Distinguish permission/authorization refusals from transient server errors in `EntityDataGridComponent` (#7571): show an "Access denied" empty state with a lock icon, `warning` variant, a clear permission message, and no Retry button while preserving the raw error detail. Also hide `DisplayInForm` related-entity sections in `MjRecordFormContainerComponent` when the current user lacks `CanRead` permission on the related entity.
- 19cfc3a: Isolate unstamped `ClassFactory` base classes by constructor identity when class names are mangled by a production minifier (duplicated physical copies of an unstamped base class no longer share registrations in minified builds unless stamped with `StampClassName`), stamp `FKLookupStrategy` and guard strategy instantiation against constructor failures or mismatched instances, and truncate oversized first browser diagnostic messages in `FormatDiagnosticsDigest` without splitting UTF-16 surrogate pairs.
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
- Updated dependencies [cb4a668]
- Updated dependencies [19cfc3a]
- Updated dependencies [9289779]
- Updated dependencies [7b1a4d9]
- Updated dependencies [5fdec2c]
- Updated dependencies [2bbabad]
- Updated dependencies [15b8d88]
- Updated dependencies [f690c3d]
- Updated dependencies [6483f0b]
- Updated dependencies [bdedecb]
- Updated dependencies [f1a0831]
- Updated dependencies [e87e567]
- Updated dependencies
- Updated dependencies [3c97651]
- Updated dependencies [aaa781e]
- Updated dependencies [a8a7f80]
- Updated dependencies [a6f9b2d]
- Updated dependencies [26d8f46]
- Updated dependencies [d25b154]
- Updated dependencies [f64e92d]
- Updated dependencies [e2c3f43]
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
  - @memberjunction/interactive-component-types@6.3.0-edge.7
  - @memberjunction/global@6.3.0-edge.7
  - @memberjunction/ng-notifications@6.3.0-edge.7
  - @memberjunction/ng-entity-viewer@6.3.0-edge.7
  - @memberjunction/graphql-dataprovider@6.3.0-edge.7
  - @memberjunction/ng-shared-generic@6.3.0-edge.7
  - @memberjunction/ui-primitives-core@6.3.0-edge.7
  - @memberjunction/ng-base-types@6.3.0-edge.7
  - @memberjunction/ng-code-editor@6.3.0-edge.7
  - @memberjunction/ng-file-storage@6.3.0-edge.7
  - @memberjunction/ng-list-management@6.3.0-edge.7
  - @memberjunction/ng-react@6.3.0-edge.7
  - @memberjunction/ng-record-changes@6.3.0-edge.7
  - @memberjunction/ng-record-clone@6.3.0-edge.7
  - @memberjunction/ng-record-tags@6.3.0-edge.7
  - @memberjunction/viewing-core@6.3.0-edge.7
  - @memberjunction/ng-html-editor@6.3.0-edge.7
  - @memberjunction/ng-markdown@6.3.0-edge.7

## 6.3.0-edge.6

### Patch Changes

- b338259: Resolve human-friendly display names, icons, domains, and tooltips for left-rail "More" sections (including slot-mounted contributions and dynamic stock related-entity grids), surface populated sections first with domain grouping for large More lists, pin System Metadata to the bottom below a hairline divider, add inline quick filtering and a Hide/Show empty toggle, and apply the same resolution to Section Manager items and section search.
- f074499: Unify left-rail section filtering on `View -> Search sections...` (with active-filter chip, smart search-through-empty, non-clobbering More auto-expansion, and per-entity persistence), default whole-rail `Hide empty sections` to `true` with synced View-menu and zero-height rail-header eye toggles, and add `Reset view to defaults` in `View -> Layout`.
- 77c7987: Share Explorer's client tool dispatcher across chat and realtime. Standard widgets expose scoped navigation and inspection through ComponentUI. Realtime screen and camera indicators follow frame delivery, and shared input requires a live, verified grant. Fix realtime test loading in the xAI and ElevenLabs packages.
- 2799136: Extract the Web Studio Brand Kit preview and Split Test analytics into reusable L2 widgets in `@memberjunction/ng-pages` — `<mj-brand-kit-overview>` (live WCAG 2.1 AA palette audit, typography, logos, NeverInvent, GenerationPolicy, optional usage summary, live `RefreshToken` recompute, malformed-JSON tolerant) and `<mj-split-test-analytics>` (KPIs, variants table, line + credible-interval charts, guardrails; 8 design-token series colors, de-collided end labels with leader lines and taller charts for 6+ arms, optional `AutoLoad` through `ProviderToUse`) — together with their L0 view-model, analytics, chart geometry and the shared keyset-paginated `LoadSplitTestAnalyticsData` loader. The Web Studio Brand Kits and Split Tests dashboards now render these widgets (Split Tests gains an "Open test" header action), and new custom `MJ: Brand Kits` and `MJ: Split Tests` entity forms lead with them. The moved helpers are no longer exported from `@memberjunction/ng-dashboards`; import them from `@memberjunction/ng-pages`. `MjEntityFormHostComponent` now forwards its bound `Provider` to every dynamically mounted form and form section, so their `ProviderToUse` honors the host's provider instead of falling back to the global `Metadata.Provider`.
- Updated dependencies [b4d5e33]
- Updated dependencies [e8f3172]
- Updated dependencies [d7f90b5]
- Updated dependencies [4924d0b]
- Updated dependencies [60404be]
- Updated dependencies [b7c2a8a]
- Updated dependencies [9455f9c]
- Updated dependencies [8c2b191]
- Updated dependencies [2e1e780]
- Updated dependencies [5cdce8f]
- Updated dependencies [1f4ce82]
- Updated dependencies [1f4ce82]
- Updated dependencies [b214135]
- Updated dependencies [b183e15]
- Updated dependencies [23a7a6c]
- Updated dependencies [57a3e8c]
- Updated dependencies [5f53d0e]
- Updated dependencies [434a681]
- Updated dependencies [976e255]
- Updated dependencies [4763f00]
- Updated dependencies [f0507b7]
- Updated dependencies [303c70b]
- Updated dependencies [94409e7]
- Updated dependencies [7335284]
- Updated dependencies [eaa1a53]
- Updated dependencies [950a469]
- Updated dependencies [3f9dda5]
- Updated dependencies [bcdf4ca]
- Updated dependencies [efc5416]
- Updated dependencies [7764e64]
- Updated dependencies [910f3e1]
- Updated dependencies [608ba57]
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
  - @memberjunction/graphql-dataprovider@6.3.0-edge.6
  - @memberjunction/ng-entity-viewer@6.3.0-edge.6
  - @memberjunction/ng-ui-components@6.3.0-edge.6
  - @memberjunction/ng-notifications@6.3.0-edge.6
  - @memberjunction/global@6.3.0-edge.6
  - @memberjunction/ng-markdown@6.3.0-edge.6
  - @memberjunction/ui-primitives-core@6.3.0-edge.6
  - @memberjunction/ng-base-types@6.3.0-edge.6
  - @memberjunction/ng-code-editor@6.3.0-edge.6
  - @memberjunction/ng-file-storage@6.3.0-edge.6
  - @memberjunction/ng-list-management@6.3.0-edge.6
  - @memberjunction/ng-react@6.3.0-edge.6
  - @memberjunction/ng-record-changes@6.3.0-edge.6
  - @memberjunction/ng-record-clone@6.3.0-edge.6
  - @memberjunction/ng-record-tags@6.3.0-edge.6
  - @memberjunction/ng-shared-generic@6.3.0-edge.6
  - @memberjunction/interactive-component-types@6.3.0-edge.6
  - @memberjunction/viewing-core@6.3.0-edge.6
  - @memberjunction/ng-html-editor@6.3.0-edge.6

## 6.3.0-edge.5

### Minor Changes

- 8bd7a1d: Deliver the platform-wide User Views, Data Explorer, cross-stack viewing, and Explorer consolidation capabilities (with zero SQL migrations and declarative `metadata/` additions for view types, viewing components, User Views actions, Query Builder agent integration, and consolidated Explorer applications):
  - Extract the framework-agnostic L0 `@memberjunction/viewing-core` runtime (`ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, `DataExplorerLayoutPrefsV1`, `ViewTypeRegistryCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, and field/column/card formatters).
  - Upgrade `<mj-view-workspace>`, `DataExplorerDashboardComponent`, `UserViewResource`, and `<mj-entity-data-grid>` with `<mj-split-pane>`, `UserInfoEngine` preference persistence, FLS/RLS/concurrency-gated inline editing, FK lookup editor, context menus, `TransactionGroup` bulk edits, visual filter pills, `<mj-ai-filter-bar>` + `SmartFilterPreviewResolver` (`PreviewSmartFilter`), Alternate Base View selector, and the zero-cycle tabbed `RichRecordInspectorDrawerComponent`.
  - Add pluggable Kanban, Chart, and Pivot view types, `<mj-view-sharing-panel>` (`MJ: Resource Permissions` + `IsShared` sync), User View Categories, Pin to Home, Add to Dashboard, and columnar/keyset (`AfterKey`) query planning.
  - Support pure-TS utility parts (`language: "ts"`, `type: "utility"`), host `utilities.views` + `callbacks.OpenUserView` with default-deny `dataRequirements.views` allowlist and host FLS scrubbing, reusable viewing TSX/TS `ComponentSpec`s (`UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, `ViewingQueryHelpers`, `ViewingFilterHelpers`), Query Builder `Create User View` / `Update User View` / `List User Views` actions, and consolidated Explorer application routing (`MOVED_NAV_ITEMS`).

- 20fe755: Final UX polish, bug-fix, and platform integration pass for Data Explorer, User Views, Query SQL composition, and agent notifications:
  - Fixed field comments popover mounting in `RichRecordInspectorDrawerComponent` (read-only & Quick Edit), upgraded Summary fields to collapsible Form-Section grouping, and fixed URL `record` / `recordId` drawer restoration on browser refresh (`ViewWorkspaceComponent`, `DataExplorer`, `UserViewResource`).
  - Fixed `ViewTypeSwitcherComponent` dropdown overlay stacking (`position: fixed`, viewport-clamped z-index above grid toolbar) and unified AG Grid sort indicator restoration with header-click sort state.
  - Added `ResolveSmartViewDefaults` (with optional `EntityInfo.Configuration.viewing` JSON hints) in `@memberjunction/viewing-core`, upgraded all view property-sheet dropdowns to searchable `<mj-dropdown [Filterable]="true">`, and added interactive `<mj-entity-data-grid>` drill-down with "Open as Grid Filter" and persisted state to Chart and Pivot renderers.
  - Evolved `<mj-ai-filter-bar>` into the LLM-powered "Just Ask" View AI Bar routing every request through `AIPromptRunner` (`Smart Filter Generation` with `Gemini 3.5 Flash-Lite` & `GPT-OSS-120B (Cerebras)`) with context-aware current view state, additive/subtractive column mutations (`AddColumns`/`RemoveColumns`), `ClearFilter`, `OrderBy`, `ViewTypeName`, `GroupByField`, strict deterministic FLS & SQL injection validation (zero natural-language regex parsing), per-entity `UserInfoEngine` prompt history popover (last 20 prompts), and a translucent view-updating canvas overlay.
  - Wired `User Views` sharing into the unified `CreateShareNotification` pipeline (`MJ: User Notifications` + `/resource/view/:viewId`), extended `DataArtifactViewerComponent` to render `userViewId` Data artifacts inline live via `<mj-entity-viewer>`, and updated Query Builder prompts accordingly.
  - Added unified reusable `<mj-query-sql-viewer>` (`@memberjunction/ng-query-viewer`) with clickable parameterized `{{query:"..."}}` inline nested inspection and record navigation across Data/Query Artifact SQL tabs, Query Info Panel, Query Browser, and Query Form.
  - Fixed duplicate agent-completion toast notifications (UUID-normalized `dedupeKey`, case-insensitive `ShouldSuppressToast`) and wired toast click-through navigation back to the exact Chat conversation.
  - Fixed Query Builder live inline View artifacts by adding `userViewId`, `userViewEntityName`, `userViewExtraFilter`, and `userViewType` to `PayloadSelfWritePaths` and validation schema and updating the prompt example with required `plan` + `newElements`, decluttered `UserViewResource` toolbar (`Pin to Home` / `Add to Dashboard`), and fixed `ResourcePermissionsComponent` `OnPush` change detection (`markForCheck()` in `ngAfterViewInit`) when hosted inside `ViewSharingPanelComponent`.

### Patch Changes

- a5ca48e: Add FLS-safe SmartFilterPreviewResolver, visual filter pill bar with AI filter bar and filter dialog, embedded record history/tags and inline comments, and the zero-cycle tabbed RichRecordInspectorDrawerComponent.
- dfbd950: Extract framework-agnostic L0 viewing primitives into `@memberjunction/viewing-core` and update Angular entity viewer and downstream workspace callers to consume them directly.
- Updated dependencies [d1ee189]
- Updated dependencies [0d6674c]
- Updated dependencies [cdbe74b]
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
- Updated dependencies [deac234]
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
- Updated dependencies [706e28f]
- Updated dependencies [ed2e38b]
- Updated dependencies [0d6674c]
- Updated dependencies [529da2b]
- Updated dependencies [57852d7]
- Updated dependencies [20fe755]
- Updated dependencies [5158cc2]
- Updated dependencies [57852d7]
- Updated dependencies [8894a30]
  - @memberjunction/core@6.3.0-edge.5
  - @memberjunction/ng-list-management@6.3.0-edge.5
  - @memberjunction/ng-entity-viewer@6.3.0-edge.5
  - @memberjunction/global@6.3.0-edge.5
  - @memberjunction/core-entities@6.3.0-edge.5
  - @memberjunction/graphql-dataprovider@6.3.0-edge.5
  - @memberjunction/ng-record-changes@6.3.0-edge.5
  - @memberjunction/ng-record-tags@6.3.0-edge.5
  - @memberjunction/ng-ui-components@6.3.0-edge.5
  - @memberjunction/interactive-component-types@6.3.0-edge.5
  - @memberjunction/ng-file-storage@6.3.0-edge.5
  - @memberjunction/ng-react@6.3.0-edge.5
  - @memberjunction/viewing-core@6.3.0-edge.5
  - @memberjunction/ng-code-editor@6.3.0-edge.5
  - @memberjunction/ng-notifications@6.3.0-edge.5
  - @memberjunction/ng-base-types@6.3.0-edge.5
  - @memberjunction/ng-record-clone@6.3.0-edge.5
  - @memberjunction/ng-shared-generic@6.3.0-edge.5
  - @memberjunction/ng-html-editor@6.3.0-edge.5
  - @memberjunction/ng-markdown@6.3.0-edge.5

## 6.3.0-edge.4

### Minor Changes

- b063e05: Add inline form-field Metadata Override badges, layer-chain inspector popovers, and Decision 3 direct-edit guard in `@memberjunction/ng-base-forms`, plus the dedicated Admin Metadata Overrides triage dashboard (`AdminMetadataOverridesResource`, wired to `ApplyMetadataOverrides` and added to Admin app navigation) in `@memberjunction/ng-dashboards` (Slice 6).
- 29f39b5: Wave 7 unified platform performance optimizations across database, wire protocol, server CPU/memory, and MJ Explorer bundles:
  - **Composite & filtered database indexes** (`V202612090600__v6.3.x__Performance_Wave7_Composite_Indexes`, SQL Server + PostgreSQL via `pg-migrate-v2`) on `UserNotification`, `ConversationDetail`, `AIAgentRunStep`, and active `AIAgentRun` rows.
  - **Columnar `RunViews` / `RunViewsWithCacheCheck` wire format** (`WireFormat: 'columnar'` → `Columns`, `PrimaryKeyColumnIndices`, `RowsJSON`) cutting live multi-row wire payloads by ~66% while preserving full backward compatibility and field-level security key omission.
  - **Negotiated Brotli (`br`) compression, bounded pre-compressed `Buffer` LRU cache, HTTP `ETag`/`304`, and `GetDatasetItemsByCode` warm-stale item delta sync** in `MJServer`, `MJCore`, `GenericDatabaseProvider`, and `GraphQLDataProvider`.
  - **`SaveReturnMode: 'datestamps_only_on_update'`** keeping full base-view virtual field hydration on `Create` while skipping multi-JOIN/recursive-CTE base-view re-reads on `Update` for `MJ: Conversations`, `MJ: Conversation Details`, and `MJ: User Notifications` (SQL Server + PostgreSQL parity).
  - **Azure OpenAI `PrefixPromptCache: true`** enabled in vendor `ModelDefaults` metadata.
  - **Default telemetry `broadcast.excludedEntities`** (`DEFAULT_BROADCAST_EXCLUDED_ENTITIES`) with `broadcast.additionalExcludedEntities` config union and `RegisterBroadcastExcludedEntities()` programmatic registration for downstream Open Apps.
  - **Server CPU hotspots & `Server-Timing`**: WeakMap entity-relation lookup cache + `FieldByName` in `uuidFilterParameterizer`, deduplicated `GetEffectiveRowFilterWhereClause`, precomputed SHA-256 token digest `Map` in `GetDataResolver`, shared `FieldMapper` and batched `ResolvePermissionsBatch` in `ResolverBase`, strictly user-keyed request-scoped `ArtifactPermissionEngine` memoization, and `Server-Timing` response headers (`auth`, `rls`, `sql`, `serialize`, `total`).
  - **SharedWorker diet** (`@memberjunction/graphql-dataprovider/worker` subpath) reducing Explorer's `SharedTabKernel` worker from 5.74 MB to 275 KB (-95.3%).
  - **Explorer lazy loading + idle background prefetch**: severed eager `ConversationsModule` and `CoreGeneratedFormsModule` from `AppModule` and `BootstrapLite`, added wildcard `LazyModuleRegistry` + `requestIdleCallback` background prefetch in `ShellComponent`, cutting initial `AppModule` JS closure from 29.67 MB to 21.08 MB (-29.0%).
  - **Removed legacy per-entity GraphQL read operations & scoped directives to root fields**: stopped emitting unused `All<E>s`, `Find<E>ByID`, and `Run<E>View*` queries (cutting `__mj.ts` from 130,623 → 102,374 LOC and 3,730 → 1,558 operations; reads route through generic `RunView*` / `RunViews` / `GetEntityRecord`), and scoped `ApplyBuiltInDirectivesTransformer` to `MapperKind.ROOT_FIELD` plus `@RequireSystemUser`-annotated object fields.

### Patch Changes

- 879b310: Add governed Field Suggestions actions (Suggest Field Change, Accept/Reject/Undo Field Suggestion, atomic Accept/Reject Suggestion Group), server-side provenance/grouping/evidence/undo lifecycle enforcement, fail-closed own-task auto-apply policy evaluation and non-widening guards, and multi-suggestion UI coalescing with permission-checked evidence chips and undo controls (tracking #7139).
- d0fb2e8: Filled `mjButton` labels, and solid status badges and chips, now pass WCAG AA (4.5:1) in both themes at rest, hover and press (MJ#3372). New tokens `--mj-status-on-success`, `--mj-status-on-error` and `--mj-status-on-info` are near-black in both themes, like the existing `--mj-status-on-warning`. They replace `--mj-text-inverse` and literal `white` labels on solid `--mj-status-*` fills; together with brand fills that had a literal white label, 140 rules now use their fill's own on-color. `--mj-brand-on-primary` is now near-black in dark mode, because the dark primary fill gets lighter on hover and press. New `--mj-status-{success,warning,error}-hover` fills make status buttons lighter on hover; 29 hover and press rules that darkened a fill under its label now use the paired hover fill. The stock press no longer composites through `opacity: .9`. ThemeEngine's contrast report checks every button label at 4.5:1 instead of 3:1. A new `check:on-color-pairing` gate rejects a label that is not paired with its solid status or brand fill, in CSS, SCSS, TS styles and `.html` inline styles, including `-hover` fills, gradients and `var()` fallbacks, and a hover that darkens a brand or status fill with `color-mix(..., black)`. Skill chips with a custom color (composer and saved messages) now pick a white or near-black label from the fill's luminance through the new ThemeEngine helper `ReadableLabelOnFill` and `ResolveSkillChipColors` in `ng-composer`. The `MJDialogService` danger button has a hover fill. `BuildContrastReport` skips the new pairs when a partial token map does not carry them, instead of throwing.
- 7b42200: Fix three form-field dirty/rewind UX issues in `MjFormFieldComponent`: hide the original-value rewind indicator on unsaved new records (`!Record.IsSaved`), switch the original-value popover to viewport-clamped `position: fixed` positioning with automatic above/below flipping and scroll/Escape/outside-click dismissal so it never clips inside overflow-constrained form sections, and keep label action icons tightly inline beside the label without orphan wrapping.
- 7bbc70e: A `datetime` or `datetimeoffset` field edited through the form's date picker now saves the picked day in the browser's time zone and keeps the time of day the field already had. Before, the picked day was saved as midnight UTC, so west of Greenwich the saved value read back as the evening of the previous day (pick 26 November, read `11/25/2026, 7:00:00 PM` in New York). The picker also opens on the local day, the day read mode shows. `date` columns are unchanged.
- 4200141: HTML editor: editing engine, Angular component, clipboard, browser tier, and adoption for HTML form fields.

  `@memberjunction/ng-html-editor` is now usable. It is a DOM-native WYSIWYG editor: the `contenteditable` DOM _is_ the document, there is no internal model or schema, and normalization runs only at load, at paste, and at the seams of the command being executed — so HTML the user did not touch (Outlook reply chains, layout tables, conditional comments, inline styles) survives load → edit → serialize. A CI-gated fixture suite and a Playwright browser tier enforce that.

  **Engine (Angular-free)**
  - Undo as pure snapshots: raw HTML plus the selection as index paths. The loaded document is the first entry; each command checkpoints before and after, so typing after a command undoes separately; native typing coalesces; IME compositions checkpoint at `compositionstart`.
  - Inline formats (bold, italic, underline, strikethrough, inline code, links) with alias awareness — `<strong>` reads as bold, `<em>` as italic — because tags are never rewritten on load. Pending formats at a collapsed caret.
  - Block formats: quotes, lists, headings. List nesting always places the sublist inside the previous item (valid markup, unlike the reference implementation).
  - Keyboard: Enter (with escape-from-empty-item), Shift+Enter, Backspace, Delete, Tab, Space with autolinking, standard shortcuts, and `beforeinput` intents routed to the same handlers.
  - Clipboard: copy and cut write HTML with its context plus plain text; paste runs the clean pipeline and merges into the caret block; plain-text paste, Ctrl/Cmd+Shift+V, drop, and images handed to the host. Forward Delete is engine-owned and grapheme-aware.

  **Angular**
  - `<mj-html-editor>`: `ControlValueAccessor`, `Html`/`MinHeight`/`MaxHeight`/`ImagePaste` inputs, placeholder, `Disabled`/`ReadOnly`, `BeforePaste`/`AfterPaste` cancelable pair, `PasteImage`, Ctrl/Cmd+K for links, click below a trailing quote to add a line.
  - `<mj-html-editor-toolbar>`: token-styled, one Tab stop with arrow-key navigation, pressed state from the document.
  - `<mj-html-editor-link-editor>`: inline popover, not a modal.

  **`ng-base-forms`**
  - Fields with explicit `ExtendedType = 'HTML'` now edit visually in `<mj-html-editor>` (using the `'email'` load sanitize profile) with a Visual / Source switch (`<mj-view-toggle>`). Values that contain a whole document (`<html>`, `<head>`, `<body>`, doctype) or embedded `<style>` blocks open in Source by default, and auto-detected long-text HTML fields (`ExtendedType = null`) remain on Source by default so template markup is never silently rewritten (users can still switch to Visual via the toggle). Pasted images route through the existing `MaxStoredImageChars` / compress-to-fit guardrails. Markdown and Code fields are unchanged.

  **Testing**
  - Covered by three tiers: jsdom engine + Angular DOM specs (with axe scans) in `@memberjunction/ng-html-editor`, Angular DOM specs in `@memberjunction/ng-base-forms`, and real-Chromium Playwright specs (`pnpm run test:live`) over an esbuild-bundled harness. `pnpm run playground` serves a manual smoke-test bench with a semantic diff against the loaded document.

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
- Updated dependencies [a337cd9]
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
- Updated dependencies [4200141]
- Updated dependencies [8e8b713]
- Updated dependencies [8b89d4c]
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
  - @memberjunction/graphql-dataprovider@6.3.0-edge.4
  - @memberjunction/ng-ui-components@6.3.0-edge.4
  - @memberjunction/ng-entity-viewer@6.3.0-edge.4
  - @memberjunction/ng-file-storage@6.3.0-edge.4
  - @memberjunction/ng-list-management@6.3.0-edge.4
  - @memberjunction/ng-record-changes@6.3.0-edge.4
  - @memberjunction/ng-shared-generic@6.3.0-edge.4
  - @memberjunction/ng-markdown@6.3.0-edge.4
  - @memberjunction/ng-html-editor@6.3.0-edge.4
  - @memberjunction/ng-base-types@6.3.0-edge.4
  - @memberjunction/ng-code-editor@6.3.0-edge.4
  - @memberjunction/ng-notifications@6.3.0-edge.4
  - @memberjunction/ng-react@6.3.0-edge.4
  - @memberjunction/ng-record-clone@6.3.0-edge.4
  - @memberjunction/ng-record-tags@6.3.0-edge.4
  - @memberjunction/interactive-component-types@6.3.0-edge.4
  - @memberjunction/global@6.3.0-edge.4

## 6.3.0-edge.3

### Minor Changes

- 71817de: Wave S4.1a form chrome runtime upgrades (`DEFAULT_AUTO_LEFT_NAV_AT = 2` on non-More groups, `slot: 'header'` persistent banner slot, `DefaultWidthMode` on `IEntityFormConfiguration` / `BaseFormComponent`, saved Lead Overview vs unsaved Details initial focus) and Font Awesome 6 Free Solid (`fa-solid fa-*`) Angular CodeGen icons.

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
- Updated dependencies [bd20bab]
- Updated dependencies [77de7d0]
- Updated dependencies [be86b49]
- Updated dependencies [5e2a660]
- Updated dependencies [ac297da]
- Updated dependencies [f386d68]
- Updated dependencies [b7c0b8d]
- Updated dependencies [35d99bb]
- Updated dependencies [b628e28]
- Updated dependencies [44fb6a6]
- Updated dependencies [71817de]
- Updated dependencies [497b754]
- Updated dependencies [619fbbd]
- Updated dependencies [09041a8]
  - @memberjunction/core-entities@6.3.0-edge.3
  - @memberjunction/core@6.3.0-edge.3
  - @memberjunction/global@6.3.0-edge.3
  - @memberjunction/graphql-dataprovider@6.3.0-edge.3
  - @memberjunction/ng-list-management@6.3.0-edge.3
  - @memberjunction/ng-notifications@6.3.0-edge.3
  - @memberjunction/interactive-component-types@6.3.0-edge.3
  - @memberjunction/ng-react@6.3.0-edge.3
  - @memberjunction/ng-base-types@6.3.0-edge.3
  - @memberjunction/ng-code-editor@6.3.0-edge.3
  - @memberjunction/ng-entity-viewer@6.3.0-edge.3
  - @memberjunction/ng-file-storage@6.3.0-edge.3
  - @memberjunction/ng-record-changes@6.3.0-edge.3
  - @memberjunction/ng-record-clone@6.3.0-edge.3
  - @memberjunction/ng-record-tags@6.3.0-edge.3
  - @memberjunction/ng-shared-generic@6.3.0-edge.3
  - @memberjunction/ng-markdown@6.3.0-edge.3
  - @memberjunction/ng-ui-components@6.3.0-edge.3

## 6.3.0-edge.2

### Patch Changes

- 1d4a3f0: A related section shown as a join grid on a generated form now loads and can be edited. The generated filter left the parent record's key unquoted, which is a SQL syntax error for a uniqueidentifier or string key, so the grid loaded nothing; CodeGen now quotes the key when its type needs it. The form layout also hid every related section while the record was in edit mode, which is the only time a join grid accepts changes; a section holding a join grid now stays visible. The Communication Provider form, the one generated form that uses a join grid, is regenerated.
- dccf367: Redesign the Workflows Explorer app and shared flow/task-graph editors (`@memberjunction/ng-flow-editor`, `@memberjunction/ng-task-graph-editor`) around a unified token-authentic spatial studio and live X-Ray debugger, and polish the custom-form switcher in `@memberjunction/ng-base-forms`:
  - **`@memberjunction/ng-base-forms`**: Move `Open standard form` / `Back to custom view` into `<mj-form-toolbar>`'s `More` (`...`) menu across all viewports and make `<mj-entity-form-host>`'s custom-view notice strip dismissible per user and per entity via `UserInfoEngine`.
  - **`@memberjunction/ng-flow-editor`**: Replace dead CSS tokens and hardcoded light colors with semantic `--mj-*` tokens; switch `FlowLayoutService` to static ESM `@dagrejs/dagre`; synchronize port sides with `LR`/`TB` orientation; cap fit-to-screen zoom (`<= 95%`) and persist per-workflow pan/zoom viewports via `UserInfoEngine`; fix `ForEachTask`/`WhileTask` loop detection and skipped-label strikethrough; add squircle icons, multi-output ports, breakpoint gutters, live `NodeProgress` bars, expandable X-Ray telemetry slots, and `+` quick-add ports; upgrade `<mj-flow-agent-editor>` to `Canvas | Split Playbook | Playbook` with searchable pickers, clickable `{{ step.output }}` mapping pills, structured loop fields, `Human` step support, and Saga rollback configuration.
  - **`@memberjunction/ng-task-graph-editor`**: Register all 8 renderable step types; preserve ghosted untaken paths alongside forced-verdict overrides; upgrade `<mj-task-graph-debug-toolbar>` to DAG-native `Continue` / `Step Next` / `Step Wave` controls plus `X-Ray`, Blast-Radius `Impact` preview, Engine Pulse, and targeted `Step(taskID)`; add plain-English diagnostic co-pilot banners, `Tree | Before ⇄ After` payload diffs with search and Copy JSON, docked interactive replay scrubbing, and adaptive 360px embedded layout.
  - **`@memberjunction/ng-ai-test-harness`**: Add optional `initialDebugMode` support when opening the workflow test/debug harness for an agent.
  - **`@memberjunction/ng-dashboards` (`Workflows`)**: Upgrade the Workflows catalog with Blueprint mini-SVG topology cards, Ops Table toggle with 10-run spark-barcodes and `p50` latency, reconciled trigger summaries, `Needs Your Decision` person-step inbox, and direct `Run`/`Debug` actions; upgrade `CreateWorkflowComponent` with starter recipes, iterative AI refinement, live spatial preview before saving, and past-run `TaskGraphSpec` projection; host an in-app Workflow Studio (`<mj-flow-agent-editor>`, `<mj-agent-invocations>`, and recent workflow runs) with query-param round-tripping; and upgrade `WorkflowRunsResourceComponent` with a collapsible run rail, fixed `In Progress` and `Waiting on Person` filters, inline person-step approvals, zero-clipping debugger layout, and a synchronized execution waterfall.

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
- Updated dependencies [ba46ec9]
- Updated dependencies [346795c]
- Updated dependencies [6d26f4f]
- Updated dependencies [a5dbc84]
- Updated dependencies [c63e493]
- Updated dependencies [96bf010]
- Updated dependencies [b7ee801]
- Updated dependencies [193d979]
- Updated dependencies [49a5866]
- Updated dependencies [66258b1]
- Updated dependencies [375f9f1]
- Updated dependencies [6cd3f38]
- Updated dependencies [be7f58e]
- Updated dependencies [ab9f8e8]
  - @memberjunction/core-entities@6.3.0-edge.2
  - @memberjunction/core@6.3.0-edge.2
  - @memberjunction/ng-list-management@6.3.0-edge.2
  - @memberjunction/graphql-dataprovider@6.3.0-edge.2
  - @memberjunction/global@6.3.0-edge.2
  - @memberjunction/ng-ui-components@6.3.0-edge.2
  - @memberjunction/ng-markdown@6.3.0-edge.2
  - @memberjunction/ng-shared-generic@6.3.0-edge.2
  - @memberjunction/ng-entity-viewer@6.3.0-edge.2
  - @memberjunction/ng-base-types@6.3.0-edge.2
  - @memberjunction/ng-code-editor@6.3.0-edge.2
  - @memberjunction/ng-file-storage@6.3.0-edge.2
  - @memberjunction/ng-notifications@6.3.0-edge.2
  - @memberjunction/ng-react@6.3.0-edge.2
  - @memberjunction/ng-record-changes@6.3.0-edge.2
  - @memberjunction/ng-record-clone@6.3.0-edge.2
  - @memberjunction/ng-record-tags@6.3.0-edge.2
  - @memberjunction/interactive-component-types@6.3.0-edge.2

## 6.3.0-edge.1

### Patch Changes

- 484447a: Forms no longer mark a NOT NULL field as required on a new record when an AutoNumber policy assigns it during Save() (#4001). Saved records still require a value.
- dfa6a4a: Fix browser tab hang when navigating between entity records in an IS-A hierarchy (e.g. clicking the IS-A descendant badge or parent badge in the form toolbar). `ComponentCacheManager` now includes the entity discriminator in the cache key for `RecordResource` and `Records` tabs. Previously, because parent and child entities in an IS-A hierarchy share the exact same primary key (`recordId`), `ComponentCacheManager` dropped the entity discriminator and returned the detached parent component when asked for the child component. The tab container's reload check detected `existingEntity !== newEntity` and repeatedly reloaded, causing an infinite synchronous reload loop that froze the browser tab. Also adds a cycle guard to `MjFormToolbarComponent.ChildChain`.
- 44f7869: Wave 4.2a Angular idle CPU, FK record-name microtask coalescing, `AngularGraphQLDataProvider` background transport hook, and O(1) streaming markdown:
  - `@memberjunction/graphql-dataprovider`: coalesce concurrent `GetEntityRecordName` cache misses within a microtask tick into a single batched `GetEntityRecordNames` query, add framework-neutral `ExecuteInBackgroundScope` hook on `GraphQLDataProvider` around WebSocket setup/watchdogs/subscriptions/timers, and support pre-constructed or `ClassFactory`-registered provider subclasses in `SetupGraphQLClient` and `ConnectGraphQLClient`.
  - `@memberjunction/ng-shared-generic`, `@memberjunction/ng-bootstrap`, `@memberjunction/ng-workspace-initializer`, `@memberjunction/ng-realtime-widget`: add `@RegisterClass(GraphQLDataProvider)` `AngularGraphQLDataProvider` + `SetupAngularGraphQLClient` / `ConnectAngularGraphQLClient` delegating `ExecuteInBackgroundScope` to `NgZone.runOutsideAngular` so WebSocket traffic never triggers spurious Angular change-detection ticks while keeping `@memberjunction/graphql-dataprovider` 100% framework-agnostic.
  - `@memberjunction/ng-markdown`: memoize `Marked` configuration in `MarkdownService` and incrementally render only the uncommitted tail block in `MarkdownComponent` during streaming (`O(1)` per chunk instead of `O(N^2)` full-document re-parse and `innerHTML` replacement).
  - `@memberjunction/ng-base-forms`: replace unconditional 200ms `NgZone` dirty-state `setInterval` polling in `MjRecordFormContainerComponent` with event-driven `FormFieldEditCoordinator` + `BaseEntity` listeners and an edit-mode-only `runOutsideAngular` fallback; normalize UUID case comparison and sequence-guard async FK name lookups in `MjFormFieldComponent`.
  - `@memberjunction/ng-entity-viewer`: defer `RecycleBinChipComponent` deleted-record count queries via `IntersectionObserver` until the chip enters the viewport and project only `Fields: ['RecordID']` with `SkipTotalRowCount: true`.
  - `@memberjunction/ng-explorer-core`: detach `ChangeDetectorRef` for hidden/stacked tabs, off-DOM cached components, and inactive dual-region layouts while keeping active and visible side-by-side Golden Layout split-pane tabs live.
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
- Updated dependencies [7ad8b8a]
- Updated dependencies [7231715]
- Updated dependencies [1197598]
- Updated dependencies [44f7869]
- Updated dependencies [ce32cbf]
- Updated dependencies [64cc6f4]
- Updated dependencies [7747b73]
- Updated dependencies [3e9d745]
- Updated dependencies [687393c]
  - @memberjunction/core@6.3.0-edge.1
  - @memberjunction/core-entities@6.3.0-edge.1
  - @memberjunction/global@6.3.0-edge.1
  - @memberjunction/ng-markdown@6.3.0-edge.1
  - @memberjunction/interactive-component-types@6.3.0-edge.1
  - @memberjunction/graphql-dataprovider@6.3.0-edge.1
  - @memberjunction/ng-list-management@6.3.0-edge.1
  - @memberjunction/ng-code-editor@6.3.0-edge.1
  - @memberjunction/ng-file-storage@6.3.0-edge.1
  - @memberjunction/ng-entity-viewer@6.3.0-edge.1
  - @memberjunction/ng-shared-generic@6.3.0-edge.1
  - @memberjunction/ng-base-types@6.3.0-edge.1
  - @memberjunction/ng-notifications@6.3.0-edge.1
  - @memberjunction/ng-react@6.3.0-edge.1
  - @memberjunction/ng-record-changes@6.3.0-edge.1
  - @memberjunction/ng-record-clone@6.3.0-edge.1
  - @memberjunction/ng-record-tags@6.3.0-edge.1
  - @memberjunction/ng-ui-components@6.3.0-edge.1

## 6.3.0-edge.0

### Minor Changes

- 18bb8fa: Add Work Bus & Software Factory MJ Core layers: generalized always-on agent policies, inter-agent requests, and coalesced workstream wake scheduling (`TriggerWakeForWorkstream` + `Trigger Agent Wake`), action-level RLS/FLS enforcement, declarative `SubtypeSelector` extensions (`AutoEnsureOnSave`, `OnSubtypeChange: 'Refuse' | 'Replace'`, `Driver`, `UIDriver`, `FoldIntoForm`, `EntitySubtypeDriverBase`, `<mj-folded-subtype-section>`), `MJ: Conversation Types`, `MJ: Comments` (IS-A `Conversation`), `MJ: Comment Types`, and `MJ: Field Suggestions` (IS-A `Comment`) with server-side accept/reject/supersede drivers, `PostSave` hooks, RLS/FLS anchored-view filtering, and generated-form Notes & Suggestions UI.

### Patch Changes

- 0d484c2: CodeGen base views: display-label joins (related-entity name fields) and the embedded-record geo join are always `LEFT OUTER JOIN`, regardless of the foreign key's nullability, so an unmatched related row yields a NULL label instead of removing the row from the view (#4533). IS-A parent joins stay `INNER`. Ships a migration that regenerates the affected core base views. The display-name fields those joins feed are now typed `string | null` in the generated entity classes, and the call sites that read them handle the null.
- 1b282a0: Custom entity forms fit a 375px phone: tab strips give way to the section picker instead of spilling past the edge, hero action rows (Run / Refresh / Export / Re-run) drop under the title, the title block stacks over the Run button on Actions, AI Prompts and Templates, metadata rows on Queries wrap, and the Entities header wraps its stat tiles two per row. The phone rules sit under the existing 768px breakpoint; the few changes that also reach desktop are the Actions test harness dialog, the form toolbar's confirm dialogs, dialog initial focus, the Skip Action Log switch and the Prompt Run status chip's tokens. The hero header panels (Users, Companies, Employees, Conversations, AI Agent Categories) let a long title wrap instead of scrolling the panel column sideways, and the records region fills the full height on phones now that its layout runs headerless. `@memberjunction/ng-ui-components` gains `mj-section-picker`, the phone replacement for a section rail or tab strip: one button naming the current section that opens a searchable Sections bottom sheet. On phones the container-form heroes (Actions, AI Prompts, Templates, Queries, AI Agents, AI Agent Sessions, Action Execution Logs, AI Prompt Runs) collapse to the icon, name, status and primary action, with everything else behind one tappable summary line; the Queries hero takes the same card surface as the others. The forms built from stacked accordions (AI Prompt Runs, AI Prompts, Actions, Templates, Queries, Action Execution Logs) show one section at a time behind the section picker, with nested accordions rendered as plain headed blocks, so content sits on the page gutter instead of several paddings in. AI Prompts' Models and Execution History become cards, and AI Agents' tab nav becomes the picker. `@memberjunction/ng-ui-components` gains `mj-accordion-sections` and a flat mode on `mj-accordion-panel`; opening a section emits `ExpandedChange(true)`, so panels that load on first expand still load. `@memberjunction/ng-base-forms` drops the layout row's desktop gap on phones. On phones `mj-dialog` picks its presentation from `Size` and `Role`: alert dialogs (the confirm service) and `sm` / `auto` dialogs open as a bottom sheet with full-width 44px actions, larger and `Width`-set dialogs go full-screen on `100dvh` with pinned title and actions and safe-area padding; the close button is 44px. The form toolbar's Discard and Delete confirmations move from hand-built markup to the shared `mj-confirm-dialog` (same wording; a dirty record with no named field changed now reads "You have unsaved changes" instead of "0 unsaved changes"), so they get the phone sheet too. The Templates form's Test Template dialog shows each parameter as a card on phones instead of a table that clipped its last column. `mj-window` gets the same phone full-screen treatment (100dvh, safe-area insets, 44px close, its inline drag position no longer leaking onto phones), and the Actions test harness moves from hand-built markup onto `mj-dialog` with Execute Action, Reset and Clear Results as footer buttons (the harness gains `ShowActionButtons` and `StateChange` so a host can render its actions). On phones a flat accordion builds its lazy body only when its section is picked, the harness window drops its minimize and maximize buttons, and AI Agent Runs and Entities follow the breakpoint when the window is resized. Both section pickers report `aria-expanded` and order a sheet row's indicators the way the button does; the base-forms picker also names the active section's unsaved changes, errors and warnings in its accessible name (`mj-section-picker` supports the same through `DirtyCount`, `ErrorCount` and `WarningCount`, which no form feeds yet); the Prompt Run status chip uses the `--mj-status-*` tokens. The Actions test harness now mounts only while its dialog is open, so it no longer loads on every Action form or reopens showing the last run; on phones it drops its own padding and the heading that repeated the dialog title (`ShowTitle`), and Skip Action Log is the shared `mj-switch`, reachable by keyboard. `mj-dialog` opens on the first field the browser can actually focus, skipping hidden and `inert` ones. `@memberjunction/ng-ui-components` exports `IsPhoneViewport` / `WatchPhoneViewport`, and the AI test harness uses them to show one pane at a time on phones: the chat, or the settings sidebar at full width, with its header wrapping and 44px buttons. A danger `mj-confirm-dialog` (including `MJConfirmService.ConfirmDelete`) now opens with focus on Cancel instead of the destructive button, so an Enter pressed as it opens does not delete or discard. In the Sections sheet, Enter in the search box opens the first match (highlighted while a search is typed) and never reaches a surrounding `<form>`, where it used to click the form's first button, such as Run or Regenerate; a pick or a dismissal always empties the search box, even when Enter lands before the typed text has rendered. The Queries phone hero's Refresh metadata button takes the card surface's text colors, AI Prompt Runs keeps its 16px gap between panels on desktop, the AI Agent Runs header wraps on phones so Refresh stays on screen, and `ng-core-entity-forms` uses the phone breakpoint helper from `ng-ui-components` instead of its own copy.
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
- Updated dependencies [a0079ce]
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
  - @memberjunction/ng-file-storage@6.3.0-edge.0
  - @memberjunction/ng-record-tags@6.3.0-edge.0
  - @memberjunction/global@6.3.0-edge.0
  - @memberjunction/ng-react@6.3.0-edge.0
  - @memberjunction/ng-ui-components@6.3.0-edge.0
  - @memberjunction/graphql-dataprovider@6.3.0-edge.0
  - @memberjunction/ng-entity-viewer@6.3.0-edge.0
  - @memberjunction/ng-notifications@6.3.0-edge.0
  - @memberjunction/ng-list-management@6.3.0-edge.0
  - @memberjunction/ng-base-types@6.3.0-edge.0
  - @memberjunction/ng-code-editor@6.3.0-edge.0
  - @memberjunction/ng-record-changes@6.3.0-edge.0
  - @memberjunction/ng-record-clone@6.3.0-edge.0
  - @memberjunction/ng-shared-generic@6.3.0-edge.0
  - @memberjunction/interactive-component-types@6.3.0-edge.0
  - @memberjunction/ng-markdown@6.3.0-edge.0

## 6.2.0

### Minor Changes

- 9cb815b: Add Anchored Conversations and Record Commenting across the database schema (`AnchorType`, `AnchorKey`, `AnchorMetadata` with `IConversationAnchorMetadata`, `IsResolved`, `ResolvedByUserID`, `ResolvedAt`), `ConversationEngine`, server-side RLS + FLS read enforcement (`AnchoredConversationPostRunViewHook` on `MJ: Conversations` and `MJ: Conversation Details`), two-stage write-time FLS restricted-field classification via `AIPromptRunner` (`Anchored Comment Restricted Field Classifier`) without value-matching refusal oracles or restricted `quotedValue` snapshots, FLS/RLS-aware `@mention` notifications, entity-level commenting configuration (`MJ: Entities.Configuration.Comments.Enabled` and `RequiredPermission` — enabled by default and configurable per entity via `Configuration.Comments.Enabled: false`), record-bound "Ask AI" overlay conversations (`LinkedEntityID` + `LinkedRecordID`), and `@memberjunction/ng-base-forms` (`<mj-record-comments>` with `MJ_CommentsPanel_Width` user preference persistence, field/section/group comment badges, `FormSectionIndicators` rollup, and click-to-navigate anchor scrolling).
- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.
- 683f652: feat(ng-base-forms): foreign-key lookups get a class-factory seam, the platform search API, metadata scoping, prefix ranking and recent picks.

  The stock FK field ran one `LIKE '%q%'` on the name column, twenty rows, no ordering, and nothing an app could override — so on a large related entity a user typing three letters got twenty arbitrary records containing them, and `%` or `_` typed into the field acted as live wildcards.

  Rows now come from an `FKLookupStrategy` resolved through the class factory by `<HostEntity>.<Field>`, then `<RelatedEntity>`, then MJ's own default. The default searches the column the user chose with an escaped `LIKE`, prefix matches first (or ranks through `SearchEntity` and hydrates by ID when a field opts into `SearchMode: 'hybrid'`), orders the browse list by the name field, applies the new `EntityField.RelatedEntityFilter` / `RelatedEntityOrderBy` metadata plus `[FKExtraFilter]` / `[FKOrderBy]` inputs — on the engine-cached path too — and leads with the user's last picks for that field, scoped the same way. A strategy can group its rows, give each a second line and chips, veto a pick with the full row it returned, and prefill the create form.

  `@memberjunction/server` is listed because its generated GraphQL schema gains the two columns; the shared `fixed` group would bump it regardless, but the release notes should name it.

  Minor rather than patch: this ships a migration adding two `EntityField` columns.

- ce758af: Feature Pipelines: keyed, versioned Feature Values and honest runs (migration `V202610201100__v6.2.x__Feature_Value_Key_And_Versions.sql`).
  - Feature Values upsert on a key (record, feature, pipeline version, prompt version, primary model, parameters, input); a value a person entered (`Source='Human'`) is never overwritten unless the run sets `overwriteHumanValues`. Child write-back can `reconcile` rows on a key.
  - `MJ: Feature Pipeline Versions` registers each pipeline pin; a gated pipeline runs only under a version whose golden-set result meets its threshold. The `Steward Feature Pipeline Version` Action (`StewardFeaturePipelineVersionAction`) and `Feature Pipeline Version Steward` Record Process (`WorkType='Action'`, scheduled via `RecordProcessScheduledJobDriver`) evaluate and backfill changed versions; golden sets carry a label-quality record, `Required` and `ExpectAbstain` cases.
  - New `@memberjunction/feature-pipelines-engine` package houses server-side Feature Pipeline execution (`InferProcessor`, `BaseFeaturePipelineDriver`, `LLMFeaturePipelineDriver`, `DecisionFeaturePipelineDriver`, `FeaturePipelineEscalation`, `FeaturePipelineHumanValueGuard`, `FeaturePipelineErrors`), golden-set testing (`FeaturePipelineGoldenSetDriver`, `golden-set-scoring`, `golden-label-quality`), and version stewardship (`FeaturePipelineVersionSteward`, `StewardFeaturePipelineVersionAction`, `RegisterInferRecordProcessor`), keeping `@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`, `@memberjunction/scheduling-engine`, and `@memberjunction/testing-engine` free of Feature Pipeline dependencies.
  - Outputs are checked against `lookup` constraints (per item with `ItemRef`); an output below its `MinConfidence` is withheld (`OnLowConfidence: 'null'`); `Context.RecordAsUserMessage` sends the record as a JSON user turn.
  - Dry runs write nothing, preview only what the real write would change, cap at 25 records and report `WouldRefuse`; a Feature Pipeline run with a failed record ends `Failed` with a `FeaturePipelineRunResult` summary; the breaker counts attempted records.
  - An output may omit its write target (builder target mode `Feature value only (no write-back)`): the answer is stored in `MJ: Feature Values` only, typed by its constraint (`numeric`/`money`, `boolean`, `date`), and no entity field is written. The Bulk Operations dry-run dialog shows each as a `<Feature> (feature value)` row with the previous and proposed value, and loads only the non-skipped details so a large scope counts every changed record.
  - A Feature Values panel on every record form shows the latest answer per pipeline and feature (Source, Confidence, version, Computed, Reasoning) and expands to its history; a latest answer that withheld its value reads "no value". `@memberjunction/ng-base-forms` re-resolves the form chrome when a panel mounts after first render, so a late panel gets its left-nav entry.
  - The Version Steward beats on a timer while its backfill runs, defers a backfill while a run is Running, marks only a clean run as backfilled, and ignores a Running Process Run not checkpointed for 30 minutes. A Feature Value insert that loses the race on its key to an equal value is `Unchanged`.
  - Bedrock sends a configured temperature of 0 as 0 (F-FP-13).
  - `AIPromptParams.templateAutoescape` (set by the Feature Pipeline drivers) renders a prompt template without HTML escaping; a Feature Pipeline run reads its prompt's template from the database at run start, so a template edit takes effect on the next run.
  - API moves & PascalCase standardization: `WriteBackResult`, `TagWriteBackPreview`, `FieldRulesResultPayload`, and `MetadataProviderCapabilities` live in `@memberjunction/record-set-processor-base`; `FeaturePipelineRunResults` lives in `@memberjunction/feature-pipelines`; `RunRecordProcessOptions`, `RecordProcessorContext`, `RecordSetProcessOptions`, `ProcessRunSummary`, and `WriteBackValuePreview` use `PascalCase` properties across `@memberjunction/record-set-processor-base` and `@memberjunction/record-set-processor`.

- 7e57b48: Introduce `@memberjunction/ng-record-clone`: an embeddable clone wizard (`mj-record-clone-panel`) and a slide-in wrapper (`mj-record-clone-slide-in`) built on the generic `mj-slide-panel`, plus the plan tree, values, review, progress, result and lineage-chip building blocks.
  The `ng-base-forms` record toolbar gains a built-in Clone action, enabled by `FormToolbarConfig.ShowCloneButton` and shown only for entities whose clone configuration is enabled, with `BeforeClone` and `CloneCompleted` outputs.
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

- 4d647e6: Add Rubrics, a core way to score any record against a published set of weighted criteria.

  What ships:
  - Schema for rubrics, versions, criteria, scales, anchors, bands, evaluations, and score rows, plus layered consensus views. Published versions are frozen. Raw writes to a frozen row throw 51101–51110. A draft version delete is an `INSTEAD OF DELETE` trigger. `MJ: Test Rubrics` is deprecated in metadata.
  - `RubricScoring` and `RubricVersionDiff` in `@memberjunction/rubrics-base`. The outcome ladder is Incomplete, NotApplicableFailure, GateFailed, Passed or BelowThreshold, then Scored. The publish base is the highest Published or Retired version.
  - `@memberjunction/rubrics`: LLM, agent, deterministic, and human evaluators. Actions are Evaluate Record Against Rubric, Get Rubric, Get Rubric Subject, Get Rubric Consensus, Create Rubric Draft, and Submit Human Rubric. Create Rubric Draft and the architect import do not publish. The evaluation agent does not call Get Rubric Consensus.
  - Presentational widgets in `@memberjunction/ng-rubrics`, Explorer forms, and a Rubrics application. The agent form has a Rubrics tab.
  - Six guide-example rubrics stay Draft. Seven agent rubrics publish at 1.0.0 and bind to their agents. Marketing Agent is not bound. Shipped self-check links and the sampling job stay Disabled. A test that already has an `llm-judge` oracle keeps it.
  - Testing: rubric resolution, a `rubric` oracle, judge calibration, per-criterion spread on `--flaky-check`, `mj rubric`, and `mj test promote-criteria`. `Test.RubricID` and `TestSuite.RubricID` select a rubric. `TestSuiteRun.Score` is stored.
  - The deterministic integration bundle is IT98 at sequence 49.

  `GeneratePluralName` keeps the head of a name verbatim and pluralizes only the tail, preserving that tail's case. A linear scan finds the tail, so `user_profile` and `userProfile` no longer produce the same view name, a leading character such as Ä stays on the head, and `Contact Person` pluralizes to `Contact People`. The base view for a criterion is `vwRubricCriteria`.

- 60bd774: Form contributions can be metadata rows, not only compiled panels, and users can place, share, hide and remove them from the form itself.

  **Contributions from metadata.** A `MJ: Entity Form Contributions` row (migration `V202610051244__v6.2.x__Entity_Form_Contributions`) mounts a `MJ: Components` row (`Type='Widget'`, spec `componentRole: 'form-panel'`) on an entity's form. It carries the same registration bag as `@RegisterClassEx` plus `Presentation`, `Title`, `Icon`, `Configuration`, `Precedence` and User/Role/Global scope. `CollectFormContributionRegistrations` merges rows with class registrations, and the form collapses the list once per resolve (`ResolveFormContributionWinners`): one winner per `ContributionKey`, the higher rank wins, a compiled panel wins a tie against any row, and between rows `User` beats `Role` beats `Global` (`FormContributionOutranks`). `CollectFormPanelRegistrations` stays as a deprecated wrapper that returns compiled registrations only. Wildcard (`'*'`) registrations take part on every form, but their place claims are ignored: one that claims a grid, a section or a tab replaces nothing, and one that names a section to draw in draws at its slot. `InteractiveFormsEngine` caches the rows and the full custom forms (in the browser, the shared ones and the signed-in user's own) and fetches each panel component by ID once (`GetComponentByID`); `InteractiveFormPanelComponent` renders them, and a panel can change only the fields it claims, in edit mode. On the 11 identity, permission and form-metadata entities in `RESTRICTED_FORM_ENTITIES`, only `User` rows and full custom forms render.

  **One rule set, shared by the browser and the server.** The contribution key is derived once (`ResolveContributionWriteKey` in `@memberjunction/interactive-component-types/forms`). `@memberjunction/core-entities` `custom/FormScope/` holds the spec-to-row mapper (`ApplyContributionSpecToRow`), the claim validator (`ContributionClaimRefusal`), the scope rules (`FormScopeWriteRefusal`, which normalizes Scope and fails closed, `ComponentWriteRefusal`, `FormRowComponentRefusal`, `ComponentNameCollisionRefusal`, `IsCallersOwnComponent`, `IsCanonicalFormScope`, `ContributionScopeRank`, `FormContributionOutranks`, `IsSelectableFormOverride`, `FormScopeAllowedOnEntity`, `UserCanManageFormDefaults`), the hide-setting key helpers, and the retire rule (`ActiveContributionSiblings`, which compares keys ignoring case as the SQL Server unique index does).

  **What a panel can stand in for.** One claim per row, enforced by the database: a related grid, one or several field sections (`ReplacesSectionKey`, `ReplacesSectionKeys`), a group of fields (`ReplacesFieldNames`, rendered once inside that section), or a place inside a section (`InSectionKey` + `SectionPosition`). A compiled panel renders at the slot it registered for, and a panel standing in for something takes its place. The `top-area` slot is accepted by the CHECK constraint but no form emits it, so the placement dialog does not offer it.

  **Authoring.** New actions `Create Form Contribution`, `Modify Form Contribution`, `Activate Form Contribution Version`, `Get Form Contributions For Entity` and `Get Form Composition For Entity`. The write actions, and the existing Modify / Activate / Revert Interactive Form actions, change only the caller's own `User` rows; a `Role` or `Global` row returns `FORBIDDEN` for every caller. A spec with more than one claim returns `INVALID_CLAIM` before any write. The contribution actions write the Component and the row in one transaction, and so do the Modify and Activate Interactive Form paths for a full form's Component and override; Create and Revert Interactive Form do not. Modify and Activate Interactive Form set the prior version aside after that transaction, and Activate returns `PERSIST_FAILED`, with the new form already Active, when it cannot. Activating a target that is already Active also sets aside the caller's other Active personal forms for that entity. `Modify Form Contribution` accepts an optional `Precedence`. `Get Form Composition For Entity` answers for the form the user sees as far as metadata can tell (hidden panels, restricted entities, the same collapse; no compiled panels, and no rows while the kill switch is off) and returns `QUERY_FAILED` when a query fails. The artifact viewer previews a form-panel spec and offers **Add to my form**, which opens a placement dialog: the entity's real form, read-only and scaled, with the panel drawn where it will go, the positions the form actually has, order within a position, what it replaces, and draft or active. The dialog starts from the claims the panel proposes that it offers on the open form, and on a full custom form the panel starts as a draft. New `mj-icon-picker` (`@memberjunction/ng-ui-components`) chooses a Font Awesome solid or regular icon by looking at it.

  **Managing a form.** A "Manage this form" drawer lists the form choice and every panel; Escape closes it and focus stays inside it. Any user can hide a panel shared with them and remove their own. Hide and Show change the open form at once: its slot-mounted panels remount, and a stock grid comes back when the panel that took it over is hidden. Publishing a panel or a full custom form to a role or everyone needs the new `Manage Form Defaults` authorization (Developer and Integration; owners count). `MJEntityFormContributionEntityServer` and `MJEntityFormOverrideEntityServer` enforce it on every save, replayed save and delete. Turning a panel on, or publishing it, retires the Active sibling for the same audience and key in the same transaction and sets the panel component's status. The stock UI role can create and update `MJ: Components` (not delete), so any user can create or change their own panel through the actions and turn it on, off or to a draft in the drawer. Without `Manage Form Defaults` the server requires the component to be the caller's own (`IsCallersOwnComponent`): used only by their own personal rows, or used by no row and created by them, as its Internal `Create` record in `MJ: Record Changes` shows. That applies to any update or delete of the component, whatever columns it changes (`MJComponentEntityServer`, `ComponentWriteRefusal`), to a contribution or override row created or re-pointed at it (`FormRowComponentRefusal`), and to reusing its name (`ComponentNameCollisionRefusal`, names compared trimmed and lower-cased, in any namespace, and sent as a Unicode literal on SQL Server); a form can also load a component by name, so a component no row uses still matters. With the grant, a delete or a change to a component's specification, status, name, namespace or type, and pointing a row at it, are refused only when another user's personal row uses the component. The reads run as the caller in one batch, the changed columns come from the stored row, and a failed read refuses the write. Publishing a draft, an off panel or a set-aside form turns it on, and the chooser says so. A set-aside (`Inactive`) shared form is retracted; a set-aside personal form stays in its owner's picker. The placement preview never saves form state.

  **Form context.** The record container publishes its full composition snapshot to `FormCompositionRegistry` (`@memberjunction/ng-base-forms`), where the apply path reads it. Agents get a compact `FormAgentContext` in `AdditionalContext.Form` (entity, record key, form choice, and each section's key, title, variant, hidden flag and holding contribution), published by the record tab while it is the tab on screen. `RecordPrimaryKey` is a `CompositeKey.ToURLSegment()` string, or null for an unsaved record. The `SkipFormContext` mirror in `@askskip/types` must follow this shape.

  **Kill switch.** On a Node host, `MJ_FORMS_METADATA_CONTRIBUTIONS=false` makes the engine on that process load no row. In Explorer, the `MJ: Instance Configurations` key `Forms.MetadataContributions.Enabled` set to `false` turns rows off on every form; the shell applies it after `InstanceConfigEngine.Config()` and before any form opens, it can only turn the source off, and the source stays on when Instance Config fails to load. `Get Form Contributions For Entity` and `Get Form Composition For Entity` list no row when either setting is off and report `MetadataContributionsEnabled`. The write actions still write rows. The seed row reaches a database through `mj sync push`.

  **Section counts and empty sections.** A saved record fetches every related-section count and the tag, attachment and version badges in one `RunViews` call; an all-`count_only` batch runs as one `UNION ALL` statement in `GenericDatabaseProvider`, with each view's security path intact. New `whenEmpty` (`'show'` default | `'hide'` | `'more'`) and `showCount` on `EntityRelationship.Configuration.UI` and on contributions, with entity defaults `UI.Form.RelatedWhenEmpty` and `UI.Form.ShowRelatedCounts`.

  **Fixes.** Eleven compiled panel registrations named their entity without the `MJ: ` prefix: the five overview cards and the realtime panel mounted only through the slot host's loose name match, which the rail did not apply, and the five header panels also used `slot: 'header'`, which is not a `FormPanelSlot`, so they never rendered. All eleven now use `MJ: ` names and the slot host matches names exactly, so the hero headers render above the overview cards on `MJ: Users`, `MJ: Companies`, `MJ: Employees`, `MJ: Conversations` and `MJ: AI Agent Categories`. The overview cards query `MJ: ` entity names (four of them queried unprefixed names and showed empty states), the overview cards and the realtime panel show a load error instead of an empty state when a query fails, and conversation turn pills and counts use the stored `User`/`AI` roles. CodeGen no longer corrupts generated validators that contain escapes, and a table-level validator's metadata guard includes the validator's `Name`.

  **Behaviour changes to know about.** `BaseFormPanel.Validate()` now runs on Save (through `BaseFormComponent.ValidateAsync()`) and may return a Promise. A React panel whose `Validate` throws does not block the save and shows the failure in the panel, as it does an error from `<mj-react-component>`; a field edit from a panel that the record refuses is logged and dropped. After upgrade, editing or deleting an existing `Role` or `Global` full custom form needs `Manage Form Defaults`, and an `mj sync push` of `Global` rows needs a sync user who holds it or is an Owner. The UI role gains Create and Update on `MJ: Components`. Without `Manage Form Defaults`, whatever role grants component rights, a caller can change or delete a component, on any column, only when it is their own (used only by their own personal rows, or used by none and created by them), and two such users cannot give components the same name. With the grant, a delete or a change to one of the five guarded columns (specification, status, name, namespace or type) is refused only when another user's personal row uses the component, and a change to any other column passes. `MJRecordChangeEntityServer` refuses a caller creating a record change whose `Source` is `Internal` and `Type` is `Create` through the API; other record changes, such as version-label snapshots, are unchanged. `mj sync push` runs as the `System` user, which must hold the Developer role and so holds the grant by default; a sync user that is neither an Owner nor a holder of the grant can push changes only to components of its own. Every `mj-form-field` carries `data-field-name` and `data-field-label`. Collapsible-panel move up/down follows the visual order. New user setting `mj.formPanels.hidden.<entity>`; the existing `mj.formVariant.<entity>` is also read by `Get Form Composition For Entity`. `ng-conversations` gains a type-only dependency on `ng-base-forms`. `Get Active Form For Entity` applies the restricted-entity rule, so a Role or Global form on one of those entities is neither active nor listed. A `form-panel` spec must set `entityName`; the artifact viewer no longer falls back to `dataRequirements` for a panel.

  **PostgreSQL.** `UQ_EntityFormContribution_Key` and `UQ_EntityFormContribution_RelatedClaim` include nullable columns (`UserID`, `RoleID`, `RelatedJoinField`). SQL Server treats NULLs as equal in a unique index; PostgreSQL does not, so the converted indexes need `NULLS NOT DISTINCT` (PostgreSQL 15+) or a `COALESCE` expression index to refuse the same duplicates. PostgreSQL also compares the key case-sensitively, so there the case-insensitive retire rule is stricter than the index.

  **Deploy order:** deploy the server code before pushing the metadata. The UI role's grants ship as metadata only: write access to `MJ: Entity Form Contributions` and `MJ: Entity Form Overrides`, and Create and Update on `MJ: Components`. Only the new server subclasses keep that access to the user's own rows and components, so the component guard must be live before the UI role gains Update: apply the release build's consolidated metadata-sync migration together with the server deploy, never before it. A development database that already ran an earlier copy of the migration needs a Flyway repair or a rebuild.

### Patch Changes

- 1dc0681: A form contribution that declares an L1 `inclusion` is no longer pinned into the Details tab by its slot. The `before-fields` / `after-fields` slot still files a contribution into Details when it says nothing more specific, but a contribution registered `inclusion: 'Primary'` (e.g. an Overview at `before-fields`) now leads the left-nav rail as its own item again instead of vanishing inside Details.
- e1fd4c1: fix: a date-only column renders as its stored calendar day in grids, cards, the record detail panel, aggregates, the aggregate panel, the view-config preview, the IS-A related card and the FK dropdown, not the previous day

  A SQL `date` column arrives as UTC midnight, and every display path except the form field (fixed in #4177) formatted it in the reader's local zone, so a stored 2026-11-20 read as Nov 19 for everyone west of Greenwich and 2026-01-01 read as the previous year. The form and the list disagreed on the same row. `@memberjunction/core` now exports `IsDateOnlySQLType` and `FormatDateOnly`, its own `FormatValue` uses them for `date` types, and the grid, cards, detail panel, entity card and view-config preview branch on the field's declared SQL type. A `datetime` or `datetimeoffset` column is an instant and keeps local rendering with its time. `ng-entity-viewer` also exports `AggregateFieldName` and `AggregateField`, which read the column out of a single-field aggregate such as `MIN(IntakeDate)`, and the aggregate panel gains an optional `Entity` input: with it bound, a date aggregate renders as its day instead of the raw ISO string the wire carries, while a `COUNT` over a date column still renders as the count. A timestamp aggregate that arrives as that ISO string now renders in local time in grid cards rather than as the wire text. In `ng-base-forms`, the IS-A related card and the FK dropdown cells branch on the column's SQL type the same way. Closes MJ#4210.

- 5ee02db: Record forms now flag likely duplicates while a person enters a new record, for entities whose entity document has LLM reasoning enabled and uses the `Decision` or `DecisionThenPrompt` reasoning mode. The check only flags: it never blocks a save or merges, and it shows nothing if it misses its time budget. The server bounds each check with its own budget and stops it there, a form keeps at most one check in flight, and an API key needs both the `view:run` and `prompt:execute` scopes to run one. A user who cannot read the entity is never checked.
- 5d83ba4: Explorer: a record shown in a custom form can now be opened in the standard (CodeGen) form, and an entity view can create a record directly in the standard form (MJ#4755).
  - `<mj-entity-form-host>` shows a slim "Open standard form" / "Back to custom view" strip whenever a custom class form or an interactive override hides the generated form. New `FormMode` input, `FormModeChange` output, `ShowFormModeSwitch` opt-out. Refuses to switch a saved record that has unsaved changes, or a form in edit mode that holds pending related-record changes (for example a removed action on the AI Agent form); a new, unsaved record switches and keeps the values already entered.
  - `FormResolverService.ResolveStandardForm()` + `HasStandardFormAlternative()`; `FormResolution` carries `standard`.
  - Explorer: `NavigationOptions.formMode: 'standard'` and the `?form=standard` record deep link. The mode is the record tab's `form` query param, which round-trips through the URL, back/forward and tab re-focus, including switches made with the in-form strip (applied to an already-open tab too, through the host's unsaved-work guard). Entity views offer "New in standard form" when a custom form exists and the user can create.
  - Fix (`ng-shared`): the tab identity guard no longer drops query-param writes (`UpdateQueryParams`) from a resource whose tab does not persist a driver class, and it compares record ids case-insensitively. Record tabs are the visible case: their query-param writes were always dropped before.
  - Fix (`ng-shared`): opening a record that is already open from a URL (bare id) now focuses that tab instead of opening a second tab for the same record. Record-tab dedup matches ids the same way `RecordTabShowsRecord` does (`Field|value` and case insensitive).
  - Fix (`ng-base-forms`): when `<mj-entity-form-host>` reloads while an earlier load is still in flight (a form switch, an input change, or destroy), only the newest load mounts. A superseded load no longer mounts a second form, registers a second save handler (which emitted `Saved` twice per save), shows its failure over the newer form, ends the newer load's loading state, or mounts after the host is destroyed.

- cb205de: Forms detach their transaction group from every record once it is submitted, so deleting or saving one of those records later in the same session is no longer queued into a completed group and silently dropped (e.g. deleting a Template content version that was just saved). `BaseEntity.TransactionGroup` accepts `null`. The Template Editor tracks its contents load state, so a failed or overtaken load is never shown as "no content" (#4754).
- 0c634ba: Fix Explorer console errors: grant UI role create/update permissions on MJ: User Record Logs and guard RecentAccessService.LogAccess, emit Conversations$ synchronously on optimistic SaveConversation updates and run change detection on conversation rename/creation callbacks to prevent NG0100, fall back to user-settings persistence in EntityViewerComponent when UserCanEdit is false on a loaded UserView, and hide/omit Deprecated and Disabled entity fields in MjFormFieldComponent and AngularClientGeneratorBase.
- 4583741: A foreign-key dropdown whose search fails or never answers now shows an error with Retry, instead of "No matches" or an endless "Searching…".
  - **Timeout.** A lookup that has not answered after `FKSearchTimeoutMs` (new `mj-form-field` input, default 20 s; zero or less waits indefinitely) shows "The search took too long." The request is not cancelled; a late answer is dropped.
  - **Failure is not "No matches".** `DefaultFKLookupStrategy` now throws `FKLookupFailedError` when its view fails, where it used to return no rows. The field shows "The search failed." with Retry. A registered strategy that throws still falls back to MJ's own rows; the error row appears only when that fallback fails too or the lookup timed out.
  - **Retry** re-runs the same query and keeps focus in the input.
  - New exports: `FKLookupFailedError`, `FKSearchTimeoutError`, `WithFKSearchTimeout`. A strategy should throw rather than return no rows when its query fails.

- 62e9e2d: Foreign-key picker: a dismissed panel stays dismissed, and a press anywhere off the field closes it.

  Escape and leaving the field closed the panel, but a lookup still in flight reopened it when its rows arrived, and a keystroke's debounced search fired after blur. On a related entity large enough to be looked up from the database — a person picker on an order, say — any lookup slower than the 200 ms blur grace period reopened the list with nothing focused. Nothing could then close it: Escape is heard only by the focused input, blur had already run, and there was no outside-press handling. Picking a row or scrolling the page was the only way out, and clearing the field started the same lookup again.
  - Every dismiss retires the lookup sequence and cancels the debounce, so nothing started before it can reopen the panel. This also covers a row picked while a lookup was still loading.
  - While a dropdown is open, a mouse press anywhere outside the field and its body-portaled panel closes it, whether or not the input has focus.
  - A blur whose grace period is interrupted by a refocus, or by clearing the value, no longer closes the panel that just opened.
  - Escape that closes the panel is consumed, so it no longer also closes a dialog, slide panel or window hosting the form. With no panel open the key is left alone.
  - Destroying the field or rebinding it to another record also retires in-flight work: late rows no longer reopen the panel, re-arm document listeners with no owner, or land on the next record. The body portal likewise skips a field that was destroyed or dismissed before it ran, which used to leave an orphaned panel in the page.

- 914e6ff: Field-level security close-out: a denied value never reaches anyone the rule does not entitle.

  The rule is no longer "API output is the perimeter". A denied value may sit in server memory, but must never reach a principal the rule does not entitle: an API caller, an LLM's context, a message recipient, or a reader of a stored artifact such as an embedding, tag or log. See the rewritten `guides/FIELD_LEVEL_SECURITY_GUIDE.md`, including its new §6 developer checklist, the `.claude/rules/field-security.md` rule and the `mj-field-security` skill.

  **An entity object never holds a value its user is denied.** Every hydration path (`Load`, `LoadFromData`, `Hydrate`, RunView `entity_object`, the IS-A parent merge, `SaveEntityGraph` results and the re-read after `Save()`) leaves a restricted user's denied fields `NotLoaded`. So does `NewRecord()`: a new record holds no default for a field its user may not read, so a browser graph create or a new related row no longer sends one. Setting `ContextCurrentUser` on an object that already holds a record narrows it (and its IS-A parent, embedded records and the children of its loaded related-record collections) to the new user; nothing is widened. A read-only cache collection is deliberately not narrowed: its children are the engine's shared objects, which keep engine width and are never serialized to a client. `LoadFromData` given an entity object reads that object's own `GetAll()`, and `CopyFrom` skips the fields its user may not read instead of stopping at the first one. `GetAll()`, `To()`, `GetDataObject(JSON)`, `Fields[].Value` and `JSON.stringify(entity)` are therefore correct without changes. System-user and unrestricted objects keep the zero-copy fast path; shared cache rows are never modified. New: `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` (the one output projection every transport uses), `AssertClientInputWritableForUser`, and `BaseEntity.IsFieldReadableByActiveUser`.

  **Work on behalf of a user runs as that user.**
  - Entity communication previews and sends read recipients and related data as the sender (previously the system user, which bypassed row-level security, entity permissions and field security). A merge field the sender cannot read renders empty.
  - Templates render with the user of each render instead of the first caller's. Callers must pass that user as `ContextUser` (the Entity Document parser, vector sync and duplicate detection now do). A render with no user still runs, but an extension that needs a user (an `{% AIPrompt %}` tag) fails it with an error instead of hanging or falling back to whichever caller first configured the engine. A template error after an `{% AIPrompt %}` tag now fails the render instead of leaving it waiting forever, and a non-string `AIModel` parameter fails it with a clear message.
  - Entity actions load their record as the caller; `execute-agent` and the agent context injector project engine-cached notes and examples for the run's user.
  - A2A builds each task's entity and agent handlers as the authenticated caller, refuses to run with no resolvable user (or a caller whose cached user record is inactive) instead of picking the first cached user, and keeps each task private to its caller.
  - New `UserScopedCacheKey` (`@memberjunction/global`). The agent data-source cache, the Entity Document placeholder cache and the IS-A subtype lookup cache key on the user, so one user's rows are never served to another. The Entity Document placeholder cache is bounded at 10,000 entries, evicted least-recently-used, since its key changes with every record edit. The in-memory vector index is cached per permission class (entity read, effective row filter, denied vector columns), bounded and evicted least-recently-used, and a save reaches a row-filtered class only if that class can read the row.

  **Every transport projects its output and gates its input:** GraphQL CRUD (including the row `DeleteRecord` returns), transaction groups (including the update delta), `SaveEntityGraph`, File, Query and User View resolvers, entity-action results, agent-run and test-run streams, REST, MCP and A2A. Embedded-record request input and `MergeRecords` field maps reject denied and unknown keys with the same message.

  **Behaviour changes to be aware of:**
  - **Client input naming a field the caller cannot read, or no field at all, is rejected** (`Field 'X' cannot be written on entity 'Y'.`), for callers denied anything on the entity. It was silently dropped before. Well-behaved clients never send such keys.
  - **REST `runView` / `runViews` always return `simple` rows**, whatever `ResultType` the request asks for.
  - **CloudEvents and the debug log carry only the primary key and changed field names** for an entity with field security, never values (save events now carry the changed names captured before the save resets dirty state, so the list is no longer empty). Cache-invalidation broadcasts never carry row data for such an entity, and `MJ: Record Changes` rows never ride the record-data broadcast or CloudEvents.
  - **Entity status messages over the websocket go only to the session whose user owns the object**, and never carry a record payload for a delete, for an entity with field security, or for Record Changes. Previously one subscription per entity relayed every event, deletes included with the whole old row, to whichever session subscribed first.
  - **A field-security refusal throws a `FieldSecurityError` from the provider's RunView path** instead of returning `Success: false`. One refused view in a `RunViews` batch fails only that view: it comes back `Success: false` with the refusal's message, and the other views run.
  - **`RunViewsWithCacheCheck` checks entity Read for every item before anything can be answered from the server cache** (an item sent without `cacheStatus` used to be served another user's cached rows unchecked); view-only requests skip the server cache.
  - **Ad-hoc SQL is restricted for every entity, not only those with field security.** For any caller except the system user, every table the statement reads must be an entity base view the caller can read with no row-level filter and no denied field, because raw SQL applies neither. The system user is exempt only when passed explicitly: ad-hoc SQL with no user is refused instead of running as the process user. The provider checks the rendering it executes on every path, including `ExecuteQueryFromSpec` (`TestQuerySQL` used to check one render and execute another).
  - **An ordinal `OrderBy` item (`OrderBy: "3"`) is refused for callers denied anything on the entity**, since it sorts by a column of `SELECT *` that may be denied. Named sorts are checked as before.
  - **Query templates refuse the non-deterministic `random` filter**, since the SQL a caller is checked against and the SQL that runs are rendered separately.
  - **Saved queries without a role list check entity Read on every entity the SQL reads**, for every caller, with the entities derived from the SQL rather than `QueryEntities`. SQL that cannot be read is refused for a user who cannot read every entity.
  - **For a user carrying any field denial, a saved query without a role-list grant is refused when it reads a relation that is not a CTE or an entity's base view or base table**: custom views, synonyms, table-valued functions, temp tables, names in another database, and `EXEC`/`CALL`. What those read cannot be checked. A query whose role list includes the user still runs. This can break existing saved queries over custom reporting views for restricted users; grant them through `MJ: Query Permissions` after reviewing their SQL.
  - **MCP `Run_*_View` and A2A `QueryEntity` run the client clause screen** on caller filters and sorts, as GraphQL and REST do.
  - **Data Context SQL and query items always re-run**, and entity items whose entity has field security (or for which the reader has a row filter) ignore saved `DataJSON` and re-run for the reader.
  - Non-canonical Access spellings (`'deny'`, `'ALLOW'`) are normalized on save.
  - **An `{% AIPrompt %}` tag whose model is missing or whose model call fails now fails the render**, with a user as without one. It used to write "Error: …" into the output, so a communication that used to send with an error in its body now does not send at all.
  - **An entity communication skips a recipient whose address field the sender cannot read**, reporting `Recipient skipped: the sender cannot read the address field` for that recipient (new `Skipped` / `SkipReason` on each result item) and still sending to the others; the run reports `Success: false` when any recipient was skipped. `RunEntityCommunicationByViewID` refuses a view that does not belong to the requested entity.
  - **The A2A agent card is minimal when `a2aServerSettings.userEmail` is not set**: no entity or agent lists (it was previously built as the system user). Set `userEmail` to a service user to advertise what that user may see. When `userEmail` is set but matches no user, `/a2a/agent-card` answers **503** instead of building the card as someone else.
  - **MCP Create/Update entity tool schemas leave out fields the session user may not write or read**, shared per set of denials. For a caller who is denied at least one field on the entity, the MCP Create and Update tools refuse a key that names a field the caller cannot read, or no field at all, with the same message GraphQL and REST use. For a caller denied nothing, unknown keys are ignored, as REST does. A field the caller can read but not create is accepted on Create and left out by the save, so the column takes its default, as at GraphQL and REST; on Update a field the caller can read but not update is rejected by the save.
  - **External vector index results (`FetchEntityVectors`) are filtered by row-level security**: a match is returned only when the caller can read its record; a match without `RecordID` metadata is dropped.
  - The MCP client's OAuth token cache is keyed by connection and user.
  - **`RunAction` output and the action execution log (`Params`, `ResultParams`) are projected** with the new `ProjectActionParamValuesForUser` (`@memberjunction/actions-base`): for the caller on `RunAction`, for the user the action ran for in the log. An entity object in an output parameter is now sent as its projected field values when the user may read its entity (it was dropped from `RunAction` output, and serialized as internal state in the log); one of an entity the user cannot read stays dropped from `RunAction` output and is logged as `null`. A plain object shaped like a row of an entity the user is denied fields on (it carries the primary key and at least 80% of its keys are that entity's fields) loses the denied keys. That heuristic is a backstop. These are not projected: rows without their primary key or with more extra keys, entity objects and rows nested more than 6 levels deep (`ACTION_PARAM_PROJECTION_MAX_DEPTH`), objects with a `toJSON()` method, instances of other classes (dropped from `RunAction` output, but serialized into the log), JSON-string values and `ActionResult.Message`. The log's `UserID` is the user the action ran for, not the engine's configured user.

  **One parse-based gate on every clause a view runs.** New `FieldSecuritySQLGate` resolves identifiers from the dialect-aware SQL scanner, so names in strings and comments are ignored and quoted, bracketed or look-alike spellings are caught. The provider applies it to `ExtraFilter`, `OrderBy`, aggregates, `OverrideExcludeFilter`, search terms spliced into SQL, and a saved view's stored `WhereClause`/`OrderByClause` (including `CustomWhereClause` views and `ViewID`-only requests; the pre-gate reads a saved view's stored sort through its typed `OrderByClause` property). Entities on an external data source get the same gates on the clauses handed to their driver, and their rows are projected for the caller, `ViewID`-only requests included. A saved view's typed properties may not filter a field the caller cannot read (IS-A included), and the refusal throws `FieldSecurityError`. Whole-row constructs (`SELECT *`, `alias.*`, `FOR JSON/XML`, `CHECKSUM(*)`, `NATURAL JOIN`) and unreadable SQL are refused only for callers denied something. For those callers a column that does not exist produces the same error as a denied one, and a name holding a control, format or default-ignorable character is refused (SQL Server still resolves `[Salary]` with a U+2060 word joiner typed after `Sal` to the real column). `SELECT *` inside `EXISTS (…)` stays allowed only without a set operation (`UNION`/`INTERSECT`/`EXCEPT`) or row-picking `ORDER BY`/`OFFSET`/`FETCH`/`LIMIT`. PostgreSQL `U&"…"` identifiers (any case, optional `UESCAPE`) are decoded and checked as the name they spell; a malformed escape makes the text unreadable, so it is refused. This closes the saved-view filter residual.

  **Saved queries enforce field security.** The SQL a run will execute is checked against the caller's denials in every clause, with the entities taken from the SQL rather than `QueryEntities`; `SELECT *` and untraceable columns fail closed. A query's role list (`MJ: Query Permissions`) still authorizes on its own. Agent SQL artifacts and Data Context SQL items go through the ad-hoc SQL authorizer on the read-only connection.

  **Caches.** Server RunView cache slots are segmented by field-security fingerprint, like row-level security, and read-time projection checks every row. Every server path builds the slot key with one method, `ProviderBase.ComputeRunViewCacheFingerprint`. A browser's cached view results are answered "stale" when the user's field-security key has changed.

  **Datasets** keep one full-width shared cache slot per item: a caller denied fields never has them selected, such a narrowed read is not written to the shared slot, rows are projected for the caller on hits and misses, and item filters are gated. **Record Changes** payloads on `ViewID`-only RunViews are projected per row. A restricted user's own saves and deletes now store full-width Record Change payloads: when the saving object is narrower than the entity, the provider reads the stored row once (on the save's connection) and builds `FullRecordJSON` and the old-values side from it, so the audit trail and recycle-bin restores keep the columns the user could not read; `ChangesJSON` still lists only what changed. The snapshot read selects only the columns the saver may not read, runs only when such a column is missing, and inside a transaction group uses the group's own connection; PostgreSQL deletes snapshot old values the same way as SQL Server. A create no longer records a value for a field the user was not allowed to supply.

  **Derived indexes.** Entity Document template data, vector display metadata, Entity Record Document text, duplicate-detection text and reasoning, the record-process inference default mapping and autotagging content leave out any field not readable by every role: one with a `Deny` or `No Access` read rule, no rules at all, or no `Allow` read rule for a role that can read the entity. The rule is `GetIndexRestrictedFieldNames` in `@memberjunction/core`, shared by every consumer; it returns each field under its `Name` and its `CodeName`, since a row selected with an explicit field list is keyed by code name. Related rows an Entity Document pulls in with `Relationship()` leave out the same fields of the related entity and any field the render's user may not read (the join field is kept, under its name and code name). The record-process inference context document (`Context.EntityDocumentID`) renders without the record's own index-restricted fields (unless `Context.Fields` names the fields) and without the run user's denied fields. The Entity Document placeholder cache keys on a hash of the record values (strings JSON-quoted) as well as the user, so a stripped render never gets back a value cached by an unstripped one. Search results, external vector metadata and duplicate candidates are projected per reader. **Admins must re-index** after upgrading: re-vectorize Entity Documents on FLS entities (rebuild external stores such as Pinecone), re-run Entity autotagging, and review tags produced from restricted text.

  **IS-A children inherit their ancestors' field rules.** `EntityInfo.FieldLevelSecurityApplies` (new) is true when the entity's own flag or any ancestor's is on, and every runtime gate uses it, including the Angular form field's read and write checks. Denied sets inherit, but only on the child's mirrors of parent fields. `ParentChain` caches only a complete chain. A subtype selector reaching a denied field gives "no subtype" instead of throwing.

  **Denied-set memo** keys on per-entity generations (self and ancestors) and the user's roles instead of counts; `EntityInfo.InvalidateFieldSecurityCache()` (new) is for in-place rule edits.

  **Configuration guards.** Re-pointing a rule's `RoleID` or `EntityFieldID` is judged against the target it leaves as well as the one it lands on; `MJ: User Roles` updates that move a system-user assignment run the removal guard; the reconciler skips a refused orphan delete instead of aborting. The guards read the system user's roles and the relevant rules from the database instead of caches, the role-assignment guard runs on every save (including `ReplayOnly`), the role-removal guard also judges entities with field security switched off, and a transaction group holding more than one guarded write that concerns the system user is refused (save them one at a time). Parallel guarded saves in one group are refused after the first: the place is reserved when the check passes and given back when the save is refused, returns false or throws. `BaseEngine` logs once when it loads an entity with field security.

  **Source guard.** `check:guards` gains `FieldSecurityEgressCompliance`, which flags `.GetAll(`, `.GetDataObject(`, `.GetDataObjectJSON(`, `.To(`, `JSON.stringify(<entity or rows>)`, `.Fields.map(f => f.Value)` and view results written straight to an HTTP response, in MJServer (resolvers, REST, `generic`, agent sessions, realtime, services, `index.ts`), the MCP and A2A servers, `AI/Agents`, and the Actions, Communication, Templates, SearchEngine and MessagingAdapters packages, unless the `//` comment directly above the line carries `// fls-guard: <reason>` on a line of its own (a marker trailing code does not count).

  **Integration checks can report Skipped mid-run** (`SkipCheck` in `@memberjunction/testing-integration`); an early return used to score as a pass. The new bundles IT133–IT135, and IT92's FC1–FC6, skip instead of passing when a precondition is missing. A new integration-job step (`.github/scripts/check-fls-wire-bundles-ran.mjs`) fails the job when any IT92 or IT134 check skipped or either bundle ran nothing, and their shared fixture reloads metadata before checking the field-security flag and after its teardown, so a stale flag no longer makes it refuse to run.

  **Upgrading.**
  - **Flush RunView cache keys in a persistent shared cache (Redis) when you deploy.** Before this release a restricted user's cache miss could write narrowed rows into the slot unrestricted users read. Unrestricted users' keys do not change, so those rows would keep being served, missing columns, until a save or eviction cleared them. During a rolling deploy older servers keep writing them, so flush once every server runs this release. Browser (IndexedDB) slots for restricted users re-key on their own; the old ones are simply never read again.
  - **Upgrade clients with the server.** Older `@memberjunction/graphql-dataprovider` builds send every field, denied ones included at their defaults, when a transaction group creates a record, and this server refuses that input for a restricted user. Open browser tabs need a reload, and pinned consumers need the matching client release.

- 62f0ebc: Generated forms on entities with many related-entity panels no longer peg the CPU. Resolving form contributions keyed every related panel by scanning every other panel with `UUIDsEqual`, which is O(n²) in the entity's `DisplayInForm` relationships. The resolution runs once per `formContext` binding on every change-detection pass, and the MJ: Users form has 134 of those bindings. `ResolveFormContributions` and `ContributionHiddenSectionKeys` now count each related entity once per resolution, which makes the pass linear. `RelatedEntitySectionKey` keeps its signature and output, and now normalizes its target once and stops at the second match.

  New public export: `CreateRelatedEntitySectionKeyResolver(displayInFormPeers)` returns a function that gives `RelatedEntitySectionKey`'s answer for any relationship against one fixed peer set. Use it to key many relationships against the same peers in linear time.

  `guides/UUID_COMPARISON_GUIDE.md` gains Pattern 8, on nested and per-render comparisons.

- b51a540: Annotate the two foreign-key `FirstPrimaryKey` fallbacks in `form-field.component.ts` with `first-pk-ok` so MJCore's PrimaryKeyCompliance gate passes on `next` after #5953.
- 60bb4b5: A form field shown without its label now uses the full width of its row. It used to sit in the narrow label column, which left fields such as the User lookup in a single-field section (for example, Ownership & Audit on the List Category form) only about 200px wide.
- f215220: Record forms on a phone (<= 768px). The section rail becomes a single section picker that opens a searchable bottom sheet listing the first-class sections and the More folder's children; the sheet's search is cleared when a row is picked or the sheet is closed. The form toolbar auto-hides behind an [Edit | ...] pill in Read Mode, with per-entity and global "pin toolbar open" preferences stored in `UserInfoEngine` (`mj.form.toolbar.visibility`); hiding the toolbar on one form only unpins that entity, and focus moves between the pill and the toolbar's hide chevron when they swap. Desktop keeps the full toolbar. An entity with a custom view keeps it at phone width, and the standard-form switch moves into the toolbar's View sheet (honouring `ShowFormModeSwitch`) instead of rendering as a strip. Related-grid toolbars stay on one row and empty states are no longer clipped. `FormChromeCoordinator.Apply` keeps a More child active across a re-resolve instead of snapping back to the first group.
- 4a30c52: Left-nav forms: slot-mounted panels no longer shrink to fit the form column, so a header card with hidden overflow is not clipped to its title row when the panels below it are tall.
- 50241c8: fix(ng-entity-viewer): the entity grid's Merge button does something.

  `MergeRecordsRequested` had no subscriber anywhere and the record-merge panel never called `MergeRecords`, so merging was reachable only from Knowledge Hub's duplicate review. The grid view renderer now hosts the panel in `mj-dialog`, lets the user choose which record survives, previews how many linked records would move to it, and merges two selected rows — offered only where the entity allows merge and the user can both update and delete. Fields the ORM will not write (keys, `AllowUpdateAPI = 0`, timestamps) are read-only in the comparison. IS-A records are refused with an explanation, on the client and in `MergeRecords` itself: the merge re-points only the keys that target the merged entity, and the loser's delete would follow the shared key into subtype or parent rows whose references never moved.

  `mj-explorer-entity-data-grid` re-emits the same event rather than leaving a button that does nothing.

- 6fd16d2: feat(record-processes): add unified overview tab, option A details cards, and form chrome title resolution
- 5df9486: The IS-A related-records side panel (`<mj-isa-related-panel>`) now re-discovers a record's subtypes
  when the form leaves edit mode. Creating a record together with its subtype in one save left the
  panel empty — the record plainly had a Dog, the panel said it had nothing — until the user pressed
  the in-app Refresh. The panel only re-asked on a new `Record` object (which the form deliberately
  does not swap across a save of the same record) or on `Refreshed$` (reached only from the Refresh
  button). Leaving edit mode is the third trigger; on a disjoint hierarchy it walks the in-memory
  `ISAChild` chain and issues no query.
- b081ac9: Memory-leak audit round 20: cap the hidden message-input composers kept mounted per visited conversation in the chat area (LRU, 10) while preserving composers with active agent turns, unsent attachments, or live voice calls and scoping voice teardown to the owning conversation; bound the record preview-popover summary cache and record-links dependency cache with provider-scoped `MJLruCache` keys.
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

- 536991a: `ResolveLinkMetadataProvider` falls back to the global metadata provider with a single `??` chain. The behavior is unchanged, and the repo-wide multi-provider compliance scan passes again.
- db4e210: - `@memberjunction/ng-base-forms`:
  - Extract declarative `[mjRecordLink]` directive (`MjRecordLinkDirective`), `<mj-record-link>` component (`MjRecordLinkComponent`), and body-mounted singleton `MjRecordPreviewPopoverService` so any custom form header, `BaseFormPanel`, or dashboard widget can attach hover-intent record previews, inline Quick Edit with live propagation to virtual display fields, standard/polymorphic FK resolution, and `FormNavigationEvent` navigation. Refactor `<mj-form-field>` and `<mj-record-links>` to share the same DRY infrastructure.
  - Upgrade `<mj-record-preview-popover>` (`MjRecordPreviewPopoverComponent`) with an Option A header micro-cluster (Copy ID pill, `[✎]` Quick Edit, `[↗]` New Tab), clickable record title (`Record →`), auto-spanning wide fields (`grid-column: 1 / -1`), contextual `Cancel`/`Save` footer only in edit mode, cancellable `BeforeQuickEditSave` / `AfterQuickEditSaved` events, and 3-tier `@RegisterClass(MjRecordPreviewPopoverComponent, ...)` / `ClassFactory` runtime specialization (`ResolveRecordPreviewPopoverType`).
  - Add one-click Quick Unlink for nullable outgoing foreign keys inside `<mj-record-links>`.
  - `@memberjunction/ng-ui-components`:
    - Add general-purpose, zero-domain-knowledge `<mj-burst-cluster-strip>` (`MJBurstClusterStripComponent`) for irregular time-series event streams with generic `[Items]` or raw `[Data]` + `[FieldMap]` binding, configurable grouping & resolution (`Resolution`: `'auto' | 'session' | 'day' | 'week' | 'month' | 'quarter' | 'year'`, `CoalesceStrategy`: `'adaptive-era' | 'merge-closest'`, `SessionGapHours`, `GroupSameCalendarDay`, `MaxClusters`, `EraZoomThreshold`), semantic Click-to-Zoom on multi-year era cards, rich imperative methods, and cancellable `Before*` / `After*` events.
  - `@memberjunction/ng-record-changes`:
    - Consume `<mj-burst-cluster-strip>` from `@memberjunction/ng-ui-components` to replace the linear 12-bucket spark-bar chart with a **Burst-Aware Cluster Strip (Time-Gap Compression)** with multi-year adaptive era zoom and click-to-filter session cards.
    - Add a Cross-Version Diff Comparison workbench (`vA ↔ vB`) to `<mj-record-changes>`, allowing users to compare any two historical snapshots or compare a historical snapshot against the live record state.
  - `@memberjunction/codegen-lib`: Prevent foreign keys, polymorphic `RecordID` columns (`EntityIDFieldName` set or `*RecordID`/`*RecordPrimaryKey` naming), and columns on tables with an `MJ: Entities` FK from being auto-selected as `IsNameField`.
  - `@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`: Fix infinite loading screen hang when navigating to an invalid or unmatched URL by handling `NavigationError` / `NavigationCancel` in `ShellComponent.ngOnInit` and falling back to the active workspace tab or landing app when a deep link fails to resolve.
- d296edd: - **Record Links Slide-In Drawer, Embeddable `<mj-record-links>` Widget & Core `GetRecordDependencies` Upgrades**:
  - Added `GetRecordDependenciesOptions` (`LinkType?: 'both' | 'hard' | 'soft'`, `IncludeSystemEntities?: boolean`, `EntityNames?: string[]`) and `FieldDisplayName` hydration across `@memberjunction/core`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/graphql-dataprovider`, and `@memberjunction/server`.
  - Updated `BuildSoftLinkDependencySQL` to match both canonical `ID|<guid>` and bare `<guid>` single-PK references and scan physical `[Schema].[BaseTable]` objects instead of views when all referenced columns are non-virtual.
  - Added `<mj-record-links>` and `<mj-record-links-drawer>` plus the built-in **Links** toolbar action (`'links'`) on `<mj-form-toolbar>` and `<mj-record-form-container>`.
  - **Generic `<mj-form-field>` Original-Value Popover, Clean-Field Live Auto-Merge & Dirty-Field Conflict Resolution**:
    - Added a subtle `fa-clock-rotate-left` original-value popover with one-click **Restore** on modified fields in `<mj-form-field>`.
    - Upgraded `record-form-container` and `FormRecordRefreshCoordinator` so remote record updates arriving during Edit Mode auto-merge clean fields in place and surface inline **Keep mine** / **Use new value** conflict resolution cards on dirty fields whose server value changed.
  - **Zero-Restart Cache Auto-Reconciliation (`GetDatasetByName` & `RunViewsWithCacheCheck`)**:
    - Added `lastVerifiedAt` tracking on `LocalCacheManager` RunView slots, bounded server-slot freshness verification (`ServerCacheVerificationTTLMs`), client-monotonicity guard in `RunViewsWithCacheCheck`, `GetDatasetByName` SQL status reconciliation, and per-item row-count verification in `adoptServerMetadata()`.
  - **`polymorphic-fk` Standard Check (`@memberjunction/standards`)**:
    - Added `PolymorphicFKCheck` (`polymorphic-fk`) to enforce that polymorphic Entity+Record FK pairs declare `EntityField.EntityIDFieldName` in metadata.
  - **Calm Voice-First Realtime UI Declutter (`@memberjunction/ng-conversations`)**:
    - Suppressed the top audio-only avatar notice alert by default (`ShowAvatarNotice = false`) and hid the bottom `"Agent can see"` perception chip until the user actively captures their camera or screen (`CameraOn || Sharing`, or `ShowPerceptionChip = true`), while giving `RemoteBrowserChannel` its proper descriptor `SourceID` and `Label` (`Remote Browser`).
    - Deduplicated live speaking/listening status pills between `<mj-realtime-agent-banner>` and the center hero orb (`[HideState]="ShowHero && !PresenterOnStage"`), and tucked inactive Camera/Screen Share controls into the `•••` More menu in orb/compact mode so the primary bottom dock stays a clean 4-button bar (`Mic`, `Captions`, `More •••`, `End call`).
- 93f1254: A simpler record toolbar on every form. Edit is an icon button. Each user chooses up to three actions to pin as buttons (`MaxPinnedActions`), saved once per user (setting `mj.form.toolbar.pinnedActions`) and shared by every form; until a user chooses, Favorite and History are pinned (`DefaultPinnedActions`). The other actions are in a More panel, with Delete set apart at the end. Section and layout controls and the form-variant picker move into a View panel; an active section filter stays visible as a clearable chip, and a non-default form variant shows on the View button. The IS-A breadcrumb gets its own row. Custom registered items stay inline unless they set `Pinnable: true`.

  Both panels are disclosure panels (the trigger has `aria-expanded` and `aria-controls`): opening one moves focus into it, Escape closes it and returns focus to its button (in the section search, the first Escape clears the text), and every control in them, including the form-variant rows and the IS-A breadcrumb badges, is a keyboard-reachable button with a visible focus ring.

  What moves for users: Refresh, Clone, Lists, Tags and Attachments take two clicks unless pinned; Delete is always in More; section search is behind View.

- f41442f: Records preview tabs are promoted on first edit (#4345).

  The edit protection #4154 shipped was transient: a record left the records region's
  temp-tab pool only while its form was in edit mode, so the moment the user saved, the
  tab silently rejoined the pool and the next plain row click replaced it. While editing,
  the tab also stayed unpinned and therefore italic — the shell's vocabulary for
  "replaceable" — on a tab that was in fact protected.

  A records preview tab is now **pinned the moment its form enters edit mode**, matching
  VS Code's promote-on-modify: it is neither replaceable nor italic from then on, and
  promotion is sticky across save and cancel.
  - `BaseFormComponent.EditModeChanged` (`EventEmitter<boolean>`) fires from
    `StartEditMode` / `EndEditMode`; `MjEntityFormHostComponent` relays it and emits
    `true` after mount when a form starts in edit mode (`StartInEditMode`, new records).
  - `BaseResourceComponent.ResourceEditModeChangedEvent` is the shell-side callback;
    `EntityRecordResource` forwards the form's edge to it. `IsEditing()` stays as the
    fallback the pool predicate consults.
  - `WorkspaceStateManager.PinTab(tabId)` pins idempotently (no configuration write when
    already pinned, so born-pinned new-record tabs stay quiet).
  - `TabContainerComponent.PromoteRecordTabOnEdit` pins on the `true` edge, scoped to the
    records region: docked records and classic-style tabs keep user-owned pin state.
  - A component reattached from the cache while still in edit mode is promoted on reattach
    (the reattach never re-runs `StartEditMode`, so `IsEditing()` is read at that seam).

- db975fa: Form fields no longer paint an empty string as "required and empty" (#4359).

  `MjFormFieldComponent.IsRequiredEmpty` counted `''` as empty, but `IsRequired` is derived from the column's nullability (`AllowsNull === false`) — and a NOT NULL string column accepts `''` in both SQL Server and `EntityField.Validate()`. So clearing a required text field painted the underline red and raised a section-indicator count for a value the save accepts without complaint: the form and the save disagreed about the same value. The getter now treats only `null` / `undefined` as empty, which is exactly what the save refuses.

  **Behavior change**: a NOT NULL string field cleared to `''` in edit mode no longer shows the red required-empty underline and no longer counts toward a section's invalid-field badge. A field that is genuinely `null` — typically an untouched field on a new record — still does.

  Requiring actual text is a separate, deliberate constraint (an `IsRequired`-style flag of the kind `ActionParam` / `TemplateParam` already carry, or a CHECK constraint), not something to infer from nullability. That flag does not exist for entity fields today and is tracked separately.

- 36cdad5: Restore work that the record-tab title change in #5999 unintentionally removed, and get `next` building again:
  - **Open in the standard form (#4766):** opening a record or a new record with the standard-form option lands on the standard form again, including when the open reaches an existing tab, and browser back/forward keeps it. Tab query-param writes match record ids case-insensitively and no longer require a driver class the tab never records. A record already open from a bare-id URL is found instead of opening a second tab.
  - **Chat overlay follows the shell chrome policy (#5904):** the shell resolves `chatOverlay` again and exposes the resolved flags through `ChromeFlags`, which `explorer-app` reads. `ng-explorer-core` compiles again.

  The record-tab title formatting from #5999 is unchanged.

  The record preview popover resolves a bare record id through `CompositeKey.FromURLSegment`, with the same keys as before, and the two foreign-key hover lookups are annotated as single-column, so MJCore's primary-key compliance gate passes.

- 9a2d7cc: RunView's `TotalRowCount` contract is now explicit: a number is always a real total, and `undefined` means the caller passed `SkipTotalRowCount: true`.

  **Contract change.** `RunViewResult.TotalRowCount` is now optional (`TotalRowCount?: number`). With `SkipTotalRowCount: true` it is always `undefined`, including on a page that was not full, where it used to be the number of rows returned. A caller that needs a total must not pass the flag. Strict TypeScript consumers that read the field will see a compile error; a call without the flag always gets a number, so `?? 0` is safe there. `ResultType: 'count_only'` ignores the flag and always counts.

  `MaxRows: 1` is no longer special-cased: a full page of one row now runs the same count as any other full page and reports the real total. Callers that only read `Results` should pass `SkipTotalRowCount: true` to avoid that second query; about 270 such reads in this repo now do. `SkipTotalRowCount` is now sent over GraphQL, so browser callers can use it too.

- 1ed606c: A form section now sees every `mj-form-field` rendered inside it, including fields declared in a widget component's own template, so the left rail badges that section when those fields are required-and-empty or fail a save.

  `mj-collapsible-panel` derived a section's counts, and its claim on a failed save's field-named errors, from `@ContentChildren` alone. A content query stops at a component view boundary, so a section whose fields lived inside a projected widget saw none of them: no required-and-empty badge before the save, and no owner for the two field errors after it. The panel now also provides `FORM_SECTION_FIELD_HOST`; every `mj-form-field` injects it optionally and registers on construction, which follows the element injector across any number of view boundaries. A registered field counts only while its element is physically inside the panel, so a field created in an overlay that inherited the panel's injector is not counted against it.

  Two smaller fixes from the same report:
  - The expanded rail now shows failures no section owns on their own row. They were counted only on the collapsed spine, so an expanded rail could look clean over a form the server had just refused.
  - `BaseFormComponent.SaveRecord` no longer logs `Could not save record: Record not found` on every refused save. That line sat after the `if (record)` block with no `else`, so a create that failed validation logged a message pointing at an ID or routing fault. The refusal is already reported through the toast and the fields; the console line now fires only when the form has no record to save, and says so.

- 718b01c: - Suppress auto-appended related entity sections on custom-layout forms (`MJAIAgentFormComponentExtended`, `MJAIAgentSessionFormComponentExtended`, `MJAIPromptFormComponentExtended`, `MJAIPromptRunFormComponentExtended`, `MJActionFormComponentExtended`, `MJEntityActionFormComponentExtended`, `MJQueryFormComponentExtended`, and `MJTemplateFormComponentExtended`) by overriding `OwnsEntireFormBody` to return `true`.
  - Fix `NG0100: ExpressionChangedAfterItHasBeenCheckedError` on `MJAIAgentRunFormComponentExtended` (`OnPush`) by marking the view for check when `loadRunTree`, `loadAgent`, and `loadCostMetrics` mutate bound component state.
  - Exclude untouched non-Active (`Deprecated`/`Disabled`) fields from `GraphQLDataProvider.Save()` on `Create` so `entity.Get` is not called on untouched deprecated fields (such as `ArtifactID`, `ArtifactVersionID`, and `SuggestedResponses` on `MJ: Conversation Details`).
  - Move diagnostic browser console logs across metadata cache pre-validation, dataset status coalescing, fire-and-forget mutations, workspace bootstrap, agent client sessions, conversation agent routing, conversation streaming, and message input into `LogStatusEx({ ..., verboseOnly: true })`, while keeping the startup GraphQL setup summary log always visible.
  - Add polymorphic foreign key (`EntityField.EntityIDFieldName`) smart link rendering across `<mj-form-field>` (read-mode clickable entity icon + resolved record name + raw ID badge, edit-mode FK autocomplete picker scoped to the sibling `EntityID` field's target entity, and automatic coercion of generated `Type="textarea"` polymorphic `RecordID` fields to `'textbox'`) and `<mj-entity-data-grid>`, `<mj-entity-cards>`, and `<mj-entity-record-detail-panel>` (batch-resolved target record names via `GetEntityRecordNames` and clickable record navigation links, strictly gated on `EntityField.EntityIDFieldName` metadata with no heuristic fallback).
  - Populate `EntityField.EntityIDFieldName` metadata across 45 polymorphic FK fields on 41 core entities (`metadata/entities/.polymorphic-fk-entity-fields.json`).
  - Add cross-tab and cross-session live form auto-refresh in `MjRecordFormContainerComponent` & `GraphQLDataProvider`: generate a unique per-tab runtime `sessionId` so multi-tab edits broadcast across tabs, automatically reload open read-mode forms when a record is saved remotely, pulse-highlight changed `<mj-form-field>` elements for 2.5s, and display a non-intrusive slide-in update pill (with a manual "Reload" action if the user is actively editing).
- e8258a1: `@memberjunction/global` gains set-based UUID helpers, so matching one list against another no longer means a nested `UUIDsEqual` scan (#4719).
  - **Collections:** `UUIDSet` and `UUIDMap` normalize on every insert and lookup, so upper-case and lower-case IDs match without anyone having to remember `NormalizeUUID` on both sides.
  - **Helpers:** `FilterByUUIDs`, `ExcludeByUUIDs`, `CountByUUID` and `IndexByUUID` cover keeping matches, dropping matches, counting per ID and looking up by ID in one linear pass. Each takes an optional ID selector.
  - **Faster `UUIDsEqual`:** it now compares without allocating. It produces exactly the old result, falling back to the old path for non-ASCII input.
  - **New guard:** the UUID compliance scan fails on new nested `UUIDsEqual` scans. The check is AST-based, and a per-file baseline records the sites that predate it.
  - **Adopted:** the sites fixed in #4716 now use the helpers.
  - **Guide:** `guides/UUID_COMPARISON_GUIDE.md` Patterns 5 and 8 are rewritten around the new API.

- Updated dependencies [0d81c53]
- Updated dependencies [1419ba7]
- Updated dependencies [a709bb6]
- Updated dependencies [39b35f1]
- Updated dependencies [d17de94]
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
- Updated dependencies [dde482c]
- Updated dependencies [db39145]
- Updated dependencies [41274aa]
- Updated dependencies [0581392]
- Updated dependencies [91cba84]
- Updated dependencies [b14c72f]
- Updated dependencies [29b16ee]
- Updated dependencies [a6a4656]
- Updated dependencies [c671f85]
- Updated dependencies [49f26d9]
- Updated dependencies [660ef45]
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
- Updated dependencies [0b509c0]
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
- Updated dependencies [f3c6161]
- Updated dependencies [beacbb2]
- Updated dependencies [c6b4b85]
- Updated dependencies [d29b5c2]
- Updated dependencies [59e32e0]
- Updated dependencies [8b62f8c]
- Updated dependencies [d122a41]
- Updated dependencies [490cd8d]
- Updated dependencies [0a7c255]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [0ff7523]
- Updated dependencies [d86bcbc]
- Updated dependencies [2d4bf8d]
- Updated dependencies [6c92b0d]
- Updated dependencies [555a3f3]
- Updated dependencies [307da67]
- Updated dependencies [c7418dc]
- Updated dependencies [42df19d]
- Updated dependencies [4283a82]
- Updated dependencies [d6b39c4]
- Updated dependencies [5f0baf7]
- Updated dependencies [f65fec7]
- Updated dependencies [ef43cf3]
- Updated dependencies [6e6e3f1]
- Updated dependencies [ea4080e]
- Updated dependencies [9b5b489]
- Updated dependencies [cb205de]
- Updated dependencies [b44c7cf]
- Updated dependencies [d67c8c0]
- Updated dependencies [0c634ba]
- Updated dependencies [a6f8c1c]
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [56d7614]
- Updated dependencies [223669e]
- Updated dependencies [af9269e]
- Updated dependencies [683f652]
- Updated dependencies [914e6ff]
- Updated dependencies [a8be410]
- Updated dependencies [f215220]
- Updated dependencies [7316ac3]
- Updated dependencies [2274f42]
- Updated dependencies [7e57b48]
- Updated dependencies [35ed364]
- Updated dependencies [50241c8]
- Updated dependencies [fc24fc4]
- Updated dependencies [6207578]
- Updated dependencies [9ce7cf4]
- Updated dependencies [0fb3649]
- Updated dependencies [131f3c4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [705ab4e]
- Updated dependencies [5df9486]
- Updated dependencies [a7da50b]
- Updated dependencies [0f04590]
- Updated dependencies [dd34a5c]
- Updated dependencies [5fed75a]
- Updated dependencies [4c0eaec]
- Updated dependencies [e225ece]
- Updated dependencies [1cb1d52]
- Updated dependencies [09c7d57]
- Updated dependencies [c271ddf]
- Updated dependencies [ae0a662]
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
- Updated dependencies [dbc3462]
- Updated dependencies [a17a228]
- Updated dependencies [6b08ebf]
- Updated dependencies [5fed75a]
- Updated dependencies [ee1f0d9]
- Updated dependencies [ce758af]
- Updated dependencies [89a5b59]
- Updated dependencies [1ea4085]
- Updated dependencies [22c9074]
- Updated dependencies [aee2d53]
- Updated dependencies [279b93e]
- Updated dependencies [5e1e343]
- Updated dependencies [8420f36]
- Updated dependencies [f0c78c3]
- Updated dependencies [4ef13d6]
- Updated dependencies [25f7b82]
- Updated dependencies [8b90b41]
- Updated dependencies [104125c]
- Updated dependencies [7e57b48]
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
- Updated dependencies [b1e628e]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [8c120db]
- Updated dependencies [9a2d7cc]
- Updated dependencies [3ab85f9]
- Updated dependencies [aac148b]
- Updated dependencies [0cc6b08]
- Updated dependencies [8d1a373]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [36a3f9e]
- Updated dependencies [539dfe3]
- Updated dependencies [c65f754]
- Updated dependencies [49d0d3c]
- Updated dependencies [5931f0d]
- Updated dependencies [920bef8]
- Updated dependencies [d046715]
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
- Updated dependencies [d0a8dbf]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [0e5a4cd]
- Updated dependencies [291485d]
- Updated dependencies [b968642]
- Updated dependencies [af57e8d]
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
- Updated dependencies [8766e99]
- Updated dependencies [dc38250]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0
  - @memberjunction/global@6.2.0
  - @memberjunction/core@6.2.0
  - @memberjunction/graphql-dataprovider@6.2.0
  - @memberjunction/ng-entity-viewer@6.2.0
  - @memberjunction/ng-file-storage@6.2.0
  - @memberjunction/ng-shared-generic@6.2.0
  - @memberjunction/ng-ui-components@6.2.0
  - @memberjunction/ng-markdown@6.2.0
  - @memberjunction/ng-record-changes@6.2.0
  - @memberjunction/interactive-component-types@6.2.0
  - @memberjunction/ng-notifications@6.2.0
  - @memberjunction/ng-code-editor@6.2.0
  - @memberjunction/ng-list-management@6.2.0
  - @memberjunction/ng-react@6.2.0
  - @memberjunction/ng-record-clone@6.2.0
  - @memberjunction/ng-base-types@6.2.0
  - @memberjunction/ng-record-tags@6.2.0

## 6.2.0-edge.8

### Minor Changes

- 9cb815b: Add Anchored Conversations and Record Commenting across the database schema (`AnchorType`, `AnchorKey`, `AnchorMetadata` with `IConversationAnchorMetadata`, `IsResolved`, `ResolvedByUserID`, `ResolvedAt`), `ConversationEngine`, server-side RLS + FLS read enforcement (`AnchoredConversationPostRunViewHook` on `MJ: Conversations` and `MJ: Conversation Details`), two-stage write-time FLS restricted-field classification via `AIPromptRunner` (`Anchored Comment Restricted Field Classifier`) without value-matching refusal oracles or restricted `quotedValue` snapshots, FLS/RLS-aware `@mention` notifications, entity-level commenting configuration (`MJ: Entities.Configuration.Comments.Enabled` and `RequiredPermission` — enabled by default and configurable per entity via `Configuration.Comments.Enabled: false`), record-bound "Ask AI" overlay conversations (`LinkedEntityID` + `LinkedRecordID`), and `@memberjunction/ng-base-forms` (`<mj-record-comments>` with `MJ_CommentsPanel_Width` user preference persistence, field/section/group comment badges, `FormSectionIndicators` rollup, and click-to-navigate anchor scrolling).
- 59e32e0: Add Diagnostic Bundles: scoped diagnostic sessions that capture server logs, SQL and traces and client logs, network, telemetry and breadcrumbs; a two-stage scrubber; the `.mjdiag` archive format with structural verification; X25519 + AES-256-GCM envelope encryption; an MJAPI intake endpoint with quarantine-then-promote storage; automated findings; and CLI and Explorer surfaces. Adds the diagnostic session, chunk and bundle tables and their metadata. Adds the `MJ: Diagnostic Sender Registrations` table: a sender enrols once with a one-time registration code, then signs every intake request with `MJDiag-Ed25519`, so the intake endpoint reads no API key. Adds the `Diagnostics.IssueSenderRegistrationCode` and `Diagnostics.EnrolSender` remote operations and the `Diagnostics Sender Key` and `Diagnostics Intake Key` credential types. Adds `SanitizeForLog` to `@memberjunction/global`. `BaseServerMiddleware.Initialize` and `ConfigureExpressApp` now receive an optional `ServerMiddlewareContext` that carries the server's `ApiRoute` builder. The Slack messaging extension and the component-registry auth example log request values on one line. `Diagnostics.RevokeSender` and `Diagnostics.ReactivateSender` revoke and reactivate a sender; a direct save of a sender registration needs `Diagnostics: Manage Intake` and cannot change its status, key, code or timestamp fields. The `MJ: Diagnostic Sender Registrations` form has **Revoke** and **Reactivate** toolbar buttons that call these operations. `FormToolbarActionLifecycleContext` in `@memberjunction/ng-base-forms` gains an optional `Injector` (the form container's injector), so a toolbar action can resolve Angular services such as `MJConfirmService`. `BaseFormComponent.RefreshRecord` accepts an optional `{ ShowSuccessNotification: false }` that skips the "Record refreshed" notification. The intake routes and `POST /enroll` answer 503 when the registration lookup fails. Adds the `Diagnostics.External.AllowUnscrubbedSend` setting: a bundle sent to an external collector must be built with literal scrubbing unless it is `true`. `Diagnostics.GetMySessionStatus` returns `CaptureEnabled` and `RequireLiteralScrubbing`. Diagnostics access comes only from the `Diagnostics: *` authorizations (directly or through a parent authorization) or the Owner user type. The `GetServerTelemetry*` queries in MJServer's `TelemetryResolver` now need Owner privileges or the `Diagnostics: Run Sessions` authorization. `WithoutDiagnosticCapture` in `@memberjunction/core` suppresses capture only in the current async context when a context provider is registered. `GraphQLDataProvider.ClearClientCache` also deletes the `MJ_Diagnostics` IndexedDB database. `mj diag` reads the private key from `--private-key-file` or `MJ_DIAG_PRIVATE_KEY`. MJServer logs only the user ID for a verified token.

### Patch Changes

- 4583741: A foreign-key dropdown whose search fails or never answers now shows an error with Retry, instead of "No matches" or an endless "Searching…".
  - **Timeout.** A lookup that has not answered after `FKSearchTimeoutMs` (new `mj-form-field` input, default 20 s; zero or less waits indefinitely) shows "The search took too long." The request is not cancelled; a late answer is dropped.
  - **Failure is not "No matches".** `DefaultFKLookupStrategy` now throws `FKLookupFailedError` when its view fails, where it used to return no rows. The field shows "The search failed." with Retry. A registered strategy that throws still falls back to MJ's own rows; the error row appears only when that fallback fails too or the lookup timed out.
  - **Retry** re-runs the same query and keeps focus in the input.
  - New exports: `FKLookupFailedError`, `FKSearchTimeoutError`, `WithFKSearchTimeout`. A strategy should throw rather than return no rows when its query fails.

- f215220: Record forms on a phone (<= 768px). The section rail becomes a single section picker that opens a searchable bottom sheet listing the first-class sections and the More folder's children; the sheet's search is cleared when a row is picked or the sheet is closed. The form toolbar auto-hides behind an [Edit | ...] pill in Read Mode, with per-entity and global "pin toolbar open" preferences stored in `UserInfoEngine` (`mj.form.toolbar.visibility`); hiding the toolbar on one form only unpins that entity, and focus moves between the pill and the toolbar's hide chevron when they swap. Desktop keeps the full toolbar. An entity with a custom view keeps it at phone width, and the standard-form switch moves into the toolbar's View sheet (honouring `ShowFormModeSwitch`) instead of rendering as a strip. Related-grid toolbars stay on one row and empty states are no longer clipped. `FormChromeCoordinator.Apply` keeps a More child active across a re-resolve instead of snapping back to the first group.
- Updated dependencies [6c36fb6]
- Updated dependencies [9cb815b]
- Updated dependencies [d2db108]
- Updated dependencies [c671f85]
- Updated dependencies [6849b00]
- Updated dependencies [0b509c0]
- Updated dependencies [59e32e0]
- Updated dependencies [5f0baf7]
- Updated dependencies [a6f8c1c]
- Updated dependencies [56d7614]
- Updated dependencies [f215220]
- Updated dependencies [9ce7cf4]
- Updated dependencies [902d086]
- Updated dependencies [62c91ea]
- Updated dependencies [dd34a5c]
- Updated dependencies [e69634e]
- Updated dependencies [539dfe3]
- Updated dependencies [ac18db8]
  - @memberjunction/core@6.2.0-edge.8
  - @memberjunction/core-entities@6.2.0-edge.8
  - @memberjunction/ng-markdown@6.2.0-edge.8
  - @memberjunction/global@6.2.0-edge.8
  - @memberjunction/graphql-dataprovider@6.2.0-edge.8
  - @memberjunction/ng-entity-viewer@6.2.0-edge.8
  - @memberjunction/ng-base-types@6.2.0-edge.8
  - @memberjunction/ng-code-editor@6.2.0-edge.8
  - @memberjunction/ng-file-storage@6.2.0-edge.8
  - @memberjunction/ng-list-management@6.2.0-edge.8
  - @memberjunction/ng-notifications@6.2.0-edge.8
  - @memberjunction/ng-react@6.2.0-edge.8
  - @memberjunction/ng-record-changes@6.2.0-edge.8
  - @memberjunction/ng-record-clone@6.2.0-edge.8
  - @memberjunction/ng-record-tags@6.2.0-edge.8
  - @memberjunction/ng-shared-generic@6.2.0-edge.8
  - @memberjunction/interactive-component-types@6.2.0-edge.8
  - @memberjunction/ng-ui-components@6.2.0-edge.8

## 6.2.0-edge.7

### Patch Changes

- 4a30c52: Left-nav forms: slot-mounted panels no longer shrink to fit the form column, so a header card with hidden overflow is not clipped to its title row when the panels below it are tall.
- b081ac9: Memory-leak audit round 20: cap the hidden message-input composers kept mounted per visited conversation in the chat area (LRU, 10) while preserving composers with active agent turns, unsent attachments, or live voice calls and scoping voice teardown to the owning conversation; bound the record preview-popover summary cache and record-links dependency cache with provider-scoped `MJLruCache` keys.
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
- Updated dependencies [08f8966]
- Updated dependencies [48c9cd2]
- Updated dependencies [af9269e]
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
  - @memberjunction/global@6.2.0-edge.7
  - @memberjunction/core-entities@6.2.0-edge.7
  - @memberjunction/core@6.2.0-edge.7
  - @memberjunction/graphql-dataprovider@6.2.0-edge.7
  - @memberjunction/ng-entity-viewer@6.2.0-edge.7
  - @memberjunction/interactive-component-types@6.2.0-edge.7
  - @memberjunction/ng-list-management@6.2.0-edge.7
  - @memberjunction/ng-shared-generic@6.2.0-edge.7
  - @memberjunction/ng-code-editor@6.2.0-edge.7
  - @memberjunction/ng-file-storage@6.2.0-edge.7
  - @memberjunction/ng-base-types@6.2.0-edge.7
  - @memberjunction/ng-notifications@6.2.0-edge.7
  - @memberjunction/ng-react@6.2.0-edge.7
  - @memberjunction/ng-record-changes@6.2.0-edge.7
  - @memberjunction/ng-record-clone@6.2.0-edge.7
  - @memberjunction/ng-record-tags@6.2.0-edge.7
  - @memberjunction/ng-markdown@6.2.0-edge.7
  - @memberjunction/ng-ui-components@6.2.0-edge.7

## 6.2.0-edge.6

### Minor Changes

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

- 5d83ba4: Explorer: a record shown in a custom form can now be opened in the standard (CodeGen) form, and an entity view can create a record directly in the standard form (MJ#4755).
  - `<mj-entity-form-host>` shows a slim "Open standard form" / "Back to custom view" strip whenever a custom class form or an interactive override hides the generated form. New `FormMode` input, `FormModeChange` output, `ShowFormModeSwitch` opt-out. Refuses to switch a saved record that has unsaved changes, or a form in edit mode that holds pending related-record changes (for example a removed action on the AI Agent form); a new, unsaved record switches and keeps the values already entered.
  - `FormResolverService.ResolveStandardForm()` + `HasStandardFormAlternative()`; `FormResolution` carries `standard`.
  - Explorer: `NavigationOptions.formMode: 'standard'` and the `?form=standard` record deep link. The mode is the record tab's `form` query param, which round-trips through the URL, back/forward and tab re-focus, including switches made with the in-form strip (applied to an already-open tab too, through the host's unsaved-work guard). Entity views offer "New in standard form" when a custom form exists and the user can create.
  - Fix (`ng-shared`): the tab identity guard no longer drops query-param writes (`UpdateQueryParams`) from a resource whose tab does not persist a driver class, and it compares record ids case-insensitively. Record tabs are the visible case: their query-param writes were always dropped before.
  - Fix (`ng-shared`): opening a record that is already open from a URL (bare id) now focuses that tab instead of opening a second tab for the same record. Record-tab dedup matches ids the same way `RecordTabShowsRecord` does (`Field|value` and case insensitive).
  - Fix (`ng-base-forms`): when `<mj-entity-form-host>` reloads while an earlier load is still in flight (a form switch, an input change, or destroy), only the newest load mounts. A superseded load no longer mounts a second form, registers a second save handler (which emitted `Saved` twice per save), shows its failure over the newer form, ends the newer load's loading state, or mounts after the host is destroyed.

- cb205de: Forms detach their transaction group from every record once it is submitted, so deleting or saving one of those records later in the same session is no longer queued into a completed group and silently dropped (e.g. deleting a Template content version that was just saved). `BaseEntity.TransactionGroup` accepts `null`. The Template Editor tracks its contents load state, so a failed or overtaken load is never shown as "no content" (#4754).
- 914e6ff: Field-level security close-out: a denied value never reaches anyone the rule does not entitle.

  The rule is no longer "API output is the perimeter". A denied value may sit in server memory, but must never reach a principal the rule does not entitle: an API caller, an LLM's context, a message recipient, or a reader of a stored artifact such as an embedding, tag or log. See the rewritten `guides/FIELD_LEVEL_SECURITY_GUIDE.md`, including its new §6 developer checklist, the `.claude/rules/field-security.md` rule and the `mj-field-security` skill.

  **An entity object never holds a value its user is denied.** Every hydration path (`Load`, `LoadFromData`, `Hydrate`, RunView `entity_object`, the IS-A parent merge, `SaveEntityGraph` results and the re-read after `Save()`) leaves a restricted user's denied fields `NotLoaded`. So does `NewRecord()`: a new record holds no default for a field its user may not read, so a browser graph create or a new related row no longer sends one. Setting `ContextCurrentUser` on an object that already holds a record narrows it (and its IS-A parent, embedded records and the children of its loaded related-record collections) to the new user; nothing is widened. A read-only cache collection is deliberately not narrowed: its children are the engine's shared objects, which keep engine width and are never serialized to a client. `LoadFromData` given an entity object reads that object's own `GetAll()`, and `CopyFrom` skips the fields its user may not read instead of stopping at the first one. `GetAll()`, `To()`, `GetDataObject(JSON)`, `Fields[].Value` and `JSON.stringify(entity)` are therefore correct without changes. System-user and unrestricted objects keep the zero-copy fast path; shared cache rows are never modified. New: `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` (the one output projection every transport uses), `AssertClientInputWritableForUser`, and `BaseEntity.IsFieldReadableByActiveUser`.

  **Work on behalf of a user runs as that user.**
  - Entity communication previews and sends read recipients and related data as the sender (previously the system user, which bypassed row-level security, entity permissions and field security). A merge field the sender cannot read renders empty.
  - Templates render with the user of each render instead of the first caller's. Callers must pass that user as `ContextUser` (the Entity Document parser, vector sync and duplicate detection now do). A render with no user still runs, but an extension that needs a user (an `{% AIPrompt %}` tag) fails it with an error instead of hanging or falling back to whichever caller first configured the engine. A template error after an `{% AIPrompt %}` tag now fails the render instead of leaving it waiting forever, and a non-string `AIModel` parameter fails it with a clear message.
  - Entity actions load their record as the caller; `execute-agent` and the agent context injector project engine-cached notes and examples for the run's user.
  - A2A builds each task's entity and agent handlers as the authenticated caller, refuses to run with no resolvable user (or a caller whose cached user record is inactive) instead of picking the first cached user, and keeps each task private to its caller.
  - New `UserScopedCacheKey` (`@memberjunction/global`). The agent data-source cache, the Entity Document placeholder cache and the IS-A subtype lookup cache key on the user, so one user's rows are never served to another. The Entity Document placeholder cache is bounded at 10,000 entries, evicted least-recently-used, since its key changes with every record edit. The in-memory vector index is cached per permission class (entity read, effective row filter, denied vector columns), bounded and evicted least-recently-used, and a save reaches a row-filtered class only if that class can read the row.

  **Every transport projects its output and gates its input:** GraphQL CRUD (including the row `DeleteRecord` returns), transaction groups (including the update delta), `SaveEntityGraph`, File, Query and User View resolvers, entity-action results, agent-run and test-run streams, REST, MCP and A2A. Embedded-record request input and `MergeRecords` field maps reject denied and unknown keys with the same message.

  **Behaviour changes to be aware of:**
  - **Client input naming a field the caller cannot read, or no field at all, is rejected** (`Field 'X' cannot be written on entity 'Y'.`), for callers denied anything on the entity. It was silently dropped before. Well-behaved clients never send such keys.
  - **REST `runView` / `runViews` always return `simple` rows**, whatever `ResultType` the request asks for.
  - **CloudEvents and the debug log carry only the primary key and changed field names** for an entity with field security, never values (save events now carry the changed names captured before the save resets dirty state, so the list is no longer empty). Cache-invalidation broadcasts never carry row data for such an entity, and `MJ: Record Changes` rows never ride the record-data broadcast or CloudEvents.
  - **Entity status messages over the websocket go only to the session whose user owns the object**, and never carry a record payload for a delete, for an entity with field security, or for Record Changes. Previously one subscription per entity relayed every event, deletes included with the whole old row, to whichever session subscribed first.
  - **A field-security refusal throws a `FieldSecurityError` from the provider's RunView path** instead of returning `Success: false`. One refused view in a `RunViews` batch fails only that view: it comes back `Success: false` with the refusal's message, and the other views run.
  - **`RunViewsWithCacheCheck` checks entity Read for every item before anything can be answered from the server cache** (an item sent without `cacheStatus` used to be served another user's cached rows unchecked); view-only requests skip the server cache.
  - **Ad-hoc SQL is restricted for every entity, not only those with field security.** For any caller except the system user, every table the statement reads must be an entity base view the caller can read with no row-level filter and no denied field, because raw SQL applies neither. The system user is exempt only when passed explicitly: ad-hoc SQL with no user is refused instead of running as the process user. The provider checks the rendering it executes on every path, including `ExecuteQueryFromSpec` (`TestQuerySQL` used to check one render and execute another).
  - **An ordinal `OrderBy` item (`OrderBy: "3"`) is refused for callers denied anything on the entity**, since it sorts by a column of `SELECT *` that may be denied. Named sorts are checked as before.
  - **Query templates refuse the non-deterministic `random` filter**, since the SQL a caller is checked against and the SQL that runs are rendered separately.
  - **Saved queries without a role list check entity Read on every entity the SQL reads**, for every caller, with the entities derived from the SQL rather than `QueryEntities`. SQL that cannot be read is refused for a user who cannot read every entity.
  - **For a user carrying any field denial, a saved query without a role-list grant is refused when it reads a relation that is not a CTE or an entity's base view or base table**: custom views, synonyms, table-valued functions, temp tables, names in another database, and `EXEC`/`CALL`. What those read cannot be checked. A query whose role list includes the user still runs. This can break existing saved queries over custom reporting views for restricted users; grant them through `MJ: Query Permissions` after reviewing their SQL.
  - **MCP `Run_*_View` and A2A `QueryEntity` run the client clause screen** on caller filters and sorts, as GraphQL and REST do.
  - **Data Context SQL and query items always re-run**, and entity items whose entity has field security (or for which the reader has a row filter) ignore saved `DataJSON` and re-run for the reader.
  - Non-canonical Access spellings (`'deny'`, `'ALLOW'`) are normalized on save.
  - **An `{% AIPrompt %}` tag whose model is missing or whose model call fails now fails the render**, with a user as without one. It used to write "Error: …" into the output, so a communication that used to send with an error in its body now does not send at all.
  - **An entity communication skips a recipient whose address field the sender cannot read**, reporting `Recipient skipped: the sender cannot read the address field` for that recipient (new `Skipped` / `SkipReason` on each result item) and still sending to the others; the run reports `Success: false` when any recipient was skipped. `RunEntityCommunicationByViewID` refuses a view that does not belong to the requested entity.
  - **The A2A agent card is minimal when `a2aServerSettings.userEmail` is not set**: no entity or agent lists (it was previously built as the system user). Set `userEmail` to a service user to advertise what that user may see. When `userEmail` is set but matches no user, `/a2a/agent-card` answers **503** instead of building the card as someone else.
  - **MCP Create/Update entity tool schemas leave out fields the session user may not write or read**, shared per set of denials. For a caller who is denied at least one field on the entity, the MCP Create and Update tools refuse a key that names a field the caller cannot read, or no field at all, with the same message GraphQL and REST use. For a caller denied nothing, unknown keys are ignored, as REST does. A field the caller can read but not create is accepted on Create and left out by the save, so the column takes its default, as at GraphQL and REST; on Update a field the caller can read but not update is rejected by the save.
  - **External vector index results (`FetchEntityVectors`) are filtered by row-level security**: a match is returned only when the caller can read its record; a match without `RecordID` metadata is dropped.
  - The MCP client's OAuth token cache is keyed by connection and user.
  - **`RunAction` output and the action execution log (`Params`, `ResultParams`) are projected** with the new `ProjectActionParamValuesForUser` (`@memberjunction/actions-base`): for the caller on `RunAction`, for the user the action ran for in the log. An entity object in an output parameter is now sent as its projected field values when the user may read its entity (it was dropped from `RunAction` output, and serialized as internal state in the log); one of an entity the user cannot read stays dropped from `RunAction` output and is logged as `null`. A plain object shaped like a row of an entity the user is denied fields on (it carries the primary key and at least 80% of its keys are that entity's fields) loses the denied keys. That heuristic is a backstop. These are not projected: rows without their primary key or with more extra keys, entity objects and rows nested more than 6 levels deep (`ACTION_PARAM_PROJECTION_MAX_DEPTH`), objects with a `toJSON()` method, instances of other classes (dropped from `RunAction` output, but serialized into the log), JSON-string values and `ActionResult.Message`. The log's `UserID` is the user the action ran for, not the engine's configured user.

  **One parse-based gate on every clause a view runs.** New `FieldSecuritySQLGate` resolves identifiers from the dialect-aware SQL scanner, so names in strings and comments are ignored and quoted, bracketed or look-alike spellings are caught. The provider applies it to `ExtraFilter`, `OrderBy`, aggregates, `OverrideExcludeFilter`, search terms spliced into SQL, and a saved view's stored `WhereClause`/`OrderByClause` (including `CustomWhereClause` views and `ViewID`-only requests; the pre-gate reads a saved view's stored sort through its typed `OrderByClause` property). Entities on an external data source get the same gates on the clauses handed to their driver, and their rows are projected for the caller, `ViewID`-only requests included. A saved view's typed properties may not filter a field the caller cannot read (IS-A included), and the refusal throws `FieldSecurityError`. Whole-row constructs (`SELECT *`, `alias.*`, `FOR JSON/XML`, `CHECKSUM(*)`, `NATURAL JOIN`) and unreadable SQL are refused only for callers denied something. For those callers a column that does not exist produces the same error as a denied one, and a name holding a control, format or default-ignorable character is refused (SQL Server still resolves `[Salary]` with a U+2060 word joiner typed after `Sal` to the real column). `SELECT *` inside `EXISTS (…)` stays allowed only without a set operation (`UNION`/`INTERSECT`/`EXCEPT`) or row-picking `ORDER BY`/`OFFSET`/`FETCH`/`LIMIT`. PostgreSQL `U&"…"` identifiers (any case, optional `UESCAPE`) are decoded and checked as the name they spell; a malformed escape makes the text unreadable, so it is refused. This closes the saved-view filter residual.

  **Saved queries enforce field security.** The SQL a run will execute is checked against the caller's denials in every clause, with the entities taken from the SQL rather than `QueryEntities`; `SELECT *` and untraceable columns fail closed. A query's role list (`MJ: Query Permissions`) still authorizes on its own. Agent SQL artifacts and Data Context SQL items go through the ad-hoc SQL authorizer on the read-only connection.

  **Caches.** Server RunView cache slots are segmented by field-security fingerprint, like row-level security, and read-time projection checks every row. Every server path builds the slot key with one method, `ProviderBase.ComputeRunViewCacheFingerprint`. A browser's cached view results are answered "stale" when the user's field-security key has changed.

  **Datasets** keep one full-width shared cache slot per item: a caller denied fields never has them selected, such a narrowed read is not written to the shared slot, rows are projected for the caller on hits and misses, and item filters are gated. **Record Changes** payloads on `ViewID`-only RunViews are projected per row. A restricted user's own saves and deletes now store full-width Record Change payloads: when the saving object is narrower than the entity, the provider reads the stored row once (on the save's connection) and builds `FullRecordJSON` and the old-values side from it, so the audit trail and recycle-bin restores keep the columns the user could not read; `ChangesJSON` still lists only what changed. The snapshot read selects only the columns the saver may not read, runs only when such a column is missing, and inside a transaction group uses the group's own connection; PostgreSQL deletes snapshot old values the same way as SQL Server. A create no longer records a value for a field the user was not allowed to supply.

  **Derived indexes.** Entity Document template data, vector display metadata, Entity Record Document text, duplicate-detection text and reasoning, the record-process inference default mapping and autotagging content leave out any field not readable by every role: one with a `Deny` or `No Access` read rule, no rules at all, or no `Allow` read rule for a role that can read the entity. The rule is `GetIndexRestrictedFieldNames` in `@memberjunction/core`, shared by every consumer; it returns each field under its `Name` and its `CodeName`, since a row selected with an explicit field list is keyed by code name. Related rows an Entity Document pulls in with `Relationship()` leave out the same fields of the related entity and any field the render's user may not read (the join field is kept, under its name and code name). The record-process inference context document (`Context.EntityDocumentID`) renders without the record's own index-restricted fields (unless `Context.Fields` names the fields) and without the run user's denied fields. The Entity Document placeholder cache keys on a hash of the record values (strings JSON-quoted) as well as the user, so a stripped render never gets back a value cached by an unstripped one. Search results, external vector metadata and duplicate candidates are projected per reader. **Admins must re-index** after upgrading: re-vectorize Entity Documents on FLS entities (rebuild external stores such as Pinecone), re-run Entity autotagging, and review tags produced from restricted text.

  **IS-A children inherit their ancestors' field rules.** `EntityInfo.FieldLevelSecurityApplies` (new) is true when the entity's own flag or any ancestor's is on, and every runtime gate uses it, including the Angular form field's read and write checks. Denied sets inherit, but only on the child's mirrors of parent fields. `ParentChain` caches only a complete chain. A subtype selector reaching a denied field gives "no subtype" instead of throwing.

  **Denied-set memo** keys on per-entity generations (self and ancestors) and the user's roles instead of counts; `EntityInfo.InvalidateFieldSecurityCache()` (new) is for in-place rule edits.

  **Configuration guards.** Re-pointing a rule's `RoleID` or `EntityFieldID` is judged against the target it leaves as well as the one it lands on; `MJ: User Roles` updates that move a system-user assignment run the removal guard; the reconciler skips a refused orphan delete instead of aborting. The guards read the system user's roles and the relevant rules from the database instead of caches, the role-assignment guard runs on every save (including `ReplayOnly`), the role-removal guard also judges entities with field security switched off, and a transaction group holding more than one guarded write that concerns the system user is refused (save them one at a time). Parallel guarded saves in one group are refused after the first: the place is reserved when the check passes and given back when the save is refused, returns false or throws. `BaseEngine` logs once when it loads an entity with field security.

  **Source guard.** `check:guards` gains `FieldSecurityEgressCompliance`, which flags `.GetAll(`, `.GetDataObject(`, `.GetDataObjectJSON(`, `.To(`, `JSON.stringify(<entity or rows>)`, `.Fields.map(f => f.Value)` and view results written straight to an HTTP response, in MJServer (resolvers, REST, `generic`, agent sessions, realtime, services, `index.ts`), the MCP and A2A servers, `AI/Agents`, and the Actions, Communication, Templates, SearchEngine and MessagingAdapters packages, unless the `//` comment directly above the line carries `// fls-guard: <reason>` on a line of its own (a marker trailing code does not count).

  **Integration checks can report Skipped mid-run** (`SkipCheck` in `@memberjunction/testing-integration`); an early return used to score as a pass. The new bundles IT133–IT135, and IT92's FC1–FC6, skip instead of passing when a precondition is missing. A new integration-job step (`.github/scripts/check-fls-wire-bundles-ran.mjs`) fails the job when any IT92 or IT134 check skipped or either bundle ran nothing, and their shared fixture reloads metadata before checking the field-security flag and after its teardown, so a stale flag no longer makes it refuse to run.

  **Upgrading.**
  - **Flush RunView cache keys in a persistent shared cache (Redis) when you deploy.** Before this release a restricted user's cache miss could write narrowed rows into the slot unrestricted users read. Unrestricted users' keys do not change, so those rows would keep being served, missing columns, until a save or eviction cleared them. During a rolling deploy older servers keep writing them, so flush once every server runs this release. Browser (IndexedDB) slots for restricted users re-key on their own; the old ones are simply never read again.
  - **Upgrade clients with the server.** Older `@memberjunction/graphql-dataprovider` builds send every field, denied ones included at their defaults, when a transaction group creates a record, and this server refuses that input for a restricted user. Open browser tabs need a reload, and pinned consumers need the matching client release.

- b51a540: Annotate the two foreign-key `FirstPrimaryKey` fallbacks in `form-field.component.ts` with `first-pk-ok` so MJCore's PrimaryKeyCompliance gate passes on `next` after #5953.
- 536991a: `ResolveLinkMetadataProvider` falls back to the global metadata provider with a single `??` chain. The behavior is unchanged, and the repo-wide multi-provider compliance scan passes again.
- db4e210: - `@memberjunction/ng-base-forms`:
  - Extract declarative `[mjRecordLink]` directive (`MjRecordLinkDirective`), `<mj-record-link>` component (`MjRecordLinkComponent`), and body-mounted singleton `MjRecordPreviewPopoverService` so any custom form header, `BaseFormPanel`, or dashboard widget can attach hover-intent record previews, inline Quick Edit with live propagation to virtual display fields, standard/polymorphic FK resolution, and `FormNavigationEvent` navigation. Refactor `<mj-form-field>` and `<mj-record-links>` to share the same DRY infrastructure.
  - Upgrade `<mj-record-preview-popover>` (`MjRecordPreviewPopoverComponent`) with an Option A header micro-cluster (Copy ID pill, `[✎]` Quick Edit, `[↗]` New Tab), clickable record title (`Record →`), auto-spanning wide fields (`grid-column: 1 / -1`), contextual `Cancel`/`Save` footer only in edit mode, cancellable `BeforeQuickEditSave` / `AfterQuickEditSaved` events, and 3-tier `@RegisterClass(MjRecordPreviewPopoverComponent, ...)` / `ClassFactory` runtime specialization (`ResolveRecordPreviewPopoverType`).
  - Add one-click Quick Unlink for nullable outgoing foreign keys inside `<mj-record-links>`.
  - `@memberjunction/ng-ui-components`:
    - Add general-purpose, zero-domain-knowledge `<mj-burst-cluster-strip>` (`MJBurstClusterStripComponent`) for irregular time-series event streams with generic `[Items]` or raw `[Data]` + `[FieldMap]` binding, configurable grouping & resolution (`Resolution`: `'auto' | 'session' | 'day' | 'week' | 'month' | 'quarter' | 'year'`, `CoalesceStrategy`: `'adaptive-era' | 'merge-closest'`, `SessionGapHours`, `GroupSameCalendarDay`, `MaxClusters`, `EraZoomThreshold`), semantic Click-to-Zoom on multi-year era cards, rich imperative methods, and cancellable `Before*` / `After*` events.
  - `@memberjunction/ng-record-changes`:
    - Consume `<mj-burst-cluster-strip>` from `@memberjunction/ng-ui-components` to replace the linear 12-bucket spark-bar chart with a **Burst-Aware Cluster Strip (Time-Gap Compression)** with multi-year adaptive era zoom and click-to-filter session cards.
    - Add a Cross-Version Diff Comparison workbench (`vA ↔ vB`) to `<mj-record-changes>`, allowing users to compare any two historical snapshots or compare a historical snapshot against the live record state.
  - `@memberjunction/codegen-lib`: Prevent foreign keys, polymorphic `RecordID` columns (`EntityIDFieldName` set or `*RecordID`/`*RecordPrimaryKey` naming), and columns on tables with an `MJ: Entities` FK from being auto-selected as `IsNameField`.
  - `@memberjunction/ng-explorer-core` & `@memberjunction/ng-explorer-app`: Fix infinite loading screen hang when navigating to an invalid or unmatched URL by handling `NavigationError` / `NavigationCancel` in `ShellComponent.ngOnInit` and falling back to the active workspace tab or landing app when a deep link fails to resolve.
- d296edd: - **Record Links Slide-In Drawer, Embeddable `<mj-record-links>` Widget & Core `GetRecordDependencies` Upgrades**:
  - Added `GetRecordDependenciesOptions` (`LinkType?: 'both' | 'hard' | 'soft'`, `IncludeSystemEntities?: boolean`, `EntityNames?: string[]`) and `FieldDisplayName` hydration across `@memberjunction/core`, `@memberjunction/sqlserver-dataprovider`, `@memberjunction/postgresql-dataprovider`, `@memberjunction/graphql-dataprovider`, and `@memberjunction/server`.
  - Updated `BuildSoftLinkDependencySQL` to match both canonical `ID|<guid>` and bare `<guid>` single-PK references and scan physical `[Schema].[BaseTable]` objects instead of views when all referenced columns are non-virtual.
  - Added `<mj-record-links>` and `<mj-record-links-drawer>` plus the built-in **Links** toolbar action (`'links'`) on `<mj-form-toolbar>` and `<mj-record-form-container>`.
  - **Generic `<mj-form-field>` Original-Value Popover, Clean-Field Live Auto-Merge & Dirty-Field Conflict Resolution**:
    - Added a subtle `fa-clock-rotate-left` original-value popover with one-click **Restore** on modified fields in `<mj-form-field>`.
    - Upgraded `record-form-container` and `FormRecordRefreshCoordinator` so remote record updates arriving during Edit Mode auto-merge clean fields in place and surface inline **Keep mine** / **Use new value** conflict resolution cards on dirty fields whose server value changed.
  - **Zero-Restart Cache Auto-Reconciliation (`GetDatasetByName` & `RunViewsWithCacheCheck`)**:
    - Added `lastVerifiedAt` tracking on `LocalCacheManager` RunView slots, bounded server-slot freshness verification (`ServerCacheVerificationTTLMs`), client-monotonicity guard in `RunViewsWithCacheCheck`, `GetDatasetByName` SQL status reconciliation, and per-item row-count verification in `adoptServerMetadata()`.
  - **`polymorphic-fk` Standard Check (`@memberjunction/standards`)**:
    - Added `PolymorphicFKCheck` (`polymorphic-fk`) to enforce that polymorphic Entity+Record FK pairs declare `EntityField.EntityIDFieldName` in metadata.
  - **Calm Voice-First Realtime UI Declutter (`@memberjunction/ng-conversations`)**:
    - Suppressed the top audio-only avatar notice alert by default (`ShowAvatarNotice = false`) and hid the bottom `"Agent can see"` perception chip until the user actively captures their camera or screen (`CameraOn || Sharing`, or `ShowPerceptionChip = true`), while giving `RemoteBrowserChannel` its proper descriptor `SourceID` and `Label` (`Remote Browser`).
    - Deduplicated live speaking/listening status pills between `<mj-realtime-agent-banner>` and the center hero orb (`[HideState]="ShowHero && !PresenterOnStage"`), and tucked inactive Camera/Screen Share controls into the `•••` More menu in orb/compact mode so the primary bottom dock stays a clean 4-button bar (`Mic`, `Captions`, `More •••`, `End call`).
- 36cdad5: Restore work that the record-tab title change in #5999 unintentionally removed, and get `next` building again:
  - **Open in the standard form (#4766):** opening a record or a new record with the standard-form option lands on the standard form again, including when the open reaches an existing tab, and browser back/forward keeps it. Tab query-param writes match record ids case-insensitively and no longer require a driver class the tab never records. A record already open from a bare-id URL is found instead of opening a second tab.
  - **Chat overlay follows the shell chrome policy (#5904):** the shell resolves `chatOverlay` again and exposes the resolved flags through `ChromeFlags`, which `explorer-app` reads. `ng-explorer-core` compiles again.

  The record-tab title formatting from #5999 is unchanged.

  The record preview popover resolves a bare record id through `CompositeKey.FromURLSegment`, with the same keys as before, and the two foreign-key hover lookups are annotated as single-column, so MJCore's primary-key compliance gate passes.

- 718b01c: - Suppress auto-appended related entity sections on custom-layout forms (`MJAIAgentFormComponentExtended`, `MJAIAgentSessionFormComponentExtended`, `MJAIPromptFormComponentExtended`, `MJAIPromptRunFormComponentExtended`, `MJActionFormComponentExtended`, `MJEntityActionFormComponentExtended`, `MJQueryFormComponentExtended`, and `MJTemplateFormComponentExtended`) by overriding `OwnsEntireFormBody` to return `true`.
  - Fix `NG0100: ExpressionChangedAfterItHasBeenCheckedError` on `MJAIAgentRunFormComponentExtended` (`OnPush`) by marking the view for check when `loadRunTree`, `loadAgent`, and `loadCostMetrics` mutate bound component state.
  - Exclude untouched non-Active (`Deprecated`/`Disabled`) fields from `GraphQLDataProvider.Save()` on `Create` so `entity.Get` is not called on untouched deprecated fields (such as `ArtifactID`, `ArtifactVersionID`, and `SuggestedResponses` on `MJ: Conversation Details`).
  - Move diagnostic browser console logs across metadata cache pre-validation, dataset status coalescing, fire-and-forget mutations, workspace bootstrap, agent client sessions, conversation agent routing, conversation streaming, and message input into `LogStatusEx({ ..., verboseOnly: true })`, while keeping the startup GraphQL setup summary log always visible.
  - Add polymorphic foreign key (`EntityField.EntityIDFieldName`) smart link rendering across `<mj-form-field>` (read-mode clickable entity icon + resolved record name + raw ID badge, edit-mode FK autocomplete picker scoped to the sibling `EntityID` field's target entity, and automatic coercion of generated `Type="textarea"` polymorphic `RecordID` fields to `'textbox'`) and `<mj-entity-data-grid>`, `<mj-entity-cards>`, and `<mj-entity-record-detail-panel>` (batch-resolved target record names via `GetEntityRecordNames` and clickable record navigation links, strictly gated on `EntityField.EntityIDFieldName` metadata with no heuristic fallback).
  - Populate `EntityField.EntityIDFieldName` metadata across 45 polymorphic FK fields on 41 core entities (`metadata/entities/.polymorphic-fk-entity-fields.json`).
  - Add cross-tab and cross-session live form auto-refresh in `MjRecordFormContainerComponent` & `GraphQLDataProvider`: generate a unique per-tab runtime `sessionId` so multi-tab edits broadcast across tabs, automatically reload open read-mode forms when a record is saved remotely, pulse-highlight changed `<mj-form-field>` elements for 2.5s, and display a non-intrusive slide-in update pill (with a manual "Reload" action if the user is actively editing).
- Updated dependencies [4c6a28b]
- Updated dependencies [cc36de5]
- Updated dependencies [709de1a]
- Updated dependencies [d43d86e]
- Updated dependencies [b5955fb]
- Updated dependencies [d538c14]
- Updated dependencies [0581392]
- Updated dependencies [1090caa]
- Updated dependencies [f2248d5]
- Updated dependencies [0ff7523]
- Updated dependencies [6c92b0d]
- Updated dependencies [cb205de]
- Updated dependencies [914e6ff]
- Updated dependencies [09c7d57]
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
  - @memberjunction/core-entities@6.2.0-edge.6
  - @memberjunction/core@6.2.0-edge.6
  - @memberjunction/graphql-dataprovider@6.2.0-edge.6
  - @memberjunction/ng-entity-viewer@6.2.0-edge.6
  - @memberjunction/global@6.2.0-edge.6
  - @memberjunction/ng-shared-generic@6.2.0-edge.6
  - @memberjunction/ng-ui-components@6.2.0-edge.6
  - @memberjunction/ng-markdown@6.2.0-edge.6
  - @memberjunction/ng-notifications@6.2.0-edge.6
  - @memberjunction/ng-record-changes@6.2.0-edge.6
  - @memberjunction/ng-base-types@6.2.0-edge.6
  - @memberjunction/ng-code-editor@6.2.0-edge.6
  - @memberjunction/ng-file-storage@6.2.0-edge.6
  - @memberjunction/ng-list-management@6.2.0-edge.6
  - @memberjunction/ng-react@6.2.0-edge.6
  - @memberjunction/ng-record-clone@6.2.0-edge.6
  - @memberjunction/ng-record-tags@6.2.0-edge.6
  - @memberjunction/interactive-component-types@6.2.0-edge.6

## 6.2.0-edge.5

### Minor Changes

- ce758af: Feature Pipelines: keyed, versioned Feature Values and honest runs (migration `V202610201100__v6.2.x__Feature_Value_Key_And_Versions.sql`).
  - Feature Values upsert on a key (record, feature, pipeline version, prompt version, primary model, parameters, input); a value a person entered (`Source='Human'`) is never overwritten unless the run sets `overwriteHumanValues`. Child write-back can `reconcile` rows on a key.
  - `MJ: Feature Pipeline Versions` registers each pipeline pin; a gated pipeline runs only under a version whose golden-set result meets its threshold. The `Steward Feature Pipeline Version` Action (`StewardFeaturePipelineVersionAction`) and `Feature Pipeline Version Steward` Record Process (`WorkType='Action'`, scheduled via `RecordProcessScheduledJobDriver`) evaluate and backfill changed versions; golden sets carry a label-quality record, `Required` and `ExpectAbstain` cases.
  - New `@memberjunction/feature-pipelines-engine` package houses server-side Feature Pipeline execution (`InferProcessor`, `BaseFeaturePipelineDriver`, `LLMFeaturePipelineDriver`, `DecisionFeaturePipelineDriver`, `FeaturePipelineEscalation`, `FeaturePipelineHumanValueGuard`, `FeaturePipelineErrors`), golden-set testing (`FeaturePipelineGoldenSetDriver`, `golden-set-scoring`, `golden-label-quality`), and version stewardship (`FeaturePipelineVersionSteward`, `StewardFeaturePipelineVersionAction`, `RegisterInferRecordProcessor`), keeping `@memberjunction/record-set-processor-base`, `@memberjunction/record-set-processor`, `@memberjunction/scheduling-engine`, and `@memberjunction/testing-engine` free of Feature Pipeline dependencies.
  - Outputs are checked against `lookup` constraints (per item with `ItemRef`); an output below its `MinConfidence` is withheld (`OnLowConfidence: 'null'`); `Context.RecordAsUserMessage` sends the record as a JSON user turn.
  - Dry runs write nothing, preview only what the real write would change, cap at 25 records and report `WouldRefuse`; a Feature Pipeline run with a failed record ends `Failed` with a `FeaturePipelineRunResult` summary; the breaker counts attempted records.
  - An output may omit its write target (builder target mode `Feature value only (no write-back)`): the answer is stored in `MJ: Feature Values` only, typed by its constraint (`numeric`/`money`, `boolean`, `date`), and no entity field is written. The Bulk Operations dry-run dialog shows each as a `<Feature> (feature value)` row with the previous and proposed value, and loads only the non-skipped details so a large scope counts every changed record.
  - A Feature Values panel on every record form shows the latest answer per pipeline and feature (Source, Confidence, version, Computed, Reasoning) and expands to its history; a latest answer that withheld its value reads "no value". `@memberjunction/ng-base-forms` re-resolves the form chrome when a panel mounts after first render, so a late panel gets its left-nav entry.
  - The Version Steward beats on a timer while its backfill runs, defers a backfill while a run is Running, marks only a clean run as backfilled, and ignores a Running Process Run not checkpointed for 30 minutes. A Feature Value insert that loses the race on its key to an equal value is `Unchanged`.
  - Bedrock sends a configured temperature of 0 as 0 (F-FP-13).
  - `AIPromptParams.templateAutoescape` (set by the Feature Pipeline drivers) renders a prompt template without HTML escaping; a Feature Pipeline run reads its prompt's template from the database at run start, so a template edit takes effect on the next run.
  - API moves & PascalCase standardization: `WriteBackResult`, `TagWriteBackPreview`, `FieldRulesResultPayload`, and `MetadataProviderCapabilities` live in `@memberjunction/record-set-processor-base`; `FeaturePipelineRunResults` lives in `@memberjunction/feature-pipelines`; `RunRecordProcessOptions`, `RecordProcessorContext`, `RecordSetProcessOptions`, `ProcessRunSummary`, and `WriteBackValuePreview` use `PascalCase` properties across `@memberjunction/record-set-processor-base` and `@memberjunction/record-set-processor`.

### Patch Changes

- 0c634ba: Fix Explorer console errors: grant UI role create/update permissions on MJ: User Record Logs and guard RecentAccessService.LogAccess, emit Conversations$ synchronously on optimistic SaveConversation updates and run change detection on conversation rename/creation callbacks to prevent NG0100, fall back to user-settings persistence in EntityViewerComponent when UserCanEdit is false on a loaded UserView, and hide/omit Deprecated and Disabled entity fields in MjFormFieldComponent and AngularClientGeneratorBase.
- 60bb4b5: A form field shown without its label now uses the full width of its row. It used to sit in the narrow label column, which left fields such as the User lookup in a single-field section (for example, Ownership & Audit on the List Category form) only about 200px wide.
- Updated dependencies [0d81c53]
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
- Updated dependencies [c6b4b85]
- Updated dependencies [d29b5c2]
- Updated dependencies [8b62f8c]
- Updated dependencies [c7418dc]
- Updated dependencies [0c634ba]
- Updated dependencies [223669e]
- Updated dependencies [2274f42]
- Updated dependencies [35ed364]
- Updated dependencies [5fed75a]
- Updated dependencies [1cb1d52]
- Updated dependencies [c271ddf]
- Updated dependencies [db39145]
- Updated dependencies [b73e3bc]
- Updated dependencies [08be974]
- Updated dependencies [7e72c86]
- Updated dependencies [5fed75a]
- Updated dependencies [ce758af]
- Updated dependencies [8420f36]
- Updated dependencies [b1e628e]
- Updated dependencies [8c120db]
- Updated dependencies [3ab85f9]
- Updated dependencies [0cc6b08]
- Updated dependencies [17a4137]
- Updated dependencies [b4afc13]
- Updated dependencies [5f707d1]
- Updated dependencies [dc38250]
  - @memberjunction/core-entities@6.2.0-edge.5
  - @memberjunction/core@6.2.0-edge.5
  - @memberjunction/graphql-dataprovider@6.2.0-edge.5
  - @memberjunction/ng-file-storage@6.2.0-edge.5
  - @memberjunction/global@6.2.0-edge.5
  - @memberjunction/ng-shared-generic@6.2.0-edge.5
  - @memberjunction/ng-ui-components@6.2.0-edge.5
  - @memberjunction/ng-entity-viewer@6.2.0-edge.5
  - @memberjunction/ng-markdown@6.2.0-edge.5
  - @memberjunction/ng-notifications@6.2.0-edge.5
  - @memberjunction/ng-base-types@6.2.0-edge.5
  - @memberjunction/ng-code-editor@6.2.0-edge.5
  - @memberjunction/ng-list-management@6.2.0-edge.5
  - @memberjunction/ng-react@6.2.0-edge.5
  - @memberjunction/ng-record-changes@6.2.0-edge.5
  - @memberjunction/ng-record-clone@6.2.0-edge.5
  - @memberjunction/ng-record-tags@6.2.0-edge.5
  - @memberjunction/interactive-component-types@6.2.0-edge.5

## 6.2.0-edge.4

### Patch Changes

- 1dc0681: A form contribution that declares an L1 `inclusion` is no longer pinned into the Details tab by its slot. The `before-fields` / `after-fields` slot still files a contribution into Details when it says nothing more specific, but a contribution registered `inclusion: 'Primary'` (e.g. an Overview at `before-fields`) now leads the left-nav rail as its own item again instead of vanishing inside Details.
- e8258a1: `@memberjunction/global` gains set-based UUID helpers, so matching one list against another no longer means a nested `UUIDsEqual` scan (#4719).
  - **Collections:** `UUIDSet` and `UUIDMap` normalize on every insert and lookup, so upper-case and lower-case IDs match without anyone having to remember `NormalizeUUID` on both sides.
  - **Helpers:** `FilterByUUIDs`, `ExcludeByUUIDs`, `CountByUUID` and `IndexByUUID` cover keeping matches, dropping matches, counting per ID and looking up by ID in one linear pass. Each takes an optional ID selector.
  - **Faster `UUIDsEqual`:** it now compares without allocating. It produces exactly the old result, falling back to the old path for non-ASCII input.
  - **New guard:** the UUID compliance scan fails on new nested `UUIDsEqual` scans. The check is AST-based, and a per-file baseline records the sites that predate it.
  - **Adopted:** the sites fixed in #4716 now use the helpers.
  - **Guide:** `guides/UUID_COMPARISON_GUIDE.md` Patterns 5 and 8 are rewritten around the new API.

- Updated dependencies [a709bb6]
- Updated dependencies [d17de94]
- Updated dependencies [432cb73]
- Updated dependencies [1d6e3e8]
- Updated dependencies [dde482c]
- Updated dependencies [49f26d9]
- Updated dependencies [7384dd6]
- Updated dependencies [88e6902]
- Updated dependencies [6dc3aa9]
- Updated dependencies [c87f87a]
- Updated dependencies [490cd8d]
- Updated dependencies [0a7c255]
- Updated dependencies [d86bcbc]
- Updated dependencies [7316ac3]
- Updated dependencies [fc24fc4]
- Updated dependencies [ae0a662]
- Updated dependencies [08b3d7b]
- Updated dependencies [dbc3462]
- Updated dependencies [1ea4085]
- Updated dependencies [22c9074]
- Updated dependencies [aee2d53]
- Updated dependencies [5e1e343]
- Updated dependencies [f0c78c3]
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
  - @memberjunction/graphql-dataprovider@6.2.0-edge.4
  - @memberjunction/core@6.2.0-edge.4
  - @memberjunction/ng-shared-generic@6.2.0-edge.4
  - @memberjunction/ng-ui-components@6.2.0-edge.4
  - @memberjunction/ng-entity-viewer@6.2.0-edge.4
  - @memberjunction/ng-markdown@6.2.0-edge.4
  - @memberjunction/ng-react@6.2.0-edge.4
  - @memberjunction/global@6.2.0-edge.4
  - @memberjunction/ng-file-storage@6.2.0-edge.4
  - @memberjunction/ng-base-types@6.2.0-edge.4
  - @memberjunction/ng-code-editor@6.2.0-edge.4
  - @memberjunction/ng-list-management@6.2.0-edge.4
  - @memberjunction/ng-notifications@6.2.0-edge.4
  - @memberjunction/ng-record-changes@6.2.0-edge.4
  - @memberjunction/ng-record-clone@6.2.0-edge.4
  - @memberjunction/ng-record-tags@6.2.0-edge.4
  - @memberjunction/interactive-component-types@6.2.0-edge.4

## 6.2.0-edge.3

### Minor Changes

- 60bd774: Form contributions can be metadata rows, not only compiled panels, and users can place, share, hide and remove them from the form itself.

  **Contributions from metadata.** A `MJ: Entity Form Contributions` row (migration `V202610051244__v6.2.x__Entity_Form_Contributions`) mounts a `MJ: Components` row (`Type='Widget'`, spec `componentRole: 'form-panel'`) on an entity's form. It carries the same registration bag as `@RegisterClassEx` plus `Presentation`, `Title`, `Icon`, `Configuration`, `Precedence` and User/Role/Global scope. `CollectFormContributionRegistrations` merges rows with class registrations, and the form collapses the list once per resolve (`ResolveFormContributionWinners`): one winner per `ContributionKey`, the higher rank wins, a compiled panel wins a tie against any row, and between rows `User` beats `Role` beats `Global` (`FormContributionOutranks`). `CollectFormPanelRegistrations` stays as a deprecated wrapper that returns compiled registrations only. Wildcard (`'*'`) registrations take part on every form, but their place claims are ignored: one that claims a grid, a section or a tab replaces nothing, and one that names a section to draw in draws at its slot. `InteractiveFormsEngine` caches the rows and the full custom forms (in the browser, the shared ones and the signed-in user's own) and fetches each panel component by ID once (`GetComponentByID`); `InteractiveFormPanelComponent` renders them, and a panel can change only the fields it claims, in edit mode. On the 11 identity, permission and form-metadata entities in `RESTRICTED_FORM_ENTITIES`, only `User` rows and full custom forms render.

  **One rule set, shared by the browser and the server.** The contribution key is derived once (`ResolveContributionWriteKey` in `@memberjunction/interactive-component-types/forms`). `@memberjunction/core-entities` `custom/FormScope/` holds the spec-to-row mapper (`ApplyContributionSpecToRow`), the claim validator (`ContributionClaimRefusal`), the scope rules (`FormScopeWriteRefusal`, which normalizes Scope and fails closed, `ComponentWriteRefusal`, `FormRowComponentRefusal`, `ComponentNameCollisionRefusal`, `IsCallersOwnComponent`, `IsCanonicalFormScope`, `ContributionScopeRank`, `FormContributionOutranks`, `IsSelectableFormOverride`, `FormScopeAllowedOnEntity`, `UserCanManageFormDefaults`), the hide-setting key helpers, and the retire rule (`ActiveContributionSiblings`, which compares keys ignoring case as the SQL Server unique index does).

  **What a panel can stand in for.** One claim per row, enforced by the database: a related grid, one or several field sections (`ReplacesSectionKey`, `ReplacesSectionKeys`), a group of fields (`ReplacesFieldNames`, rendered once inside that section), or a place inside a section (`InSectionKey` + `SectionPosition`). A compiled panel renders at the slot it registered for, and a panel standing in for something takes its place. The `top-area` slot is accepted by the CHECK constraint but no form emits it, so the placement dialog does not offer it.

  **Authoring.** New actions `Create Form Contribution`, `Modify Form Contribution`, `Activate Form Contribution Version`, `Get Form Contributions For Entity` and `Get Form Composition For Entity`. The write actions, and the existing Modify / Activate / Revert Interactive Form actions, change only the caller's own `User` rows; a `Role` or `Global` row returns `FORBIDDEN` for every caller. A spec with more than one claim returns `INVALID_CLAIM` before any write. The contribution actions write the Component and the row in one transaction, and so do the Modify and Activate Interactive Form paths for a full form's Component and override; Create and Revert Interactive Form do not. Modify and Activate Interactive Form set the prior version aside after that transaction, and Activate returns `PERSIST_FAILED`, with the new form already Active, when it cannot. Activating a target that is already Active also sets aside the caller's other Active personal forms for that entity. `Modify Form Contribution` accepts an optional `Precedence`. `Get Form Composition For Entity` answers for the form the user sees as far as metadata can tell (hidden panels, restricted entities, the same collapse; no compiled panels, and no rows while the kill switch is off) and returns `QUERY_FAILED` when a query fails. The artifact viewer previews a form-panel spec and offers **Add to my form**, which opens a placement dialog: the entity's real form, read-only and scaled, with the panel drawn where it will go, the positions the form actually has, order within a position, what it replaces, and draft or active. The dialog starts from the claims the panel proposes that it offers on the open form, and on a full custom form the panel starts as a draft. New `mj-icon-picker` (`@memberjunction/ng-ui-components`) chooses a Font Awesome solid or regular icon by looking at it.

  **Managing a form.** A "Manage this form" drawer lists the form choice and every panel; Escape closes it and focus stays inside it. Any user can hide a panel shared with them and remove their own. Hide and Show change the open form at once: its slot-mounted panels remount, and a stock grid comes back when the panel that took it over is hidden. Publishing a panel or a full custom form to a role or everyone needs the new `Manage Form Defaults` authorization (Developer and Integration; owners count). `MJEntityFormContributionEntityServer` and `MJEntityFormOverrideEntityServer` enforce it on every save, replayed save and delete. Turning a panel on, or publishing it, retires the Active sibling for the same audience and key in the same transaction and sets the panel component's status. The stock UI role can create and update `MJ: Components` (not delete), so any user can create or change their own panel through the actions and turn it on, off or to a draft in the drawer. Without `Manage Form Defaults` the server requires the component to be the caller's own (`IsCallersOwnComponent`): used only by their own personal rows, or used by no row and created by them, as its Internal `Create` record in `MJ: Record Changes` shows. That applies to any update or delete of the component, whatever columns it changes (`MJComponentEntityServer`, `ComponentWriteRefusal`), to a contribution or override row created or re-pointed at it (`FormRowComponentRefusal`), and to reusing its name (`ComponentNameCollisionRefusal`, names compared trimmed and lower-cased, in any namespace, and sent as a Unicode literal on SQL Server); a form can also load a component by name, so a component no row uses still matters. With the grant, a delete or a change to a component's specification, status, name, namespace or type, and pointing a row at it, are refused only when another user's personal row uses the component. The reads run as the caller in one batch, the changed columns come from the stored row, and a failed read refuses the write. Publishing a draft, an off panel or a set-aside form turns it on, and the chooser says so. A set-aside (`Inactive`) shared form is retracted; a set-aside personal form stays in its owner's picker. The placement preview never saves form state.

  **Form context.** The record container publishes its full composition snapshot to `FormCompositionRegistry` (`@memberjunction/ng-base-forms`), where the apply path reads it. Agents get a compact `FormAgentContext` in `AdditionalContext.Form` (entity, record key, form choice, and each section's key, title, variant, hidden flag and holding contribution), published by the record tab while it is the tab on screen. `RecordPrimaryKey` is a `CompositeKey.ToURLSegment()` string, or null for an unsaved record. The `SkipFormContext` mirror in `@askskip/types` must follow this shape.

  **Kill switch.** On a Node host, `MJ_FORMS_METADATA_CONTRIBUTIONS=false` makes the engine on that process load no row. In Explorer, the `MJ: Instance Configurations` key `Forms.MetadataContributions.Enabled` set to `false` turns rows off on every form; the shell applies it after `InstanceConfigEngine.Config()` and before any form opens, it can only turn the source off, and the source stays on when Instance Config fails to load. `Get Form Contributions For Entity` and `Get Form Composition For Entity` list no row when either setting is off and report `MetadataContributionsEnabled`. The write actions still write rows. The seed row reaches a database through `mj sync push`.

  **Section counts and empty sections.** A saved record fetches every related-section count and the tag, attachment and version badges in one `RunViews` call; an all-`count_only` batch runs as one `UNION ALL` statement in `GenericDatabaseProvider`, with each view's security path intact. New `whenEmpty` (`'show'` default | `'hide'` | `'more'`) and `showCount` on `EntityRelationship.Configuration.UI` and on contributions, with entity defaults `UI.Form.RelatedWhenEmpty` and `UI.Form.ShowRelatedCounts`.

  **Fixes.** Eleven compiled panel registrations named their entity without the `MJ: ` prefix: the five overview cards and the realtime panel mounted only through the slot host's loose name match, which the rail did not apply, and the five header panels also used `slot: 'header'`, which is not a `FormPanelSlot`, so they never rendered. All eleven now use `MJ: ` names and the slot host matches names exactly, so the hero headers render above the overview cards on `MJ: Users`, `MJ: Companies`, `MJ: Employees`, `MJ: Conversations` and `MJ: AI Agent Categories`. The overview cards query `MJ: ` entity names (four of them queried unprefixed names and showed empty states), the overview cards and the realtime panel show a load error instead of an empty state when a query fails, and conversation turn pills and counts use the stored `User`/`AI` roles. CodeGen no longer corrupts generated validators that contain escapes, and a table-level validator's metadata guard includes the validator's `Name`.

  **Behaviour changes to know about.** `BaseFormPanel.Validate()` now runs on Save (through `BaseFormComponent.ValidateAsync()`) and may return a Promise. A React panel whose `Validate` throws does not block the save and shows the failure in the panel, as it does an error from `<mj-react-component>`; a field edit from a panel that the record refuses is logged and dropped. After upgrade, editing or deleting an existing `Role` or `Global` full custom form needs `Manage Form Defaults`, and an `mj sync push` of `Global` rows needs a sync user who holds it or is an Owner. The UI role gains Create and Update on `MJ: Components`. Without `Manage Form Defaults`, whatever role grants component rights, a caller can change or delete a component, on any column, only when it is their own (used only by their own personal rows, or used by none and created by them), and two such users cannot give components the same name. With the grant, a delete or a change to one of the five guarded columns (specification, status, name, namespace or type) is refused only when another user's personal row uses the component, and a change to any other column passes. `MJRecordChangeEntityServer` refuses a caller creating a record change whose `Source` is `Internal` and `Type` is `Create` through the API; other record changes, such as version-label snapshots, are unchanged. `mj sync push` runs as the `System` user, which must hold the Developer role and so holds the grant by default; a sync user that is neither an Owner nor a holder of the grant can push changes only to components of its own. Every `mj-form-field` carries `data-field-name` and `data-field-label`. Collapsible-panel move up/down follows the visual order. New user setting `mj.formPanels.hidden.<entity>`; the existing `mj.formVariant.<entity>` is also read by `Get Form Composition For Entity`. `ng-conversations` gains a type-only dependency on `ng-base-forms`. `Get Active Form For Entity` applies the restricted-entity rule, so a Role or Global form on one of those entities is neither active nor listed. A `form-panel` spec must set `entityName`; the artifact viewer no longer falls back to `dataRequirements` for a panel.

  **PostgreSQL.** `UQ_EntityFormContribution_Key` and `UQ_EntityFormContribution_RelatedClaim` include nullable columns (`UserID`, `RoleID`, `RelatedJoinField`). SQL Server treats NULLs as equal in a unique index; PostgreSQL does not, so the converted indexes need `NULLS NOT DISTINCT` (PostgreSQL 15+) or a `COALESCE` expression index to refuse the same duplicates. PostgreSQL also compares the key case-sensitively, so there the case-insensitive retire rule is stricter than the index.

  **Deploy order:** deploy the server code before pushing the metadata. The UI role's grants ship as metadata only: write access to `MJ: Entity Form Contributions` and `MJ: Entity Form Overrides`, and Create and Update on `MJ: Components`. Only the new server subclasses keep that access to the user's own rows and components, so the component guard must be live before the UI role gains Update: apply the release build's consolidated metadata-sync migration together with the server deploy, never before it. A development database that already ran an earlier copy of the migration needs a Flyway repair or a rebuild.

### Patch Changes

- f41442f: Records preview tabs are promoted on first edit (#4345).

  The edit protection #4154 shipped was transient: a record left the records region's
  temp-tab pool only while its form was in edit mode, so the moment the user saved, the
  tab silently rejoined the pool and the next plain row click replaced it. While editing,
  the tab also stayed unpinned and therefore italic — the shell's vocabulary for
  "replaceable" — on a tab that was in fact protected.

  A records preview tab is now **pinned the moment its form enters edit mode**, matching
  VS Code's promote-on-modify: it is neither replaceable nor italic from then on, and
  promotion is sticky across save and cancel.
  - `BaseFormComponent.EditModeChanged` (`EventEmitter<boolean>`) fires from
    `StartEditMode` / `EndEditMode`; `MjEntityFormHostComponent` relays it and emits
    `true` after mount when a form starts in edit mode (`StartInEditMode`, new records).
  - `BaseResourceComponent.ResourceEditModeChangedEvent` is the shell-side callback;
    `EntityRecordResource` forwards the form's edge to it. `IsEditing()` stays as the
    fallback the pool predicate consults.
  - `WorkspaceStateManager.PinTab(tabId)` pins idempotently (no configuration write when
    already pinned, so born-pinned new-record tabs stay quiet).
  - `TabContainerComponent.PromoteRecordTabOnEdit` pins on the `true` edge, scoped to the
    records region: docked records and classic-style tabs keep user-owned pin state.
  - A component reattached from the cache while still in edit mode is promoted on reattach
    (the reattach never re-runs `StartEditMode`, so `IsEditing()` is read at that seam).

- Updated dependencies [25bb295]
- Updated dependencies [dfe40a4]
- Updated dependencies [131f3c4]
- Updated dependencies [0f04590]
- Updated dependencies [41c2c08]
- Updated dependencies [29b6ec3]
- Updated dependencies [279b93e]
- Updated dependencies [66fd011]
- Updated dependencies [196160a]
- Updated dependencies [d046715]
- Updated dependencies [60bd774]
- Updated dependencies [35da130]
- Updated dependencies [28c92e0]
- Updated dependencies [d0a8dbf]
- Updated dependencies [ec97ad4]
- Updated dependencies [b1b6d3d]
- Updated dependencies [49e0bd8]
  - @memberjunction/core-entities@6.2.0-edge.3
  - @memberjunction/global@6.2.0-edge.3
  - @memberjunction/core@6.2.0-edge.3
  - @memberjunction/graphql-dataprovider@6.2.0-edge.3
  - @memberjunction/ng-entity-viewer@6.2.0-edge.3
  - @memberjunction/interactive-component-types@6.2.0-edge.3
  - @memberjunction/ng-ui-components@6.2.0-edge.3
  - @memberjunction/ng-base-types@6.2.0-edge.3
  - @memberjunction/ng-code-editor@6.2.0-edge.3
  - @memberjunction/ng-file-storage@6.2.0-edge.3
  - @memberjunction/ng-list-management@6.2.0-edge.3
  - @memberjunction/ng-notifications@6.2.0-edge.3
  - @memberjunction/ng-react@6.2.0-edge.3
  - @memberjunction/ng-record-changes@6.2.0-edge.3
  - @memberjunction/ng-record-clone@6.2.0-edge.3
  - @memberjunction/ng-record-tags@6.2.0-edge.3
  - @memberjunction/ng-shared-generic@6.2.0-edge.3
  - @memberjunction/ng-markdown@6.2.0-edge.3

## 6.2.0-edge.2

### Minor Changes

- 7e57b48: Introduce `@memberjunction/ng-record-clone`: an embeddable clone wizard (`mj-record-clone-panel`) and a slide-in wrapper (`mj-record-clone-slide-in`) built on the generic `mj-slide-panel`, plus the plan tree, values, review, progress, result and lineage-chip building blocks.
  The `ng-base-forms` record toolbar gains a built-in Clone action, enabled by `FormToolbarConfig.ShowCloneButton` and shown only for entities whose clone configuration is enabled, with `BeforeClone` and `CloneCompleted` outputs.
- 4d647e6: Add Rubrics, a core way to score any record against a published set of weighted criteria.

  What ships:
  - Schema for rubrics, versions, criteria, scales, anchors, bands, evaluations, and score rows, plus layered consensus views. Published versions are frozen. Raw writes to a frozen row throw 51101–51110. A draft version delete is an `INSTEAD OF DELETE` trigger. `MJ: Test Rubrics` is deprecated in metadata.
  - `RubricScoring` and `RubricVersionDiff` in `@memberjunction/rubrics-base`. The outcome ladder is Incomplete, NotApplicableFailure, GateFailed, Passed or BelowThreshold, then Scored. The publish base is the highest Published or Retired version.
  - `@memberjunction/rubrics`: LLM, agent, deterministic, and human evaluators. Actions are Evaluate Record Against Rubric, Get Rubric, Get Rubric Subject, Get Rubric Consensus, Create Rubric Draft, and Submit Human Rubric. Create Rubric Draft and the architect import do not publish. The evaluation agent does not call Get Rubric Consensus.
  - Presentational widgets in `@memberjunction/ng-rubrics`, Explorer forms, and a Rubrics application. The agent form has a Rubrics tab.
  - Six guide-example rubrics stay Draft. Seven agent rubrics publish at 1.0.0 and bind to their agents. Marketing Agent is not bound. Shipped self-check links and the sampling job stay Disabled. A test that already has an `llm-judge` oracle keeps it.
  - Testing: rubric resolution, a `rubric` oracle, judge calibration, per-criterion spread on `--flaky-check`, `mj rubric`, and `mj test promote-criteria`. `Test.RubricID` and `TestSuite.RubricID` select a rubric. `TestSuiteRun.Score` is stored.
  - The deterministic integration bundle is IT98 at sequence 49.

  `GeneratePluralName` keeps the head of a name verbatim and pluralizes only the tail, preserving that tail's case. A linear scan finds the tail, so `user_profile` and `userProfile` no longer produce the same view name, a leading character such as Ä stays on the head, and `Contact Person` pluralizes to `Contact People`. The base view for a criterion is `vwRubricCriteria`.

### Patch Changes

- 5ee02db: Record forms now flag likely duplicates while a person enters a new record, for entities whose entity document has LLM reasoning enabled and uses the `Decision` or `DecisionThenPrompt` reasoning mode. The check only flags: it never blocks a save or merges, and it shows nothing if it misses its time budget. The server bounds each check with its own budget and stops it there, a form keeps at most one check in flight, and an API key needs both the `view:run` and `prompt:execute` scopes to run one. A user who cannot read the entity is never checked.
- 93f1254: A simpler record toolbar on every form. Edit is an icon button. Each user chooses up to three actions to pin as buttons (`MaxPinnedActions`), saved once per user (setting `mj.form.toolbar.pinnedActions`) and shared by every form; until a user chooses, Favorite and History are pinned (`DefaultPinnedActions`). The other actions are in a More panel, with Delete set apart at the end. Section and layout controls and the form-variant picker move into a View panel; an active section filter stays visible as a clearable chip, and a non-default form variant shows on the View button. The IS-A breadcrumb gets its own row. Custom registered items stay inline unless they set `Pinnable: true`.

  Both panels are disclosure panels (the trigger has `aria-expanded` and `aria-controls`): opening one moves focus into it, Escape closes it and returns focus to its button (in the section search, the first Escape clears the text), and every control in them, including the form-variant rows and the IS-A breadcrumb badges, is a keyboard-reachable button with a visible focus ring.

  What moves for users: Refresh, Clone, Lists, Tags and Attachments take two clicks unless pinned; Delete is always in More; section search is behind View.

- Updated dependencies [e97d95c]
- Updated dependencies [2552b1e]
- Updated dependencies [660ef45]
- Updated dependencies [21f9e15]
- Updated dependencies [a3d6182]
- Updated dependencies [4248fb3]
- Updated dependencies [f3c6161]
- Updated dependencies [0adaf76]
- Updated dependencies [5ee02db]
- Updated dependencies [ef43cf3]
- Updated dependencies [ea4080e]
- Updated dependencies [b44c7cf]
- Updated dependencies [7e57b48]
- Updated dependencies [705ab4e]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [7e57b48]
- Updated dependencies [5986939]
- Updated dependencies [4d647e6]
- Updated dependencies [c35f7e5]
- Updated dependencies [369e229]
- Updated dependencies [d13cf6b]
- Updated dependencies [2854a2e]
- Updated dependencies [8766e99]
  - @memberjunction/core@6.2.0-edge.2
  - @memberjunction/core-entities@6.2.0-edge.2
  - @memberjunction/graphql-dataprovider@6.2.0-edge.2
  - @memberjunction/ng-entity-viewer@6.2.0-edge.2
  - @memberjunction/ng-record-changes@6.2.0-edge.2
  - @memberjunction/ng-record-clone@6.2.0-edge.2
  - @memberjunction/global@6.2.0-edge.2
  - @memberjunction/ng-ui-components@6.2.0-edge.2
  - @memberjunction/ng-base-types@6.2.0-edge.2
  - @memberjunction/ng-code-editor@6.2.0-edge.2
  - @memberjunction/ng-file-storage@6.2.0-edge.2
  - @memberjunction/ng-list-management@6.2.0-edge.2
  - @memberjunction/ng-notifications@6.2.0-edge.2
  - @memberjunction/ng-react@6.2.0-edge.2
  - @memberjunction/ng-record-tags@6.2.0-edge.2
  - @memberjunction/ng-shared-generic@6.2.0-edge.2
  - @memberjunction/interactive-component-types@6.2.0-edge.2
  - @memberjunction/ng-markdown@6.2.0-edge.2

## 6.2.0-edge.1

### Patch Changes

- 62e9e2d: Foreign-key picker: a dismissed panel stays dismissed, and a press anywhere off the field closes it.

  Escape and leaving the field closed the panel, but a lookup still in flight reopened it when its rows arrived, and a keystroke's debounced search fired after blur. On a related entity large enough to be looked up from the database — a person picker on an order, say — any lookup slower than the 200 ms blur grace period reopened the list with nothing focused. Nothing could then close it: Escape is heard only by the focused input, blur had already run, and there was no outside-press handling. Picking a row or scrolling the page was the only way out, and clearing the field started the same lookup again.
  - Every dismiss retires the lookup sequence and cancels the debounce, so nothing started before it can reopen the panel. This also covers a row picked while a lookup was still loading.
  - While a dropdown is open, a mouse press anywhere outside the field and its body-portaled panel closes it, whether or not the input has focus.
  - A blur whose grace period is interrupted by a refocus, or by clearing the value, no longer closes the panel that just opened.
  - Escape that closes the panel is consumed, so it no longer also closes a dialog, slide panel or window hosting the form. With no panel open the key is left alone.
  - Destroying the field or rebinding it to another record also retires in-flight work: late rows no longer reopen the panel, re-arm document listeners with no owner, or land on the next record. The body portal likewise skips a field that was destroyed or dismissed before it ran, which used to leave an orphaned panel in the page.

- 62f0ebc: Generated forms on entities with many related-entity panels no longer peg the CPU. Resolving form contributions keyed every related panel by scanning every other panel with `UUIDsEqual`, which is O(n²) in the entity's `DisplayInForm` relationships. The resolution runs once per `formContext` binding on every change-detection pass, and the MJ: Users form has 134 of those bindings. `ResolveFormContributions` and `ContributionHiddenSectionKeys` now count each related entity once per resolution, which makes the pass linear. `RelatedEntitySectionKey` keeps its signature and output, and now normalizes its target once and stops at the second match.

  New public export: `CreateRelatedEntitySectionKeyResolver(displayInFormPeers)` returns a function that gives `RelatedEntitySectionKey`'s answer for any relationship against one fixed peer set. Use it to key many relationships against the same peers in linear time.

  `guides/UUID_COMPARISON_GUIDE.md` gains Pattern 8, on nested and per-render comparisons.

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

- db975fa: Form fields no longer paint an empty string as "required and empty" (#4359).

  `MjFormFieldComponent.IsRequiredEmpty` counted `''` as empty, but `IsRequired` is derived from the column's nullability (`AllowsNull === false`) — and a NOT NULL string column accepts `''` in both SQL Server and `EntityField.Validate()`. So clearing a required text field painted the underline red and raised a section-indicator count for a value the save accepts without complaint: the form and the save disagreed about the same value. The getter now treats only `null` / `undefined` as empty, which is exactly what the save refuses.

  **Behavior change**: a NOT NULL string field cleared to `''` in edit mode no longer shows the red required-empty underline and no longer counts toward a section's invalid-field badge. A field that is genuinely `null` — typically an untouched field on a new record — still does.

  Requiring actual text is a separate, deliberate constraint (an `IsRequired`-style flag of the kind `ActionParam` / `TemplateParam` already carry, or a CHECK constraint), not something to infer from nullability. That flag does not exist for entity fields today and is tracked separately.

- Updated dependencies [a50948e]
- Updated dependencies [0eeb89d]
- Updated dependencies [a3539d2]
- Updated dependencies [41274aa]
- Updated dependencies [67f6c85]
- Updated dependencies [eb3a8d3]
- Updated dependencies [e1dd673]
- Updated dependencies [beacbb2]
- Updated dependencies [2d4bf8d]
- Updated dependencies [307da67]
- Updated dependencies [d67c8c0]
- Updated dependencies [a7da50b]
- Updated dependencies [17cc774]
- Updated dependencies [80905a1]
- Updated dependencies [6b08ebf]
- Updated dependencies [920bef8]
  - @memberjunction/core-entities@6.2.0-edge.1
  - @memberjunction/core@6.2.0-edge.1
  - @memberjunction/ng-entity-viewer@6.2.0-edge.1
  - @memberjunction/global@6.2.0-edge.1
  - @memberjunction/interactive-component-types@6.2.0-edge.1
  - @memberjunction/ng-code-editor@6.2.0-edge.1
  - @memberjunction/ng-file-storage@6.2.0-edge.1
  - @memberjunction/ng-list-management@6.2.0-edge.1
  - @memberjunction/ng-markdown@6.2.0-edge.1
  - @memberjunction/ng-notifications@6.2.0-edge.1
  - @memberjunction/ng-react@6.2.0-edge.1
  - @memberjunction/ng-record-changes@6.2.0-edge.1
  - @memberjunction/ng-shared-generic@6.2.0-edge.1
  - @memberjunction/ng-ui-components@6.2.0-edge.1
  - @memberjunction/ng-base-types@6.2.0-edge.1
  - @memberjunction/ng-record-tags@6.2.0-edge.1

## 6.2.0-edge.0

### Minor Changes

- 683f652: feat(ng-base-forms): foreign-key lookups get a class-factory seam, the platform search API, metadata scoping, prefix ranking and recent picks.

  The stock FK field ran one `LIKE '%q%'` on the name column, twenty rows, no ordering, and nothing an app could override — so on a large related entity a user typing three letters got twenty arbitrary records containing them, and `%` or `_` typed into the field acted as live wildcards.

  Rows now come from an `FKLookupStrategy` resolved through the class factory by `<HostEntity>.<Field>`, then `<RelatedEntity>`, then MJ's own default. The default searches the column the user chose with an escaped `LIKE`, prefix matches first (or ranks through `SearchEntity` and hydrates by ID when a field opts into `SearchMode: 'hybrid'`), orders the browse list by the name field, applies the new `EntityField.RelatedEntityFilter` / `RelatedEntityOrderBy` metadata plus `[FKExtraFilter]` / `[FKOrderBy]` inputs — on the engine-cached path too — and leads with the user's last picks for that field, scoped the same way. A strategy can group its rows, give each a second line and chips, veto a pick with the full row it returned, and prefill the create form.

  `@memberjunction/server` is listed because its generated GraphQL schema gains the two columns; the shared `fixed` group would bump it regardless, but the release notes should name it.

  Minor rather than patch: this ships a migration adding two `EntityField` columns.

### Patch Changes

- e1fd4c1: fix: a date-only column renders as its stored calendar day in grids, cards, the record detail panel, aggregates, the aggregate panel, the view-config preview, the IS-A related card and the FK dropdown, not the previous day

  A SQL `date` column arrives as UTC midnight, and every display path except the form field (fixed in #4177) formatted it in the reader's local zone, so a stored 2026-11-20 read as Nov 19 for everyone west of Greenwich and 2026-01-01 read as the previous year. The form and the list disagreed on the same row. `@memberjunction/core` now exports `IsDateOnlySQLType` and `FormatDateOnly`, its own `FormatValue` uses them for `date` types, and the grid, cards, detail panel, entity card and view-config preview branch on the field's declared SQL type. A `datetime` or `datetimeoffset` column is an instant and keeps local rendering with its time. `ng-entity-viewer` also exports `AggregateFieldName` and `AggregateField`, which read the column out of a single-field aggregate such as `MIN(IntakeDate)`, and the aggregate panel gains an optional `Entity` input: with it bound, a date aggregate renders as its day instead of the raw ISO string the wire carries, while a `COUNT` over a date column still renders as the count. A timestamp aggregate that arrives as that ISO string now renders in local time in grid cards rather than as the wire text. In `ng-base-forms`, the IS-A related card and the FK dropdown cells branch on the column's SQL type the same way. Closes MJ#4210.

- 50241c8: fix(ng-entity-viewer): the entity grid's Merge button does something.

  `MergeRecordsRequested` had no subscriber anywhere and the record-merge panel never called `MergeRecords`, so merging was reachable only from Knowledge Hub's duplicate review. The grid view renderer now hosts the panel in `mj-dialog`, lets the user choose which record survives, previews how many linked records would move to it, and merges two selected rows — offered only where the entity allows merge and the user can both update and delete. Fields the ORM will not write (keys, `AllowUpdateAPI = 0`, timestamps) are read-only in the comparison. IS-A records are refused with an explanation, on the client and in `MergeRecords` itself: the merge re-points only the keys that target the merged entity, and the loser's delete would follow the shared key into subtype or parent rows whose references never moved.

  `mj-explorer-entity-data-grid` re-emits the same event rather than leaving a button that does nothing.

- 5df9486: The IS-A related-records side panel (`<mj-isa-related-panel>`) now re-discovers a record's subtypes
  when the form leaves edit mode. Creating a record together with its subtype in one save left the
  panel empty — the record plainly had a Dog, the panel said it had nothing — until the user pressed
  the in-app Refresh. The panel only re-asked on a new `Record` object (which the form deliberately
  does not swap across a save of the same record) or on `Refreshed$` (reached only from the Refresh
  button). Leaving edit mode is the third trigger; on a disjoint hierarchy it walks the in-memory
  `ISAChild` chain and issues no query.
- 1ed606c: A form section now sees every `mj-form-field` rendered inside it, including fields declared in a widget component's own template, so the left rail badges that section when those fields are required-and-empty or fail a save.

  `mj-collapsible-panel` derived a section's counts, and its claim on a failed save's field-named errors, from `@ContentChildren` alone. A content query stops at a component view boundary, so a section whose fields lived inside a projected widget saw none of them: no required-and-empty badge before the save, and no owner for the two field errors after it. The panel now also provides `FORM_SECTION_FIELD_HOST`; every `mj-form-field` injects it optionally and registers on construction, which follows the element injector across any number of view boundaries. A registered field counts only while its element is physically inside the panel, so a field created in an overlay that inherited the panel's injector is not counted against it.

  Two smaller fixes from the same report:
  - The expanded rail now shows failures no section owns on their own row. They were counted only on the collapsed spine, so an expanded rail could look clean over a form the server had just refused.
  - `BaseFormComponent.SaveRecord` no longer logs `Could not save record: Record not found` on every refused save. That line sat after the `if (record)` block with no `else`, so a create that failed validation logged a message pointing at an ID or routing fault. The refusal is already reported through the toast and the fields; the console line now fires only when the form has no record to save, and says so.

- Updated dependencies [38c4a81]
- Updated dependencies [e51296c]
- Updated dependencies [7be1684]
- Updated dependencies [e1fd4c1]
- Updated dependencies [d122a41]
- Updated dependencies [6e6e3f1]
- Updated dependencies [9b5b489]
- Updated dependencies [683f652]
- Updated dependencies [a8be410]
- Updated dependencies [50241c8]
- Updated dependencies [6207578]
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
  - @memberjunction/core-entities@6.2.0-edge.0
  - @memberjunction/core@6.2.0-edge.0
  - @memberjunction/ng-entity-viewer@6.2.0-edge.0
  - @memberjunction/ng-shared-generic@6.2.0-edge.0
  - @memberjunction/ng-base-types@6.2.0-edge.0
  - @memberjunction/ng-code-editor@6.2.0-edge.0
  - @memberjunction/ng-file-storage@6.2.0-edge.0
  - @memberjunction/ng-list-management@6.2.0-edge.0
  - @memberjunction/ng-notifications@6.2.0-edge.0
  - @memberjunction/ng-react@6.2.0-edge.0
  - @memberjunction/ng-record-changes@6.2.0-edge.0
  - @memberjunction/ng-record-tags@6.2.0-edge.0
  - @memberjunction/interactive-component-types@6.2.0-edge.0
  - @memberjunction/ng-markdown@6.2.0-edge.0
  - @memberjunction/ng-ui-components@6.2.0-edge.0
  - @memberjunction/global@6.2.0-edge.0

## 6.1.0

### Minor Changes

- c996a56: Field-Level Security: per-field Read/Update/Create control by role.

  Field security is switched **on or off per entity**, explicitly, via a new
  `Entity.EnableFieldLevelSecurity` flag. Nothing is inferred from whether permission rows happen to
  exist, so adding a rule can never change access on an entity that has not opted in.

  A new `EntityFieldPermission` table holds one row per (field, role) with three independent
  verbs — `ReadAccess`, `UpdateAccess`, `CreateAccess` — each `Allow`, `Deny`, or `No Access`:
  - **`No Access`** is neutral, and the default. It grants nothing and blocks nothing; another
    role's Allow still wins.
  - **`Allow`** grants the action for that role.
  - **`Deny`** wins over everything. One Deny anywhere across the user's roles beats any number of
    Allows.

  **Read is required for Update and Create.** A field a user cannot see is one they cannot change,
  so this is enforced twice: a CHECK constraint refuses the combination within a row, and the
  aggregation clamps it again across roles — because two individually legal rows held by one user
  (role A grants Read+Update, role B denies Read) would otherwise aggregate to write-only access
  that no constraint could see.

  **Turning the flag on is safe.** It snapshots the entity's existing entity-level permissions into
  per-field rows, so enabling changes nothing until an administrator tightens a specific field.
  Turning it off keeps the rows, inactive, so re-enabling does not lose the configuration. Those rows
  maintain themselves: adding a column, granting a role entity access, or dropping either one is
  reconciled automatically, and an administrator's tightening is never overwritten by that process.

  **Nobody is exempt** — no admin bypass, no Owner carve-out, and no exempt account anywhere in
  permission evaluation. That includes the **MJ system user**, the account the server runs its own
  work as: it is not special-cased at runtime, and gets its access from ordinary `Allow` rows
  written for the standard roles it holds. What is protected instead is the CONFIGURATION — a rule
  that _denies_ anything to a role the system user holds is refused, and so is giving that account a
  role which already denies a field. Grants save normally, since they are what the server's own
  access depends on. Restricting that account would matter because its engine caches are
  process-wide, so a partially loaded cache would reach every user; a configuration rule stops that
  somewhere an administrator can see it, rather than behind a bypass that has to be trusted.
  Primary keys, `__mj_` columns, and the security/identity entities can never be restricted.

  Enforcement (server-side and authoritative):
  - **Reads.** Denied columns are stripped from RunView results on both the cache-hit and cache-miss
    paths, and from single-record GraphQL responses.
  - **The audit trail.** `MJ: Record Changes` rows carry another entity's old and new values, and the
    audit entity's own field security is off — so without a dedicated control, anyone with entity read
    on it could read a denied field straight out of the payload, in the default configuration. Each
    row is now projected against **the entity it is about**, resolved per row from its `EntityID`:
    denied keys are dropped from `ChangesJSON` and `FullRecordJSON`, and `ChangesDescription` is
    withheld entirely. Prose cannot be safely redacted — it would leak on the first value that
    appears in an unexpected form — so it is dropped rather than edited, and callers degrade to a
    generic label. Rows are never hidden: a user denied one field still sees that a record changed,
    when, by whom, and which of the fields they may read. It fails closed when the subject entity
    cannot be resolved, including when a query narrows `Fields` such that no `EntityID` reaches the
    projection — otherwise `Fields: ['ChangesJSON']` would be a one-parameter bypass. Payload queries
    in the platform now select `EntityID` alongside; a saved query reading Record Changes directly is
    not projected, for the same reason no `RunQuery` is. On the write side, an update to a Record
    Change from a caller carrying any denial ignores every payload column the client sends and
    reloads the stored values first — a narrowed payload hydrates as an ordinary loaded value and
    save-SQL generation writes every field, so without this a restricted user editing `Comments`
    would silently overwrite the audit payload with the narrowed copy they were shown. Nothing is
    manufactured anywhere in this path: a reader gets the stored value or a strict subset of it, and
    only the stored value is ever persisted.
  - **Caller-written SQL.** A request is rejected if `ExtraFilter`, `OrderBy`, or an `Aggregates`
    expression names a denied field. Without this, `MIN(Salary)` or `Salary > 200000` reads the
    values back without the column ever appearing in a result. `UserSearchString` is not rejected;
    denied fields are simply excluded from the search.
  - **Writes.** A save that changes a field the user cannot update is rejected. Values a client
    sends for fields it cannot read are ignored — such a field was absent from every payload that
    client received, so any value coming back is fabricated by the transport.
  - **Creates.** A value supplied for a field the user may not create is dropped and the column
    takes its default. This never rejects: an error naming the field would confirm it exists and is
    restricted, and silently defaulting is what an unrestricted user gets by leaving it blank.
  - **Typed accessors.** `BaseEntity.Get()` and `.Set()` throw for a field the user cannot read, so
    a restricted field surfaces as a clear failure rather than a silent blank. Entity forms check
    access before rendering, so a denied field is simply not shown.
  - **Direct database connections (SQL Server only).** CodeGen emits column-level `DENY SELECT` on
    base views for roles with an explicit `ReadAccess = 'Deny'` rule on an enabled entity, restricted
    to custom DBA-created roles, and skips any role a service login belongs to. PostgreSQL emits
    nothing — it has no DENY, so Deny-wins cannot be expressed there. See the guide.

  RunView caching is unchanged for everyone else: the server keeps full-width slots shared across
  users and narrows each response at read time, so a permission change takes effect on the next
  metadata refresh without invalidating cached results. Browsers key their own cache on the fields
  the user may see, so tightening access does not leave a stale column on screen.

  Also in this release:
  - **Permission removal now reaches the database.** CodeGen reads live permission state and
    re-asserts it each run, so deleting a permission row actually revokes the grant or deny.
    Previously CodeGen only ever added grants, so a deleted `EntityPermission` row left its `GRANT`
    in place until the view happened to be rebuilt.
  - **Partial entity objects are now safe.** `EntityField` gains a not-loaded marker, set when the
    data an entity was loaded from left a field out. Such fields are skipped on save, are never
    dirty, and are exempt from the required-field check, so the stored value is kept instead of
    being overwritten with a default. This fixes silent data loss when a user edits an unrelated
    field on a record containing columns they cannot read.
  - **`entity_object` requests always fetch every column the user may see**, whether or not the
    query is cacheable. This was already true on the server but not for clients, so a client could
    build a partial entity and write defaults over real data on the next save.
  - **Server-side `BaseEngine` loads now run as the MJ system user**, regardless of which caller
    reached `Config()` first. Engine data is infrastructure: the cache is process-wide and shared by
    every user of the process, so its contents must not depend on the first caller's permissions — one
    carrying entity denials, RLS row scoping, or field denials would otherwise seal a partial cache
    that then serves everyone until restart. The identity is sticky once applied, so a later
    `Config(forceRefresh, someUser)` cannot pull the shared cache back under that user's permissions.
    Restricting what a given user may SEE stays where it belongs, at the point data is served to them.
    Client-side (`ProviderType.Network`) behavior is unchanged. Resolution goes through a new
    ClassFactory seam, `WellKnownUserSource` in `@memberjunction/core`, whose server-side
    implementation answers from `UserCache`; when nothing is registered — a browser, a test, a
    database with no such row — the engine degrades to acting as the caller exactly as before, with a
    once-per-engine-class warning. This is a pre-existing `BaseEngine` defect fixed alongside field
    security rather than because of it: neither depends on the other, though it is what lets the guide
    say engine caches cannot be narrowed by a restricted caller.

  New guide: `guides/FIELD_LEVEL_SECURITY_GUIDE.md`. Read the configuration limits before
  restricting anything. Saved queries are not field-filtered; run access to a query is the grant.

- 8de5f7e: Let a host form own the flow editor's save, and fix the canvas context menu.

  **The flow was never part of the agent form's save.** `InternalSaveRecord` persisted templates, prompts and the agent row; steps and paths were written only by the flow editor's own Save button. That gave one record two save buttons with two failure modes — the form could succeed while the flow failed, leaving an agent that looked saved and step edits that were gone.

  `BaseFormSectionComponent` gains an opt-in contract so a section that owns an editor can join the host's transaction: `HasPendingChanges`, `ContributeToSave(transactionGroup)` and `OnHostSaveCompleted()`. All three are no-ops by default, so existing sections are unaffected. `BaseFormComponent.HasAdditionalUnsavedChanges` (default `false`) feeds the container's `EffectiveIsDirty`, so a form holding unsaved editor state no longer reports itself clean — previously the navigate-away guard would discard those edits without asking.

  `FlowAgentEditorComponent` splits `Save()` into `QueueSaveInto(transactionGroup)` (queue only, caller submits) plus `MarkSaved()`, and exposes `HasUnsavedChanges`. Two new inputs: **`ShowSaveControls`** (default `false`) hides the editor's own Save / Edit / Cancel and its unsaved indicator, for hosts that own persistence — a host that turns it on is declaring it owns its own save; and `CanvasTitle` (`null` hides the toolbar title) for hosts whose chrome already names the record.

  **Context menu fix:** `onContextMenuAction` closed the menu before reading its target, and closing nulls the stored node/connection. Every branch then tested those now-null fields and fell through, so right-click **Remove and Edit both did nothing** — for nodes and connections alike, with the menu closing on click making it look like the action had been taken. The target is now captured before the menu closes, and the undo entry is pushed only once a target is confirmed, so a no-op action no longer leaves a phantom step in the undo stack. Covered by 7 regression tests, 6 of which fail against the old ordering.

- 7b4abe7: Form chrome membership is a five-layer stack: CodeGen, app inclusions (Primary / More / None), the Auto ranker, install overlay (`MJ: Form Chrome Rules`), and user rail order. Policy may decorate labels and icons only.
- 051e0ff: L3 Form Chrome Rules can now pin an admin Title on a related entity or contribution. The column is nullable and keyed by RelatedEntityID / ContributionKey, so a site-specific rail label ("Pmts") survives an OpenApp upgrade that changes the shipped DisplayName. Custom forms that hide related entities also stop inventing leftover More groups for unbaked relationships.
- 95fc3e6: Ship generated-form chrome: a budgeted related-role ranker (not all-in-More), accordion More as a quiet overflow footer (not a fake panel), left-nav More folder, user move in/out of More via Manage Sections, Layout auto / left-nav, optional BaseFormPolicy, and Entity / Entity Relationship visualization. Metadata JSONType bags on Entity / EntityRelationship.Configuration back the ranker.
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

- a2e4e09: Honor L1 `inclusion` on form contributions. Primary contributions (Overview) are their own rail items and sort in a lead band before Details. The left-nav only applies a persisted user section order — the generated form.sections fallback no longer parks Overview after baked related grids.
- a8ba8b7: fix(ng-base-forms): when a date field holds a value the date editor cannot display, show a warning beside the empty input instead of a blank box that reads as "no date". Previously an unreadable stored value looked identical to an empty field, and saving the record silently wrote NULL over it.
- 815b9bc: feat(storage,core,forms): ephemeral staged binary upload pipeline, polymorphic related collections, and file record viewer
  - **Storage & Server**:
    - Implement Tier 2 ephemeral staged raw binary upload pipeline (UploadTokenManager, POST /media/upload-stage, CreateUploadStageToken mutation, UploadStorageFile token consumption).
    - Add single-use cryptographic token security, user identity ownership binding, automated TTL eviction, and memory bounds.
    - Sanitize paths/filenames and add X-Content-Type-Options: nosniff to /media endpoints.
  - **Core & ORM**:
    - Add support for polymorphic IS-A subtypes in RelatedRecordCollection and dirty state preservation across relationship chains.
    - Support IEntityConfiguration and entity hierarchy traversal.
  - **Angular & UI**:
    - Add 3-tier upload pipeline in RecordAttachmentsComponent with real-time wire progress.
    - Add dedicated MJ: Files custom record viewer form component in ng-core-entity-forms.
    - Add attachment count badges to base form container and toolbar.
    - Add ResizeObserver lifecycle handling to Gantt chart and OpenNewEntityRecord in SharedService.

- 69f2bf2: `mj-explorer-entity-data-grid` now forwards the inner grid's toolbar chrome (`ShowToolbar`, `ShowSearch`, and the `Show*Button` / `ShowRecycleBin` flags) so a related list can hide New, search, refresh, export, or the whole bar without losing the rest.
- 2d14c62: Add Image, Color, and JSON to EntityField.ExtendedType. Forms render an image thumbnail (including inline base64 / data URIs) with an edit-mode upload capped at the field's MaxLength, a color swatch + hex editor, and a pretty-printed JSON textarea. Entity-viewer grid/cards/timeline key image cells off ExtendedType rather than field-name heuristics. PhotoURL, LogoURL, and ImageURL are reclassified to Image with AutoUpdateExtendedType locked so CodeGen cannot overwrite them.
- 05865ea: feat(angular): introduce `@memberjunction/ng-hierarchy-tree` visual hierarchy component and wire 15 core entity form hierarchy panels
  - **`@memberjunction/ng-hierarchy-tree`**: Reusable D3-based interactive visual hierarchy and taxonomy tree component with smooth pan/zoom, dynamic primary key metadata extraction, real-time path search and ancestor branch auto-expansion, subtree focus, cancelable lifecycle events, and `--mj-*` design token theming.
  - **`@memberjunction/ng-core-entity-forms`**: Adds 15 visual hierarchy form panels in the `after-related` slot for self-referencing and category entities in MJ Core (`AI Agent Categories`, `AI Prompt Categories`, `Action Categories`, `Dashboard Categories`, `Query Categories`, `Tags`, `Projects`, `Content Items`, `File Categories`, `List Categories`, `Record Process Categories`, `Skills`, `Template Categories`, `Test Suites`, `User View Categories`).
  - **`@memberjunction/ng-gantt`**: Polish host height layout on `MJGanttChartComponent`.

- 2e4786e: feat(ng-base-forms): a form contribution can declare `leadsWhenUnsaved` so a NEW record opens on it rather than on the first first-class group. An unsaved record already declines to restore a stored rail position; without this it falls through to the lead group, which is usually a summary — and a summary of a record with no data is a page of blanks the user must look past to find where typing starts. Opt-in per form: any form that declares nothing behaves exactly as before.
- ac6755c: New entity records no longer restore or persist the left-nav active section from the last saved record of the same entity.
- 73c853b: Collapsed form chrome rail stays a 36px spine (min-width no longer leaks from the expanded band). Expanded width is user-resizable and persisted per entity.
- 142cf2a: Scope `LoadFormChromeRules`' read to the provider it was handed.

  The function resolves `md = provider ?? Metadata.Provider` and checks the entity is in that provider's metadata — then ran the actual query through `new RunView()`, which binds the **global** provider. In a multi-provider app that validated against the caller's provider and read from a different one, so a form could be handed another environment's chrome rules, or none, depending on which provider happened to be global at the time. The `provider` parameter was effectively decorative for the read.

  Now `RunView.FromMetadataProvider(md)`, so the check and the read use one provider. Single-provider apps are unaffected — there `md` _is_ the global provider.

  This also clears the repo's `ui-layers` adopted-standard error, which had been failing the `adopted standards` gate on every PR that merged `next`.

- e635378: Form contributions: registered BaseFormPanel metadata can claim a related-entity grid or replace a named field panel (hero that is not a collapsible panel). Last-wins by Priority. The container fills in DisplayInForm relationships the template did not bake. CodeGen output is unchanged.
- de66f54: fix(ng-base-forms): a `date` column is a calendar day, not an instant. Read mode formatted date-only fields with a local-time formatter, so a stored 2026-11-20 rendered as 11/19/2026 for anyone west of Greenwich while edit mode showed the 20th. Date-only fields now render the stored day in the reader's locale format; `datetime` / `datetimeoffset` fields are unchanged and still render as local time.
- 48ae81e: feat(ng-base-forms): form sections now say WHICH one holds unsaved edits or invalid input. Every `mj-collapsible-panel` derives live section indicators from the `mj-form-field`s it projects — an amber dot when a field on a saved record is modified (the same dot the field shows after its label) and a red count when a field is invalid or required-and-empty in edit mode (the same conditions that paint the field's underline red) — and the left-nav rail, the More folder, the collapsed rail spine, and accordion headers render them. Failed-save errors with a graph-path `Source` (`Lines[2].Amount`) route to the panel that owns the collection (declare `ValidationSources` when the path name differs from the `SectionKey`) and are never matched on the trailing field name, so a child failure cannot land on the header; errors no section claims stay in the whole-form total. Custom sections supply counts for non-field content through the new `[Indicators]` input, or implement `FormSectionIndicatorSource` and register with the new container-provided `FormSectionIndicatorCoordinator`. Closes #3962.
- 26046d8: Add a read-mode form toolbar Refresh button that reloads the current record from the database in place and broadcasts to already-visible related-entity grids, the IS-A side panel, and custom form panels.
- 44ac084: Hide the form toolbar expand-all / collapse-all buttons in left-nav and right-nav chrome. They only apply to accordion panels.
- aff9886: Left-nav record forms: render the **Details** rail item's field panels as one card instead of loose label/value rows floating on the page background. The left-nav "no accordion chrome" rules were written for a single related grid (the rail label is its header); Details shows every field panel under one rail item, so the container now tags them `mj-chrome-details` (+ `-first` / `-last` on the visual edges, following section display order) and the CSS draws them as segments of a single surface with no per-section headers.

  Also: the left-nav rail's items now scroll on their own when a form has more rail items than fit the viewport (they sit in a `.mj-forms-chrome-rail-items` wrapper with `overflow-y: auto`); before, the overflow was clipped by the panels container and the bottom items were unreachable. The pin / collapse toolbar above them stays fixed.

- 6e98173: Left-nav form chrome can collapse to a thin current-section strip. Pin is the default and is stored per user per entity; unpinned rails hide again after you pick another section.
- 0869c24: Left-nav rail marks the current section the way the rest of Explorer nav does: muted idle items, brand-tinted selected row, and a 3px leading bar. `aria-current="page"` is set on the active item.
- aa9006b: Stop left-nav rail items from jumping when a section is selected: keep the previous first-class order across chrome re-resolves. Related-entity leftover height no longer stretches a custom widget's first child (the section header) to 100%, which parked titles mid-column.
- a76cf28: Left-nav related grids size to their rows (capped) instead of filling leftover flex space, so a form header no longer collapses the grid body to zero.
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

- 9b6fb5b: Rail section labels show a native tooltip with the full name only when the text is clipped.
- 14bc0b2: Forms: the section rail now refreshes when Edit mode or Show Empty Fields changes.

  A panel whose fields are all blank gets the `mj-panel-empty` host class in read-only mode, and `domPanelSnapshots()` deliberately skips those panels so the rail doesn't advertise an empty section. The panel itself recomputes live, but `scheduleChromeResolve()` only ran on structural changes (content children, slot remounts, chrome rules, section reorder) — never when field visibility changed. So once a section dropped out of the rail while read-only, switching to Edit brought the panel back but left its nav entry missing until something else forced a resolve.

  `MjRecordFormContainerComponent` now watches the effective Edit-mode and Show-Empty-Fields values in `ngDoCheck` and re-resolves the rail when either flips. Watching the values rather than hooking `OnEditModeChange` matters because the toolbar is not the only writer: `SaveRecord()` and `CancelEdit()` call `EndEditMode()` straight on the form component and never reach that handler, so a save used to leave the reverse staleness behind. The existing resolve is already debounced through a zero-delay timer, so a change to both flags in one tick still costs one resolve.

- 394d276: Declare @angular/\* peer dependencies as ranges (^21.1.3) instead of exact pins across all Angular library packages. Peer declarations are compatibility claims, not install instructions: the exact pins falsely claimed incompatibility with every other Angular 21.x build, produced 502 peer-resolution errors under strict pnpm workspaces, and structurally blocked Angular security patches behind a full republish. Installed versions remain pinned by consuming apps and the era platform manifest; dependencies/devDependencies keep their exact pins.
- 2a0262d: Give left-nav related grids 5px under the last row so the bottom border is not clipped, without a visible gap above the grid edge.
- 7a98676: Related-entity grid heights now budget the real rendered chrome: a reserve for AG Grid's horizontal scrollbar (which was clipping the last row mid-glyph whenever columns overflowed), the measured 49px toolbar and header rows, and the 4px of wrapper borders. Fixes both the clipped row and the needless vertical scrollbar on grids whose rows all fit.
- 6ef741e: Related left-nav grids hug toolbar + header + rows with no 200px floor. Optional MaxHeight (default 560) caps the box so AG Grid scrolls inside; omit it to grow with the rows.
- 75ca6f8: Fix a `fit-content` / related-entity grid clipping its last row when its columns are wider than the container (#4223).

  `RelatedGridHeightPx` budgets toolbar + header + rows + pad and hands that height to AG Grid, which lays its horizontal scrollbar out _inside_ the box — so whenever the columns overflow, the scrollbar (15px on classic-scrollbar platforms) is taken out of the row area and the last row is sliced. With one row the data row lost roughly half its height.
  - `RelatedGridHeightPx(rowCount, maxHeight, scrollbarPx?)` gains a third parameter for the measured scrollbar height. A measurement replaces the fixed `RELATED_GRID_HSCROLLBAR_PX` reserve that #4245 introduced (0 releases it entirely; a real bar is budgeted exactly), never past `maxHeight`. A caller that omits it keeps #4245's fixed reserve, so every existing call site's result is unchanged.
  - `<mj-explorer-entity-data-grid>` measures the allowance from the DOM instead of assuming it: the height AG Grid's fake horizontal scroller (`.ag-body-horizontal-scroll`) takes in the flow, and 0 when it is collapsed or absolutely positioned (overlay scrollbars, which draw over the rows and take no space). The measurement runs two frames after each data load (after AG Grid's own layout frame) and again whenever the host or the scroller resizes, so a scrollbar that appears or disappears as the panel narrows or widens is budgeted or released without a reload.
  - The chrome constants are the live-measured set #4245 landed (toolbar 49, header 49, wrapper borders 4, bottom pad 2, empty body 56); this change adds the measured scrollbar on top rather than a second set of numbers.

- 84f276e: Related-entity grids prefill every join field on a new child record and persist those defaults on the new-record URL (`/record/:entity/new?NewRecordValues=...`) so the link survives refresh and deeplink.

  Left-nav related grids (including slot-mounted contributions) fill leftover column height and report their row-count badge: SetSectionRowCount upserts unknown section keys, contribution hosts are display:contents so they participate in the flex column, and accordion pixel heights are not applied while the rail is showing the panel.

  Section search matches contribution titles (Orders) in both accordion and left-nav, keeps the rail visible when only one group hits, and does not treat chrome-hidden panels as non-matches.

- 7fcdc2d: A save refused by a server-side `ValidateAsync()` now highlights the offending field(s) in the form — red border plus the inline message — exactly as a synchronous `Validate()` refusal does, instead of only toasting. `ResolverBase` write refusals carry `extensions.validationErrors` (and `SaveEntityGraphOperation` a `ValidationErrors` output) beside the unchanged message; `GraphQLDataProvider` rehydrates them into `LatestResult.Errors`; `BaseFormComponent` publishes both refusal kinds through one path; `mj-form-field` keeps a server-reported error visible on a field the user had already edited until they edit it again. Errors with no field source stay toast-only.

  A `ValidateAsync()` that runs in the browser benefits too: its refusal used to surface as a bare "Error saving record" toast (that path leaves `LatestResult.Message` empty), and now highlights the field the same way. The client's `LatestResult.CompleteMessage` carries the refusal text once — the provider marks the result when its `Message` already renders the rehydrated `Errors`.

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
- Updated dependencies [deea1a3]
- Updated dependencies [1d2ffd4]
- Updated dependencies [c09c818]
- Updated dependencies [711c208]
- Updated dependencies [e2ad3c0]
- Updated dependencies [c581b4f]
- Updated dependencies [d79fe39]
- Updated dependencies [e9c5b90]
- Updated dependencies [2412415]
- Updated dependencies [06ccfb2]
- Updated dependencies [9699d0e]
- Updated dependencies [394d276]
- Updated dependencies [78ea840]
- Updated dependencies [43f9133]
- Updated dependencies [469461a]
- Updated dependencies [08829f5]
- Updated dependencies [815b9bc]
- Updated dependencies [2cc08e1]
- Updated dependencies [a5f92d2]
- Updated dependencies [2d14c62]
- Updated dependencies [394d276]
- Updated dependencies [c996a56]
- Updated dependencies [394d276]
- Updated dependencies [de6eb14]
- Updated dependencies [38d4482]
- Updated dependencies [052b4c7]
- Updated dependencies [51017a5]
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
- Updated dependencies [e93f221]
- Updated dependencies [8288711]
- Updated dependencies [10cbc60]
- Updated dependencies [be0bdb2]
- Updated dependencies [9b9e5a4]
- Updated dependencies [f544a93]
- Updated dependencies [d26e202]
- Updated dependencies [48ff99f]
- Updated dependencies [076fa5d]
- Updated dependencies [9f73528]
- Updated dependencies [68b9cf0]
- Updated dependencies [85a8f15]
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
- Updated dependencies [5c6e36c]
- Updated dependencies [d078c54]
- Updated dependencies [7fcdc2d]
- Updated dependencies [15319b4]
- Updated dependencies [d0a2a55]
- Updated dependencies [b46330e]
- Updated dependencies [4b1257f]
- Updated dependencies [ca4feb4]
- Updated dependencies [1c0d586]
  - @memberjunction/ng-shared-generic@6.1.0
  - @memberjunction/ng-ui-components@6.1.0
  - @memberjunction/ng-entity-viewer@6.1.0
  - @memberjunction/global@6.1.0
  - @memberjunction/core@6.1.0
  - @memberjunction/core-entities@6.1.0
  - @memberjunction/ng-base-types@6.1.0
  - @memberjunction/ng-code-editor@6.1.0
  - @memberjunction/ng-file-storage@6.1.0
  - @memberjunction/ng-list-management@6.1.0
  - @memberjunction/ng-markdown@6.1.0
  - @memberjunction/ng-notifications@6.1.0
  - @memberjunction/ng-react@6.1.0
  - @memberjunction/ng-record-changes@6.1.0
  - @memberjunction/ng-record-tags@6.1.0
  - @memberjunction/interactive-component-types@6.1.0

## 6.1.0-edge.7

### Minor Changes

- c996a56: Field-Level Security: per-field Read/Update/Create control by role.

  Field security is switched **on or off per entity**, explicitly, via a new
  `Entity.EnableFieldLevelSecurity` flag. Nothing is inferred from whether permission rows happen to
  exist, so adding a rule can never change access on an entity that has not opted in.

  A new `EntityFieldPermission` table holds one row per (field, role) with three independent
  verbs — `ReadAccess`, `UpdateAccess`, `CreateAccess` — each `Allow`, `Deny`, or `No Access`:
  - **`No Access`** is neutral, and the default. It grants nothing and blocks nothing; another
    role's Allow still wins.
  - **`Allow`** grants the action for that role.
  - **`Deny`** wins over everything. One Deny anywhere across the user's roles beats any number of
    Allows.

  **Read is required for Update and Create.** A field a user cannot see is one they cannot change,
  so this is enforced twice: a CHECK constraint refuses the combination within a row, and the
  aggregation clamps it again across roles — because two individually legal rows held by one user
  (role A grants Read+Update, role B denies Read) would otherwise aggregate to write-only access
  that no constraint could see.

  **Turning the flag on is safe.** It snapshots the entity's existing entity-level permissions into
  per-field rows, so enabling changes nothing until an administrator tightens a specific field.
  Turning it off keeps the rows, inactive, so re-enabling does not lose the configuration. Those rows
  maintain themselves: adding a column, granting a role entity access, or dropping either one is
  reconciled automatically, and an administrator's tightening is never overwritten by that process.

  **Nobody is exempt** — no admin bypass, no Owner carve-out, and no exempt account anywhere in
  permission evaluation. That includes the **MJ system user**, the account the server runs its own
  work as: it is not special-cased at runtime, and gets its access from ordinary `Allow` rows
  written for the standard roles it holds. What is protected instead is the CONFIGURATION — a rule
  that _denies_ anything to a role the system user holds is refused, and so is giving that account a
  role which already denies a field. Grants save normally, since they are what the server's own
  access depends on. Restricting that account would matter because its engine caches are
  process-wide, so a partially loaded cache would reach every user; a configuration rule stops that
  somewhere an administrator can see it, rather than behind a bypass that has to be trusted.
  Primary keys, `__mj_` columns, and the security/identity entities can never be restricted.

  Enforcement (server-side and authoritative):
  - **Reads.** Denied columns are stripped from RunView results on both the cache-hit and cache-miss
    paths, and from single-record GraphQL responses.
  - **The audit trail.** `MJ: Record Changes` rows carry another entity's old and new values, and the
    audit entity's own field security is off — so without a dedicated control, anyone with entity read
    on it could read a denied field straight out of the payload, in the default configuration. Each
    row is now projected against **the entity it is about**, resolved per row from its `EntityID`:
    denied keys are dropped from `ChangesJSON` and `FullRecordJSON`, and `ChangesDescription` is
    withheld entirely. Prose cannot be safely redacted — it would leak on the first value that
    appears in an unexpected form — so it is dropped rather than edited, and callers degrade to a
    generic label. Rows are never hidden: a user denied one field still sees that a record changed,
    when, by whom, and which of the fields they may read. It fails closed when the subject entity
    cannot be resolved, including when a query narrows `Fields` such that no `EntityID` reaches the
    projection — otherwise `Fields: ['ChangesJSON']` would be a one-parameter bypass. Payload queries
    in the platform now select `EntityID` alongside; a saved query reading Record Changes directly is
    not projected, for the same reason no `RunQuery` is. On the write side, an update to a Record
    Change from a caller carrying any denial ignores every payload column the client sends and
    reloads the stored values first — a narrowed payload hydrates as an ordinary loaded value and
    save-SQL generation writes every field, so without this a restricted user editing `Comments`
    would silently overwrite the audit payload with the narrowed copy they were shown. Nothing is
    manufactured anywhere in this path: a reader gets the stored value or a strict subset of it, and
    only the stored value is ever persisted.
  - **Caller-written SQL.** A request is rejected if `ExtraFilter`, `OrderBy`, or an `Aggregates`
    expression names a denied field. Without this, `MIN(Salary)` or `Salary > 200000` reads the
    values back without the column ever appearing in a result. `UserSearchString` is not rejected;
    denied fields are simply excluded from the search.
  - **Writes.** A save that changes a field the user cannot update is rejected. Values a client
    sends for fields it cannot read are ignored — such a field was absent from every payload that
    client received, so any value coming back is fabricated by the transport.
  - **Creates.** A value supplied for a field the user may not create is dropped and the column
    takes its default. This never rejects: an error naming the field would confirm it exists and is
    restricted, and silently defaulting is what an unrestricted user gets by leaving it blank.
  - **Typed accessors.** `BaseEntity.Get()` and `.Set()` throw for a field the user cannot read, so
    a restricted field surfaces as a clear failure rather than a silent blank. Entity forms check
    access before rendering, so a denied field is simply not shown.
  - **Direct database connections (SQL Server only).** CodeGen emits column-level `DENY SELECT` on
    base views for roles with an explicit `ReadAccess = 'Deny'` rule on an enabled entity, restricted
    to custom DBA-created roles, and skips any role a service login belongs to. PostgreSQL emits
    nothing — it has no DENY, so Deny-wins cannot be expressed there. See the guide.

  RunView caching is unchanged for everyone else: the server keeps full-width slots shared across
  users and narrows each response at read time, so a permission change takes effect on the next
  metadata refresh without invalidating cached results. Browsers key their own cache on the fields
  the user may see, so tightening access does not leave a stale column on screen.

  Also in this release:
  - **Permission removal now reaches the database.** CodeGen reads live permission state and
    re-asserts it each run, so deleting a permission row actually revokes the grant or deny.
    Previously CodeGen only ever added grants, so a deleted `EntityPermission` row left its `GRANT`
    in place until the view happened to be rebuilt.
  - **Partial entity objects are now safe.** `EntityField` gains a not-loaded marker, set when the
    data an entity was loaded from left a field out. Such fields are skipped on save, are never
    dirty, and are exempt from the required-field check, so the stored value is kept instead of
    being overwritten with a default. This fixes silent data loss when a user edits an unrelated
    field on a record containing columns they cannot read.
  - **`entity_object` requests always fetch every column the user may see**, whether or not the
    query is cacheable. This was already true on the server but not for clients, so a client could
    build a partial entity and write defaults over real data on the next save.
  - **Server-side `BaseEngine` loads now run as the MJ system user**, regardless of which caller
    reached `Config()` first. Engine data is infrastructure: the cache is process-wide and shared by
    every user of the process, so its contents must not depend on the first caller's permissions — one
    carrying entity denials, RLS row scoping, or field denials would otherwise seal a partial cache
    that then serves everyone until restart. The identity is sticky once applied, so a later
    `Config(forceRefresh, someUser)` cannot pull the shared cache back under that user's permissions.
    Restricting what a given user may SEE stays where it belongs, at the point data is served to them.
    Client-side (`ProviderType.Network`) behavior is unchanged. Resolution goes through a new
    ClassFactory seam, `WellKnownUserSource` in `@memberjunction/core`, whose server-side
    implementation answers from `UserCache`; when nothing is registered — a browser, a test, a
    database with no such row — the engine degrades to acting as the caller exactly as before, with a
    once-per-engine-class warning. This is a pre-existing `BaseEngine` defect fixed alongside field
    security rather than because of it: neither depends on the other, though it is what lets the guide
    say engine caches cannot be narrowed by a restricted caller.

  New guide: `guides/FIELD_LEVEL_SECURITY_GUIDE.md`. Read the configuration limits before
  restricting anything. Saved queries are not field-filtered; run access to a query is the grant.

### Patch Changes

- 7fcdc2d: A save refused by a server-side `ValidateAsync()` now highlights the offending field(s) in the form — red border plus the inline message — exactly as a synchronous `Validate()` refusal does, instead of only toasting. `ResolverBase` write refusals carry `extensions.validationErrors` (and `SaveEntityGraphOperation` a `ValidationErrors` output) beside the unchanged message; `GraphQLDataProvider` rehydrates them into `LatestResult.Errors`; `BaseFormComponent` publishes both refusal kinds through one path; `mj-form-field` keeps a server-reported error visible on a field the user had already edited until they edit it again. Errors with no field source stay toast-only.

  A `ValidateAsync()` that runs in the browser benefits too: its refusal used to surface as a bare "Error saving record" toast (that path leaves `LatestResult.Message` empty), and now highlights the field the same way. The client's `LatestResult.CompleteMessage` carries the refusal text once — the provider marks the result when its `Message` already renders the rehydrated `Errors`.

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
  - @memberjunction/ng-entity-viewer@6.1.0-edge.7
  - @memberjunction/ng-ui-components@6.1.0-edge.7
  - @memberjunction/global@6.1.0-edge.7
  - @memberjunction/ng-base-types@6.1.0-edge.7
  - @memberjunction/ng-code-editor@6.1.0-edge.7
  - @memberjunction/ng-file-storage@6.1.0-edge.7
  - @memberjunction/ng-list-management@6.1.0-edge.7
  - @memberjunction/ng-notifications@6.1.0-edge.7
  - @memberjunction/ng-react@6.1.0-edge.7
  - @memberjunction/ng-record-changes@6.1.0-edge.7
  - @memberjunction/ng-record-tags@6.1.0-edge.7
  - @memberjunction/ng-shared-generic@6.1.0-edge.7
  - @memberjunction/interactive-component-types@6.1.0-edge.7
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

- a8ba8b7: fix(ng-base-forms): when a date field holds a value the date editor cannot display, show a warning beside the empty input instead of a blank box that reads as "no date". Previously an unreadable stored value looked identical to an empty field, and saving the record silently wrote NULL over it.
- 2d14c62: Add Image, Color, and JSON to EntityField.ExtendedType. Forms render an image thumbnail (including inline base64 / data URIs) with an edit-mode upload capped at the field's MaxLength, a color swatch + hex editor, and a pretty-printed JSON textarea. Entity-viewer grid/cards/timeline key image cells off ExtendedType rather than field-name heuristics. PhotoURL, LogoURL, and ImageURL are reclassified to Image with AutoUpdateExtendedType locked so CodeGen cannot overwrite them.
- 2e4786e: feat(ng-base-forms): a form contribution can declare `leadsWhenUnsaved` so a NEW record opens on it rather than on the first first-class group. An unsaved record already declines to restore a stored rail position; without this it falls through to the lead group, which is usually a summary — and a summary of a record with no data is a page of blanks the user must look past to find where typing starts. Opt-in per form: any form that declares nothing behaves exactly as before.
- de66f54: fix(ng-base-forms): a `date` column is a calendar day, not an instant. Read mode formatted date-only fields with a local-time formatter, so a stored 2026-11-20 rendered as 11/19/2026 for anyone west of Greenwich while edit mode showed the 20th. Date-only fields now render the stored day in the reader's locale format; `datetime` / `datetimeoffset` fields are unchanged and still render as local time.
- 48ae81e: feat(ng-base-forms): form sections now say WHICH one holds unsaved edits or invalid input. Every `mj-collapsible-panel` derives live section indicators from the `mj-form-field`s it projects — an amber dot when a field on a saved record is modified (the same dot the field shows after its label) and a red count when a field is invalid or required-and-empty in edit mode (the same conditions that paint the field's underline red) — and the left-nav rail, the More folder, the collapsed rail spine, and accordion headers render them. Failed-save errors with a graph-path `Source` (`Lines[2].Amount`) route to the panel that owns the collection (declare `ValidationSources` when the path name differs from the `SectionKey`) and are never matched on the trailing field name, so a child failure cannot land on the header; errors no section claims stay in the whole-form total. Custom sections supply counts for non-field content through the new `[Indicators]` input, or implement `FormSectionIndicatorSource` and register with the new container-provided `FormSectionIndicatorCoordinator`. Closes #3962.
- aff9886: Left-nav record forms: render the **Details** rail item's field panels as one card instead of loose label/value rows floating on the page background. The left-nav "no accordion chrome" rules were written for a single related grid (the rail label is its header); Details shows every field panel under one rail item, so the container now tags them `mj-chrome-details` (+ `-first` / `-last` on the visual edges, following section display order) and the CSS draws them as segments of a single surface with no per-section headers.

  Also: the left-nav rail's items now scroll on their own when a form has more rail items than fit the viewport (they sit in a `.mj-forms-chrome-rail-items` wrapper with `overflow-y: auto`); before, the overflow was clipped by the panels container and the bottom items were unreachable. The pin / collapse toolbar above them stays fixed.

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

- 14bc0b2: Forms: the section rail now refreshes when Edit mode or Show Empty Fields changes.

  A panel whose fields are all blank gets the `mj-panel-empty` host class in read-only mode, and `domPanelSnapshots()` deliberately skips those panels so the rail doesn't advertise an empty section. The panel itself recomputes live, but `scheduleChromeResolve()` only ran on structural changes (content children, slot remounts, chrome rules, section reorder) — never when field visibility changed. So once a section dropped out of the rail while read-only, switching to Edit brought the panel back but left its nav entry missing until something else forced a resolve.

  `MjRecordFormContainerComponent` now watches the effective Edit-mode and Show-Empty-Fields values in `ngDoCheck` and re-resolves the rail when either flips. Watching the values rather than hooking `OnEditModeChange` matters because the toolbar is not the only writer: `SaveRecord()` and `CancelEdit()` call `EndEditMode()` straight on the form component and never reach that handler, so a save used to leave the reverse staleness behind. The existing resolve is already debounced through a zero-delay timer, so a change to both flags in one tick still costs one resolve.

- 7a98676: Related-entity grid heights now budget the real rendered chrome: a reserve for AG Grid's horizontal scrollbar (which was clipping the last row mid-glyph whenever columns overflowed), the measured 49px toolbar and header rows, and the 4px of wrapper borders. Fixes both the clipped row and the needless vertical scrollbar on grids whose rows all fit.
- 75ca6f8: Fix a `fit-content` / related-entity grid clipping its last row when its columns are wider than the container (#4223).

  `RelatedGridHeightPx` budgets toolbar + header + rows + pad and hands that height to AG Grid, which lays its horizontal scrollbar out _inside_ the box — so whenever the columns overflow, the scrollbar (15px on classic-scrollbar platforms) is taken out of the row area and the last row is sliced. With one row the data row lost roughly half its height.
  - `RelatedGridHeightPx(rowCount, maxHeight, scrollbarPx?)` gains a third parameter for the measured scrollbar height. A measurement replaces the fixed `RELATED_GRID_HSCROLLBAR_PX` reserve that #4245 introduced (0 releases it entirely; a real bar is budgeted exactly), never past `maxHeight`. A caller that omits it keeps #4245's fixed reserve, so every existing call site's result is unchanged.
  - `<mj-explorer-entity-data-grid>` measures the allowance from the DOM instead of assuming it: the height AG Grid's fake horizontal scroller (`.ag-body-horizontal-scroll`) takes in the flow, and 0 when it is collapsed or absolutely positioned (overlay scrollbars, which draw over the rows and take no space). The measurement runs two frames after each data load (after AG Grid's own layout frame) and again whenever the host or the scroller resizes, so a scrollbar that appears or disappears as the panel narrows or widens is budgeted or released without a reload.
  - The chrome constants are the live-measured set #4245 landed (toolbar 49, header 49, wrapper borders 4, bottom pad 2, empty body 56); this change adds the measured scrollbar on top rather than a second set of numbers.

- Updated dependencies [2c826f7]
- Updated dependencies [b915983]
- Updated dependencies [b7819d2]
- Updated dependencies [c1fea88]
- Updated dependencies [197fdf8]
- Updated dependencies [67e4c9e]
- Updated dependencies [4c1de04]
- Updated dependencies [0d3094c]
- Updated dependencies [0ec1980]
- Updated dependencies [e9c5b90]
- Updated dependencies [78ea840]
- Updated dependencies [43f9133]
- Updated dependencies [469461a]
- Updated dependencies [2cc08e1]
- Updated dependencies [2d14c62]
- Updated dependencies [38d4482]
- Updated dependencies [51017a5]
- Updated dependencies [8d880cc]
- Updated dependencies [6485ef0]
- Updated dependencies [b954812]
- Updated dependencies [e9e9873]
- Updated dependencies [10cbc60]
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
  - @memberjunction/ng-code-editor@6.1.0-edge.6
  - @memberjunction/ng-entity-viewer@6.1.0-edge.6
  - @memberjunction/ng-file-storage@6.1.0-edge.6
  - @memberjunction/ng-list-management@6.1.0-edge.6
  - @memberjunction/ng-markdown@6.1.0-edge.6
  - @memberjunction/ng-notifications@6.1.0-edge.6
  - @memberjunction/ng-react@6.1.0-edge.6
  - @memberjunction/ng-record-changes@6.1.0-edge.6
  - @memberjunction/ng-record-tags@6.1.0-edge.6
  - @memberjunction/ng-shared-generic@6.1.0-edge.6
  - @memberjunction/ng-ui-components@6.1.0-edge.6
  - @memberjunction/core@6.1.0-edge.6
  - @memberjunction/global@6.1.0-edge.6
  - @memberjunction/interactive-component-types@6.1.0-edge.6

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
- Updated dependencies [e93f221]
- Updated dependencies [23c2521]
- Updated dependencies [5fc861f]
- Updated dependencies [905820a]
  - @memberjunction/ng-shared-generic@6.1.0-edge.5
  - @memberjunction/core-entities@6.1.0-edge.5
  - @memberjunction/core@6.1.0-edge.5
  - @memberjunction/global@6.1.0-edge.5
  - @memberjunction/ng-ui-components@6.1.0-edge.5
  - @memberjunction/ng-markdown@6.1.0-edge.5
  - @memberjunction/ng-entity-viewer@6.1.0-edge.5
  - @memberjunction/ng-file-storage@6.1.0-edge.5
  - @memberjunction/ng-list-management@6.1.0-edge.5
  - @memberjunction/ng-record-changes@6.1.0-edge.5
  - @memberjunction/ng-record-tags@6.1.0-edge.5
  - @memberjunction/ng-base-types@6.1.0-edge.5
  - @memberjunction/ng-code-editor@6.1.0-edge.5
  - @memberjunction/ng-notifications@6.1.0-edge.5
  - @memberjunction/ng-react@6.1.0-edge.5
  - @memberjunction/interactive-component-types@6.1.0-edge.5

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
  - @memberjunction/ng-base-types@6.1.0-edge.4
  - @memberjunction/ng-code-editor@6.1.0-edge.4
  - @memberjunction/ng-entity-viewer@6.1.0-edge.4
  - @memberjunction/ng-file-storage@6.1.0-edge.4
  - @memberjunction/ng-list-management@6.1.0-edge.4
  - @memberjunction/ng-notifications@6.1.0-edge.4
  - @memberjunction/ng-react@6.1.0-edge.4
  - @memberjunction/ng-record-changes@6.1.0-edge.4
  - @memberjunction/ng-record-tags@6.1.0-edge.4
  - @memberjunction/ng-shared-generic@6.1.0-edge.4
  - @memberjunction/interactive-component-types@6.1.0-edge.4
  - @memberjunction/ng-markdown@6.1.0-edge.4
  - @memberjunction/ng-ui-components@6.1.0-edge.4

## 6.1.0-edge.3

### Minor Changes

- 7b4abe7: Form chrome membership is a five-layer stack: CodeGen, app inclusions (Primary / More / None), the Auto ranker, install overlay (`MJ: Form Chrome Rules`), and user rail order. Policy may decorate labels and icons only.
- 051e0ff: L3 Form Chrome Rules can now pin an admin Title on a related entity or contribution. The column is nullable and keyed by RelatedEntityID / ContributionKey, so a site-specific rail label ("Pmts") survives an OpenApp upgrade that changes the shipped DisplayName. Custom forms that hide related entities also stop inventing leftover More groups for unbaked relationships.
- 95fc3e6: Ship generated-form chrome: a budgeted related-role ranker (not all-in-More), accordion More as a quiet overflow footer (not a fake panel), left-nav More folder, user move in/out of More via Manage Sections, Layout auto / left-nav, optional BaseFormPolicy, and Entity / Entity Relationship visualization. Metadata JSONType bags on Entity / EntityRelationship.Configuration back the ranker.
- 6ecfaa0: Relationship `UI.sortKey` orders first-class related rail items after Details. Hug-height related grids use a top-aligned inline empty state. Left-nav labels cap at 200px and show the full title on hover.

### Patch Changes

- a2e4e09: Honor L1 `inclusion` on form contributions. Primary contributions (Overview) are their own rail items and sort in a lead band before Details. The left-nav only applies a persisted user section order — the generated form.sections fallback no longer parks Overview after baked related grids.
- 815b9bc: feat(storage,core,forms): ephemeral staged binary upload pipeline, polymorphic related collections, and file record viewer
  - **Storage & Server**:
    - Implement Tier 2 ephemeral staged raw binary upload pipeline (UploadTokenManager, POST /media/upload-stage, CreateUploadStageToken mutation, UploadStorageFile token consumption).
    - Add single-use cryptographic token security, user identity ownership binding, automated TTL eviction, and memory bounds.
    - Sanitize paths/filenames and add X-Content-Type-Options: nosniff to /media endpoints.
  - **Core & ORM**:
    - Add support for polymorphic IS-A subtypes in RelatedRecordCollection and dirty state preservation across relationship chains.
    - Support IEntityConfiguration and entity hierarchy traversal.
  - **Angular & UI**:
    - Add 3-tier upload pipeline in RecordAttachmentsComponent with real-time wire progress.
    - Add dedicated MJ: Files custom record viewer form component in ng-core-entity-forms.
    - Add attachment count badges to base form container and toolbar.
    - Add ResizeObserver lifecycle handling to Gantt chart and OpenNewEntityRecord in SharedService.

- 69f2bf2: `mj-explorer-entity-data-grid` now forwards the inner grid's toolbar chrome (`ShowToolbar`, `ShowSearch`, and the `Show*Button` / `ShowRecycleBin` flags) so a related list can hide New, search, refresh, export, or the whole bar without losing the rest.
- 05865ea: feat(angular): introduce `@memberjunction/ng-hierarchy-tree` visual hierarchy component and wire 15 core entity form hierarchy panels
  - **`@memberjunction/ng-hierarchy-tree`**: Reusable D3-based interactive visual hierarchy and taxonomy tree component with smooth pan/zoom, dynamic primary key metadata extraction, real-time path search and ancestor branch auto-expansion, subtree focus, cancelable lifecycle events, and `--mj-*` design token theming.
  - **`@memberjunction/ng-core-entity-forms`**: Adds 15 visual hierarchy form panels in the `after-related` slot for self-referencing and category entities in MJ Core (`AI Agent Categories`, `AI Prompt Categories`, `Action Categories`, `Dashboard Categories`, `Query Categories`, `Tags`, `Projects`, `Content Items`, `File Categories`, `List Categories`, `Record Process Categories`, `Skills`, `Template Categories`, `Test Suites`, `User View Categories`).
  - **`@memberjunction/ng-gantt`**: Polish host height layout on `MJGanttChartComponent`.

- ac6755c: New entity records no longer restore or persist the left-nav active section from the last saved record of the same entity.
- 73c853b: Collapsed form chrome rail stays a 36px spine (min-width no longer leaks from the expanded band). Expanded width is user-resizable and persisted per entity.
- 142cf2a: Scope `LoadFormChromeRules`' read to the provider it was handed.

  The function resolves `md = provider ?? Metadata.Provider` and checks the entity is in that provider's metadata — then ran the actual query through `new RunView()`, which binds the **global** provider. In a multi-provider app that validated against the caller's provider and read from a different one, so a form could be handed another environment's chrome rules, or none, depending on which provider happened to be global at the time. The `provider` parameter was effectively decorative for the read.

  Now `RunView.FromMetadataProvider(md)`, so the check and the read use one provider. Single-provider apps are unaffected — there `md` _is_ the global provider.

  This also clears the repo's `ui-layers` adopted-standard error, which had been failing the `adopted standards` gate on every PR that merged `next`.

- e635378: Form contributions: registered BaseFormPanel metadata can claim a related-entity grid or replace a named field panel (hero that is not a collapsible panel). Last-wins by Priority. The container fills in DisplayInForm relationships the template did not bake. CodeGen output is unchanged.
- 26046d8: Add a read-mode form toolbar Refresh button that reloads the current record from the database in place and broadcasts to already-visible related-entity grids, the IS-A side panel, and custom form panels.
- 44ac084: Hide the form toolbar expand-all / collapse-all buttons in left-nav and right-nav chrome. They only apply to accordion panels.
- 6e98173: Left-nav form chrome can collapse to a thin current-section strip. Pin is the default and is stored per user per entity; unpinned rails hide again after you pick another section.
- 0869c24: Left-nav rail marks the current section the way the rest of Explorer nav does: muted idle items, brand-tinted selected row, and a 3px leading bar. `aria-current="page"` is set on the active item.
- aa9006b: Stop left-nav rail items from jumping when a section is selected: keep the previous first-class order across chrome re-resolves. Related-entity leftover height no longer stretches a custom widget's first child (the section header) to 100%, which parked titles mid-column.
- a76cf28: Left-nav related grids size to their rows (capped) instead of filling leftover flex space, so a form header no longer collapses the grid body to zero.
- 9b6fb5b: Rail section labels show a native tooltip with the full name only when the text is clipped.
- 2a0262d: Give left-nav related grids 5px under the last row so the bottom border is not clipped, without a visible gap above the grid edge.
- 6ef741e: Related left-nav grids hug toolbar + header + rows with no 200px floor. Optional MaxHeight (default 560) caps the box so AG Grid scrolls inside; omit it to grow with the rows.
- 84f276e: Related-entity grids prefill every join field on a new child record and persist those defaults on the new-record URL (`/record/:entity/new?NewRecordValues=...`) so the link survives refresh and deeplink.

  Left-nav related grids (including slot-mounted contributions) fill leftover column height and report their row-count badge: SetSectionRowCount upserts unknown section keys, contribution hosts are display:contents so they participate in the flex column, and accordion pixel heights are not applied while the rail is showing the panel.

  Section search matches contribution titles (Orders) in both accordion and left-nav, keeps the rail visible when only one group hits, and does not treat chrome-hidden panels as non-matches.

- Updated dependencies [834f8d7]
- Updated dependencies [07cb22e]
- Updated dependencies [deea1a3]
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
- Updated dependencies [b46330e]
- Updated dependencies [4b1257f]
  - @memberjunction/global@6.1.0-edge.3
  - @memberjunction/core@6.1.0-edge.3
  - @memberjunction/core-entities@6.1.0-edge.3
  - @memberjunction/ng-code-editor@6.1.0-edge.3
  - @memberjunction/ng-base-types@6.1.0-edge.3
  - @memberjunction/ng-file-storage@6.1.0-edge.3
  - @memberjunction/ng-notifications@6.1.0-edge.3
  - @memberjunction/ng-entity-viewer@6.1.0-edge.3
  - @memberjunction/ng-ui-components@6.1.0-edge.3
  - @memberjunction/ng-list-management@6.1.0-edge.3
  - @memberjunction/ng-react@6.1.0-edge.3
  - @memberjunction/ng-record-changes@6.1.0-edge.3
  - @memberjunction/ng-record-tags@6.1.0-edge.3
  - @memberjunction/ng-shared-generic@6.1.0-edge.3
  - @memberjunction/interactive-component-types@6.1.0-edge.3
  - @memberjunction/ng-markdown@6.1.0-edge.3

## 6.1.0-edge.2

### Minor Changes

- 8de5f7e: Let a host form own the flow editor's save, and fix the canvas context menu.

  **The flow was never part of the agent form's save.** `InternalSaveRecord` persisted templates, prompts and the agent row; steps and paths were written only by the flow editor's own Save button. That gave one record two save buttons with two failure modes — the form could succeed while the flow failed, leaving an agent that looked saved and step edits that were gone.

  `BaseFormSectionComponent` gains an opt-in contract so a section that owns an editor can join the host's transaction: `HasPendingChanges`, `ContributeToSave(transactionGroup)` and `OnHostSaveCompleted()`. All three are no-ops by default, so existing sections are unaffected. `BaseFormComponent.HasAdditionalUnsavedChanges` (default `false`) feeds the container's `EffectiveIsDirty`, so a form holding unsaved editor state no longer reports itself clean — previously the navigate-away guard would discard those edits without asking.

  `FlowAgentEditorComponent` splits `Save()` into `QueueSaveInto(transactionGroup)` (queue only, caller submits) plus `MarkSaved()`, and exposes `HasUnsavedChanges`. Two new inputs: **`ShowSaveControls`** (default `false`) hides the editor's own Save / Edit / Cancel and its unsaved indicator, for hosts that own persistence — a host that turns it on is declaring it owns its own save; and `CanvasTitle` (`null` hides the toolbar title) for hosts whose chrome already names the record.

  **Context menu fix:** `onContextMenuAction` closed the menu before reading its target, and closing nulls the stored node/connection. Every branch then tested those now-null fields and fell through, so right-click **Remove and Edit both did nothing** — for nodes and connections alike, with the menu closing on click making it look like the action had been taken. The target is now captured before the menu closes, and the undo entry is pushed only once a target is confirmed, so a no-op action no longer leaves a phantom step in the undo stack. Covered by 7 regression tests, 6 of which fail against the old ordering.

### Patch Changes

- Updated dependencies [255d506]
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
  - @memberjunction/global@6.1.0-edge.2
  - @memberjunction/core@6.1.0-edge.2
  - @memberjunction/ng-base-types@6.1.0-edge.2
  - @memberjunction/ng-code-editor@6.1.0-edge.2
  - @memberjunction/ng-entity-viewer@6.1.0-edge.2
  - @memberjunction/ng-list-management@6.1.0-edge.2
  - @memberjunction/ng-notifications@6.1.0-edge.2
  - @memberjunction/ng-react@6.1.0-edge.2
  - @memberjunction/ng-record-changes@6.1.0-edge.2
  - @memberjunction/ng-record-tags@6.1.0-edge.2
  - @memberjunction/ng-shared-generic@6.1.0-edge.2
  - @memberjunction/interactive-component-types@6.1.0-edge.2
  - @memberjunction/ng-markdown@6.1.0-edge.2
  - @memberjunction/ng-ui-components@6.1.0-edge.2

## 6.1.0-edge.1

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
  - @memberjunction/ng-entity-viewer@6.1.0-edge.1
  - @memberjunction/core@6.1.0-edge.1
  - @memberjunction/core-entities@6.1.0-edge.1
  - @memberjunction/ng-base-types@6.1.0-edge.1
  - @memberjunction/ng-code-editor@6.1.0-edge.1
  - @memberjunction/ng-list-management@6.1.0-edge.1
  - @memberjunction/ng-markdown@6.1.0-edge.1
  - @memberjunction/ng-notifications@6.1.0-edge.1
  - @memberjunction/ng-record-changes@6.1.0-edge.1
  - @memberjunction/ng-record-tags@6.1.0-edge.1
  - @memberjunction/ng-shared-generic@6.1.0-edge.1
  - @memberjunction/ng-react@6.1.0-edge.1
  - @memberjunction/interactive-component-types@6.1.0-edge.1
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
- Updated dependencies [5c6e36c]
  - @memberjunction/ng-ui-components@6.1.0-edge.0
  - @memberjunction/ng-entity-viewer@6.1.0-edge.0
  - @memberjunction/ng-list-management@6.1.0-edge.0
  - @memberjunction/ng-markdown@6.1.0-edge.0
  - @memberjunction/ng-record-changes@6.1.0-edge.0
  - @memberjunction/core-entities@6.1.0-edge.0
  - @memberjunction/core@6.1.0-edge.0
  - @memberjunction/ng-react@6.1.0-edge.0
  - @memberjunction/interactive-component-types@6.1.0-edge.0
  - @memberjunction/ng-record-tags@6.1.0-edge.0
  - @memberjunction/ng-base-types@6.1.0-edge.0
  - @memberjunction/ng-code-editor@6.1.0-edge.0
  - @memberjunction/ng-notifications@6.1.0-edge.0
  - @memberjunction/ng-shared-generic@6.1.0-edge.0
  - @memberjunction/global@6.1.0-edge.0

## 6.0.0

### Patch Changes

- Updated dependencies [a2670a9]
  - @memberjunction/core@6.0.0
  - @memberjunction/ng-base-types@6.0.0
  - @memberjunction/ng-code-editor@6.0.0
  - @memberjunction/ng-entity-viewer@6.0.0
  - @memberjunction/ng-list-management@6.0.0
  - @memberjunction/ng-notifications@6.0.0
  - @memberjunction/ng-react@6.0.0
  - @memberjunction/ng-record-changes@6.0.0
  - @memberjunction/ng-record-tags@6.0.0
  - @memberjunction/ng-shared-generic@6.0.0
  - @memberjunction/interactive-component-types@6.0.0
  - @memberjunction/core-entities@6.0.0
  - @memberjunction/ng-markdown@6.0.0
  - @memberjunction/ng-ui-components@6.0.0
  - @memberjunction/global@6.0.0

## 5.51.0

### Patch Changes

- Updated dependencies [a8fc549]
  - @memberjunction/core@5.51.0
  - @memberjunction/ng-react@5.51.0
  - @memberjunction/ng-base-types@5.51.0
  - @memberjunction/ng-code-editor@5.51.0
  - @memberjunction/ng-entity-viewer@5.51.0
  - @memberjunction/ng-list-management@5.51.0
  - @memberjunction/ng-notifications@5.51.0
  - @memberjunction/ng-record-changes@5.51.0
  - @memberjunction/ng-record-tags@5.51.0
  - @memberjunction/ng-shared-generic@5.51.0
  - @memberjunction/interactive-component-types@5.51.0
  - @memberjunction/core-entities@5.51.0
  - @memberjunction/ng-markdown@5.51.0
  - @memberjunction/ng-ui-components@5.51.0
  - @memberjunction/global@5.51.0

## 5.50.0

### Patch Changes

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
  - @memberjunction/ng-entity-viewer@5.50.0
  - @memberjunction/ng-base-types@5.50.0
  - @memberjunction/ng-code-editor@5.50.0
  - @memberjunction/ng-list-management@5.50.0
  - @memberjunction/ng-notifications@5.50.0
  - @memberjunction/ng-react@5.50.0
  - @memberjunction/ng-record-changes@5.50.0
  - @memberjunction/ng-record-tags@5.50.0
  - @memberjunction/ng-shared-generic@5.50.0
  - @memberjunction/interactive-component-types@5.50.0
  - @memberjunction/ng-markdown@5.50.0
  - @memberjunction/ng-ui-components@5.50.0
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
  - @memberjunction/ng-entity-viewer@5.49.0
  - @memberjunction/ng-list-management@5.49.0
  - @memberjunction/ng-markdown@5.49.0
  - @memberjunction/ng-record-changes@5.49.0
  - @memberjunction/ng-record-tags@5.49.0
  - @memberjunction/ng-shared-generic@5.49.0
  - @memberjunction/ng-ui-components@5.49.0
  - @memberjunction/ng-base-types@5.49.0
  - @memberjunction/ng-code-editor@5.49.0
  - @memberjunction/ng-notifications@5.49.0
  - @memberjunction/ng-react@5.49.0
  - @memberjunction/interactive-component-types@5.49.0

## 5.48.0

### Minor Changes

- bda123a: Lists performance overhaul + bug fixes. Read path: the custom List form paginates its Items section (100/page) and resolves member display names in one batched `IN` query per page instead of one query per item (a 1,000-member list drops from ~1,000 requests to 3); the Lists Browse/My Lists dashboards and the Add-to-List panel compute per-list counts via batched count_only queries instead of downloading every List Detail row; single-list-detail export filters membership server-side via a vwListDetails subquery instead of a client-built giant IN clause. Write path: client-side removals batch through TransactionGroups; server-side ListOperations bulk insert/remove and the "Add Records to List" action run with bounded concurrency (10 in-flight) while preserving per-record error isolation. ListSource switches to keyset (AfterKey) pagination with legacy Offset-cursor resume support. DB migration dedupes ListDetail in-place (keeping the oldest row per pair), adds a UNIQUE composite (ListID, RecordID) index that covers the duplicate-check predicate and closes the concurrent-add race, and drops the redundant single-column ListID index. Bug fixes: Add Records dialog spinner never cleared without a user click (missing change-detection after async loads, fixed in both the List form and single-list-detail); the List form's open-record button did nothing; silently-skipped duplicate adds now surface in a result toast (new optional `summary` on `ListManagementResult`). Also: Browse favorites filter persists as a server-side user preference; entities without a NameField now display and search on a sensible fallback field (`ID — value`, new `GetRecordDisplayField` helper); set-operation membership loads and operand pickers carry defensive MaxRows caps with truncation flagging.

### Patch Changes

- Updated dependencies [09e1b4b]
- Updated dependencies [bda123a]
- Updated dependencies [f613d0d]
  - @memberjunction/core@5.48.0
  - @memberjunction/ng-list-management@5.48.0
  - @memberjunction/core-entities@5.48.0
  - @memberjunction/ng-base-types@5.48.0
  - @memberjunction/ng-code-editor@5.48.0
  - @memberjunction/ng-entity-viewer@5.48.0
  - @memberjunction/ng-notifications@5.48.0
  - @memberjunction/ng-react@5.48.0
  - @memberjunction/ng-record-changes@5.48.0
  - @memberjunction/ng-record-tags@5.48.0
  - @memberjunction/ng-shared-generic@5.48.0
  - @memberjunction/interactive-component-types@5.48.0
  - @memberjunction/ng-markdown@5.48.0
  - @memberjunction/ng-ui-components@5.48.0
  - @memberjunction/global@5.48.0

## 5.47.0

### Patch Changes

- Updated dependencies [b216f2b]
  - @memberjunction/core@5.47.0
  - @memberjunction/ng-base-types@5.47.0
  - @memberjunction/ng-code-editor@5.47.0
  - @memberjunction/ng-entity-viewer@5.47.0
  - @memberjunction/ng-list-management@5.47.0
  - @memberjunction/ng-notifications@5.47.0
  - @memberjunction/ng-react@5.47.0
  - @memberjunction/ng-record-changes@5.47.0
  - @memberjunction/ng-record-tags@5.47.0
  - @memberjunction/ng-shared-generic@5.47.0
  - @memberjunction/interactive-component-types@5.47.0
  - @memberjunction/core-entities@5.47.0
  - @memberjunction/ng-markdown@5.47.0
  - @memberjunction/ng-ui-components@5.47.0
  - @memberjunction/global@5.47.0

## 5.46.0

### Patch Changes

- Updated dependencies [d526470]
- Updated dependencies [84fa44c]
- Updated dependencies [33741fc]
- Updated dependencies [ef3e802]
  - @memberjunction/core@5.46.0
  - @memberjunction/core-entities@5.46.0
  - @memberjunction/ng-base-types@5.46.0
  - @memberjunction/ng-code-editor@5.46.0
  - @memberjunction/ng-entity-viewer@5.46.0
  - @memberjunction/ng-list-management@5.46.0
  - @memberjunction/ng-notifications@5.46.0
  - @memberjunction/ng-react@5.46.0
  - @memberjunction/ng-record-changes@5.46.0
  - @memberjunction/ng-record-tags@5.46.0
  - @memberjunction/ng-shared-generic@5.46.0
  - @memberjunction/interactive-component-types@5.46.0
  - @memberjunction/ng-markdown@5.46.0
  - @memberjunction/ng-ui-components@5.46.0
  - @memberjunction/global@5.46.0

## 5.45.1

### Patch Changes

- @memberjunction/ng-list-management@5.45.1
- @memberjunction/ng-notifications@5.45.1
- @memberjunction/ng-react@5.45.1
- @memberjunction/ng-record-tags@5.45.1
- @memberjunction/ng-entity-viewer@5.45.1
- @memberjunction/ng-record-changes@5.45.1
- @memberjunction/ng-base-types@5.45.1
- @memberjunction/ng-code-editor@5.45.1
- @memberjunction/ng-markdown@5.45.1
- @memberjunction/ng-shared-generic@5.45.1
- @memberjunction/ng-ui-components@5.45.1
- @memberjunction/interactive-component-types@5.45.1
- @memberjunction/core@5.45.1
- @memberjunction/core-entities@5.45.1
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
  - @memberjunction/ng-base-types@5.45.0
  - @memberjunction/ng-code-editor@5.45.0
  - @memberjunction/ng-entity-viewer@5.45.0
  - @memberjunction/ng-list-management@5.45.0
  - @memberjunction/ng-notifications@5.45.0
  - @memberjunction/ng-react@5.45.0
  - @memberjunction/ng-record-changes@5.45.0
  - @memberjunction/ng-record-tags@5.45.0
  - @memberjunction/ng-shared-generic@5.45.0
  - @memberjunction/interactive-component-types@5.45.0
  - @memberjunction/ng-markdown@5.45.0

## 5.44.0

### Patch Changes

- 0476455: Migrate inline empty-state placeholders to the canonical `<mj-empty-state>` component across Explorer and Generic Angular packages (UI-consistency objective O4), wiring the component into the packages that needed it (and adding `@memberjunction/ng-ui-components` as a dependency where missing). Also fixes reset-filter CTA correctness in three picker dialogs (sub-agent selector, add-action, action gallery) where the handler cleared only a subset of the active filter dimensions, and refines the UI adoption measurement script with a transparent three-tier empty-state count (raw widened → non-placeholder false-positives → wrappers-around-migrated → genuine).
- 9f96357: Fix MJ Explorer view configuration (#2974): "Visible Columns" edits now reflect in the grid (the grid view type is backed by the canonical UserView.GridState rather than a divergent per-view-type copy), and the "Manage Columns" toolbar item now opens the config panel instead of doing nothing. Embedded/related-entity grids (custom-form and list-detail) suppress the column chooser since they aren't saved User Views.
- Updated dependencies [3633fbb]
- Updated dependencies [1367fbb]
- Updated dependencies [5396d90]
- Updated dependencies [e84c85b]
- Updated dependencies [f8be8a0]
- Updated dependencies [7279819]
- Updated dependencies [d44e430]
- Updated dependencies [6f74b17]
- Updated dependencies [1e5e449]
- Updated dependencies [be5ab50]
- Updated dependencies [aa9102d]
- Updated dependencies [2f926df]
- Updated dependencies [0476455]
- Updated dependencies [9f96357]
- Updated dependencies [863a10d]
- Updated dependencies [2f9b863]
  - @memberjunction/core-entities@5.44.0
  - @memberjunction/core@5.44.0
  - @memberjunction/global@5.44.0
  - @memberjunction/ng-entity-viewer@5.44.0
  - @memberjunction/ng-ui-components@5.44.0
  - @memberjunction/ng-record-tags@5.44.0
  - @memberjunction/ng-list-management@5.44.0
  - @memberjunction/ng-record-changes@5.44.0
  - @memberjunction/ng-notifications@5.44.0
  - @memberjunction/ng-react@5.44.0
  - @memberjunction/ng-base-types@5.44.0
  - @memberjunction/ng-code-editor@5.44.0
  - @memberjunction/ng-shared-generic@5.44.0
  - @memberjunction/ng-markdown@5.44.0
  - @memberjunction/interactive-component-types@5.44.0

## 5.43.0

### Patch Changes

- a975e3d: Eliminate React linter form-lifecycle false positives and guard against no-op saves in the interactive form component.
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
  - @memberjunction/ng-base-types@5.43.0
  - @memberjunction/ng-code-editor@5.43.0
  - @memberjunction/ng-entity-viewer@5.43.0
  - @memberjunction/ng-list-management@5.43.0
  - @memberjunction/ng-notifications@5.43.0
  - @memberjunction/ng-react@5.43.0
  - @memberjunction/ng-record-changes@5.43.0
  - @memberjunction/ng-record-tags@5.43.0
  - @memberjunction/ng-shared-generic@5.43.0
  - @memberjunction/interactive-component-types@5.43.0
  - @memberjunction/ng-markdown@5.43.0

## 5.42.0

### Patch Changes

- Updated dependencies [313c1c5]
- Updated dependencies [9b9b484]
- Updated dependencies [2f225e4]
- Updated dependencies [6d970cd]
- Updated dependencies [ccaf49b]
- Updated dependencies [0fa3cbc]
- Updated dependencies [da5a3dd]
  - @memberjunction/ng-ui-components@5.42.0
  - @memberjunction/core@5.42.0
  - @memberjunction/core-entities@5.42.0
  - @memberjunction/ng-entity-viewer@5.42.0
  - @memberjunction/global@5.42.0
  - @memberjunction/ng-list-management@5.42.0
  - @memberjunction/ng-record-changes@5.42.0
  - @memberjunction/ng-record-tags@5.42.0
  - @memberjunction/ng-base-types@5.42.0
  - @memberjunction/ng-code-editor@5.42.0
  - @memberjunction/ng-notifications@5.42.0
  - @memberjunction/ng-react@5.42.0
  - @memberjunction/ng-shared-generic@5.42.0
  - @memberjunction/interactive-component-types@5.42.0
  - @memberjunction/ng-markdown@5.42.0

## 5.41.0

### Minor Changes

- 4b3fb9d: Add Skip entity-form support: #entity mentions in conversations, interactive-form host wiring, and reusable form-field components

### Patch Changes

- Updated dependencies [8fd6f59]
- Updated dependencies [2e48d1a]
- Updated dependencies [cd6c5f0]
- Updated dependencies [133dfa7]
- Updated dependencies [8c8b658]
- Updated dependencies [659ee5b]
- Updated dependencies [cc604aa]
- Updated dependencies [15b743b]
- Updated dependencies [a5f5472]
- Updated dependencies [ddaa30e]
  - @memberjunction/core@5.41.0
  - @memberjunction/core-entities@5.41.0
  - @memberjunction/ng-react@5.41.0
  - @memberjunction/ng-notifications@5.41.0
  - @memberjunction/ng-base-types@5.41.0
  - @memberjunction/ng-code-editor@5.41.0
  - @memberjunction/ng-entity-viewer@5.41.0
  - @memberjunction/ng-list-management@5.41.0
  - @memberjunction/ng-record-changes@5.41.0
  - @memberjunction/ng-record-tags@5.41.0
  - @memberjunction/ng-shared-generic@5.41.0
  - @memberjunction/interactive-component-types@5.41.0
  - @memberjunction/ng-markdown@5.41.0
  - @memberjunction/ng-ui-components@5.41.0
  - @memberjunction/global@5.41.0

## 5.40.2

### Patch Changes

- @memberjunction/ng-base-types@5.40.2
- @memberjunction/ng-code-editor@5.40.2
- @memberjunction/ng-entity-viewer@5.40.2
- @memberjunction/ng-list-management@5.40.2
- @memberjunction/ng-markdown@5.40.2
- @memberjunction/ng-notifications@5.40.2
- @memberjunction/ng-react@5.40.2
- @memberjunction/ng-record-changes@5.40.2
- @memberjunction/ng-record-tags@5.40.2
- @memberjunction/ng-shared-generic@5.40.2
- @memberjunction/ng-ui-components@5.40.2
- @memberjunction/interactive-component-types@5.40.2
- @memberjunction/core@5.40.2
- @memberjunction/core-entities@5.40.2
- @memberjunction/global@5.40.2

## 5.40.1

### Patch Changes

- Updated dependencies [e50381b]
  - @memberjunction/core@5.40.1
  - @memberjunction/ng-base-types@5.40.1
  - @memberjunction/ng-code-editor@5.40.1
  - @memberjunction/ng-entity-viewer@5.40.1
  - @memberjunction/ng-list-management@5.40.1
  - @memberjunction/ng-notifications@5.40.1
  - @memberjunction/ng-react@5.40.1
  - @memberjunction/ng-record-changes@5.40.1
  - @memberjunction/ng-record-tags@5.40.1
  - @memberjunction/ng-shared-generic@5.40.1
  - @memberjunction/interactive-component-types@5.40.1
  - @memberjunction/core-entities@5.40.1
  - @memberjunction/ng-markdown@5.40.1
  - @memberjunction/ng-ui-components@5.40.1
  - @memberjunction/global@5.40.1

## 5.40.0

### Patch Changes

- Updated dependencies [804f9f6]
- Updated dependencies [73bb233]
- Updated dependencies [43e6c0f]
- Updated dependencies [253a188]
  - @memberjunction/core@5.40.0
  - @memberjunction/core-entities@5.40.0
  - @memberjunction/ng-entity-viewer@5.40.0
  - @memberjunction/ng-base-types@5.40.0
  - @memberjunction/ng-code-editor@5.40.0
  - @memberjunction/ng-list-management@5.40.0
  - @memberjunction/ng-notifications@5.40.0
  - @memberjunction/ng-react@5.40.0
  - @memberjunction/ng-record-changes@5.40.0
  - @memberjunction/ng-record-tags@5.40.0
  - @memberjunction/ng-shared-generic@5.40.0
  - @memberjunction/interactive-component-types@5.40.0
  - @memberjunction/ng-markdown@5.40.0
  - @memberjunction/ng-ui-components@5.40.0
  - @memberjunction/global@5.40.0

## 5.39.0

### Minor Changes

- 4bc6fb4: feat(forms): FK dropdown scope picker, per-user persistence, and a centralized search-highlight theme token

  Enhancements to `<mj-form-field>`'s foreign-key autocomplete in `@memberjunction/ng-base-forms`:
  - **Search-field scope picker** — a pill (shown only while focused) lets the user
    choose which related-entity field the dropdown searches: the Name field by
    default, any shown column, or other searchable fields like ID. Exactly one
    targeted `LIKE` (DB) or one in-memory scan (cached) — never all columns.
  - **Configurable visible columns** — an eye toggle per field shows/hides it as a
    grid column, letting users surface normally-hidden fields (e.g. ID) or drop
    defaults.
  - **Per-user persistence** via a new `LinkedFieldOptionsStore` (backed by
    `UserInfoEngine`, one settings key): search scope, sort column/direction,
    column widths, and visible-column set are remembered per (entity, FK field).
    Nothing is written unless the user customizes.
  - **Column resize** — drag a header's edge; widths persist.
  - Plus polish: muted (theme-token) search highlight, fixed whitespace clipping in
    highlighted cells, body-portal render-timing fix for cached fields, and a
    scope/column menu that overlays the results list.

  Design-token addition in `@memberjunction/ng-shared-generic`: new semantic
  `--mj-search-highlight-bg` / `--mj-search-highlight-text` tokens (light + dark) so
  the typed-query `<mark>` highlight is muted and theme-controlled in one place.

  Also migrates the remaining primitive token usages in `ng-base-forms` CSS to
  semantic tokens (package is now 100% semantic tokens), and adds
  `STANDALONE_USAGE.md` documenting how to use these components as general-purpose
  data-bindable controls outside the forms architecture.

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

- ae74fd5: Auto-detect and render Markdown/HTML in long-text form fields. `MjFormFieldComponent`
  now honors an explicit `EntityField.ExtendedType` (`Markdown`/`HTML`/`Code`) and, when it
  is null, runs lightweight client-side content detection on eligible long-text fields
  (TS-type string with `MaxLength >= 255` or unlimited — generic across SQL Server/PostgreSQL).
  Read mode renders `<mj-markdown>` for Markdown, DOMPurify-sanitized `[innerHTML]` for HTML
  (via the new `mjSafeRichHtml` pipe — see below), and a read-only `<mj-code-editor>` for code;
  edit mode uses `<mj-code-editor>` with syntax highlighting for non-plain modes (mode frozen at
  edit entry), while plain fields keep the existing textbox/textarea.

  Widens the `EntityFieldExtendedType` union and the `CK_EntityField_ExtendedType` CHECK
  constraint to include `Markdown` and `HTML` (migration included — run CodeGen after applying
  to regenerate `EntityFieldEntity` types and metadata).

  Adds a reusable, dependency-free `detectRichTextFormat(value, maxScanLength?)` text classifier
  to `@memberjunction/global` (defaults to scanning the first 500 characters) so any consumer can
  sniff Markdown/HTML/plain content.

  Adds reusable safe-HTML rendering to `@memberjunction/ng-shared-generic`: a `PurifyRichTextHtml()`
  function and an `mjSafeRichHtml` pure pipe backed by DOMPurify (HTML + SVG profiles). Unlike
  Angular's built-in `[innerHTML]` sanitizer (which strips all SVG and inline styles), this keeps
  safe inline SVG and richer markup while still removing `<script>`, `on*` handlers, and
  `javascript:`/`data:` URLs — so it's safe for untrusted content yet renders richer HTML. Any
  Angular component can use `[innerHTML]="value | mjSafeRichHtml"`.

### Patch Changes

- 3c53858: feat(forms): inline "create new" from FK fields (event-based) + fold Allow\*API into entity permissions

  When the related record you need isn't in a foreign-key dropdown, you can now create it
  inline. A sticky "➕ Create …" footer (always visible at the bottom of the dropdown,
  prefilled with whatever you typed) requests creation; the new record is auto-selected into
  the field once saved. Gated on create permission + a new `@Input() AllowFKCreate` (default
  true); surface configurable via `@Input() FKCreatePresentation: 'dialog' | 'slide-in'`.

  **`@memberjunction/ng-base-forms`** — the Generic FK field stays generic: it only _emits_ a
  new `create-related` `FormNavigationEvent` (carrying the entity, prefill `NewRecordValues`,
  preferred presentation, provider, and a `Complete(record)` callback). It does **not** open
  the form itself — that would couple a generic component to the app-level form presenter.

  **`@memberjunction/ng-explorer-core`** — `SingleRecordComponent` handles the new
  `create-related` event: opens the related entity's form via `MJFormPresenterService`
  (dialog/slide-in, prefilled), then calls `event.Complete(savedRecord)` so the field selects it.

  **`@memberjunction/core`** — `EntityInfo.GetUserPermisions()` now folds the entity's
  `Allow{Create,Update,Delete}API` flags into the corresponding `Can*` results. An API-driven
  action requires both a role grant **and** the entity allowing that action at all, so a user
  can no longer be reported as able to create/update/delete records of an entity whose API for
  that action is disabled. (Read is unchanged — it has no `Allow*API` flag.)

- Updated dependencies [361eb4c]
- Updated dependencies [f4bf584]
- Updated dependencies [bd95e83]
- Updated dependencies [3c53858]
- Updated dependencies [4bc6fb4]
- Updated dependencies [3b29882]
- Updated dependencies [db4addf]
- Updated dependencies [0f9acba]
- Updated dependencies [5b4102c]
- Updated dependencies [ae74fd5]
- Updated dependencies [1b0f355]
- Updated dependencies [9bc2916]
- Updated dependencies [34fe6d1]
- Updated dependencies [a101a34]
  - @memberjunction/core@5.39.0
  - @memberjunction/ng-ui-components@5.39.0
  - @memberjunction/ng-shared-generic@5.39.0
  - @memberjunction/ng-record-changes@5.39.0
  - @memberjunction/ng-record-tags@5.39.0
  - @memberjunction/ng-entity-viewer@5.39.0
  - @memberjunction/core-entities@5.39.0
  - @memberjunction/ng-markdown@5.39.0
  - @memberjunction/global@5.39.0
  - @memberjunction/ng-base-types@5.39.0
  - @memberjunction/ng-code-editor@5.39.0
  - @memberjunction/ng-list-management@5.39.0
  - @memberjunction/ng-notifications@5.39.0
  - @memberjunction/ng-react@5.39.0
  - @memberjunction/interactive-component-types@5.39.0

## 5.38.0

### Minor Changes

- 30f598d: Two intertwined deliverables in one PR: the autotag-website overhaul, plus a new dynamic forms-extension architecture (`BaseFormPanel` slot system) that lets consumers extend generated entity forms without the heavyweight custom-form override pattern.

  ## Autotag website crawler overhaul

  Fixes the long-standing "only crawls the seed page" symptom and adds first-class run budgets, a streaming pipeline, and per-source UI knobs.

  **Fixes**
  - `AutotagWebsite` now respects `MaxDepth` out of the box — the recursive crawler was previously gated on a flag that defaulted to falsy, so most sources only ever scraped the start URL. Class-level defaults are now `MaxDepth=2`, `CrawlSitesInLowerLevelDomain=true`, `CrawlOtherSitesInTopLevelDomain=false`.
  - Change-detection (the "is this page changed?" short-circuit) was rewritten to fetch each URL once instead of two or three times, hash the **extracted body text** (not raw HTML — eliminates spurious "changed" verdicts from CSRF tokens / build hashes / server timestamps), and scope the dedup query to the current `ContentSourceID` (a 404 boilerplate from one site no longer masks real pages on another).
  - `visitedURLs` state is now reset per content source — was leaking across sources and silently deduping legitimate URLs.
  - Conservative URL normalization (strip fragment, collapse trailing slash, sort query params; path case preserved per RFC 3986) so common variants dedupe correctly.
  - Several smaller bugs: `URLPattern` regex now applied in the shallow path too, `Number.isFinite` guard prevents NaN-cascade in the depth check.

  **Features**
  - **Streaming pipeline.** `ExtractTextAndProcessWithLLM` now accepts `AsyncIterable<MJContentItemEntity>` in addition to arrays. The website crawler streams items into the LLM batcher as they pass change-detection — total wall-clock is `~max(crawl, classify)` instead of `crawl + classify`. Backwards-compatible: existing array callers (AutotagEntity, tests) are unchanged.
  - **`MaxItemsPerRun` run budget.** Most intuitive "do at most N this run, do the rest next time" cap. Wired into `AutotagWebsite` (which had no budget integration before) and `AutotagEntity` (which already had the other RunBudget knobs). Pause is graceful via the existing CancellationRequested machinery; next run picks up where it left off (change-detection skips already-tagged items).
  - **Per-source Website crawler UI.** New "Website Crawler Settings" section on the Content Source form (conditional on Website source type) with structured inputs for MaxDepth, RootURL, URLPattern (live regex validation), and toggles for the recursion + sibling-fan-out flags. The Tag Pipeline section gets a promoted "Max items / run" primary row.

  **Storage**
  - `IContentSourceConfiguration` extended with a typed `MaxItemsPerRun?: number` and `Website?: IContentSourceWebsiteConfiguration` sub-object. The new `MJContentSourceEntity_IContentSourceWebsiteConfiguration` interface is now exported from `@memberjunction/core-entities`.
  - `AutotagWebsite` reads website knobs from the typed `Configuration.Website` first, then overlays `ContentSourceParam` rows as a sharper-per-instance override (legacy sources configured the old way keep working).
  - Per-key coercion at the param-overlay boundary fixes a latent bug where DB-stored strings were silently stuffed into number/boolean-typed instance fields.

  **Tests**

  162 tests pass (up from 119). New coverage spans URL normalization, fetch-once / extracted-text hashing, the streaming engine path (AsyncIterable batching, partial-batch flush, resume), `MaxItemsPerRun` budget enforcement, and the `Configuration.Website` overlay.

  **Docs**

  `packages/ContentAutotagging/README.md` documents the new streaming diagram, the Website Crawl Settings table, the Run Budgets table with priority order, and the resume semantics.

  **Known follow-ups** (not in this PR)
  - True crawl-side resume that persists discovered URLs so re-runs skip the HTTP re-discovery — today's resume is "functional via change-detection dedup."
  - `ETag` / `If-Modified-Since` conditional GETs on re-crawls (needs new columns on `MJContentItem`).

  ## `BaseFormPanel` slot system (`@memberjunction/ng-base-forms`)

  Generated entity forms can now be extended **without** replacing them via a `*Extended` custom-form override. Author a standalone Angular component extending `BaseFormPanel`, decorate with `@RegisterClassEx(BaseFormPanel, { metadata: { entity, slot, sortKey } })`, declare in any module. `<mj-form-panel-slot>` hosts in the generated form discover matching panels at runtime and dynamically mount them.

  **Slot positions** (top → bottom): `top-area`, `before-fields`, `after-fields`, `after-related`, `after-everything`.

  **Fallback chain** via `FormSlotCoordinator`: if the registered slot is missing because CodeGen hasn't been rerun against the new template emitter, the panel walks forward in the chain until it finds an existing slot. `MjRecordFormContainer` ALWAYS emits `after-everything` in its template, so panels never dead-end — pre-CodeGen-regen forms display every panel (at the bottom); post-regen forms display them in the preferred position.

  New public exports from `@memberjunction/ng-base-forms`:
  - `BaseFormPanel<TRecord>` abstract directive
  - `FormPanelSlot` type union
  - `FormPanelRegistrationMetadata` interface
  - `<mj-form-panel-slot>` component
  - `FormSlotCoordinator` service
  - `FORM_SLOT_CHAIN` constant

  Custom `*Extended` forms (e.g. `AIAgentFormComponentExtended`) remain a first-class pattern for truly bespoke layouts where the generated form is the wrong starting point entirely.

  Full authoring guide in `packages/Angular/Generic/base-forms/PANELS.md`.

  ## `@RegisterClassEx` + ClassFactory metadata (`@memberjunction/global`)

  Existing `@RegisterClass` keeps its exact positional signature (zero breaking changes) but also accepts an optional 6th `metadata` arg for parity. New `@RegisterClassEx(baseClass, options)` is the modern form when you have anything beyond `(baseClass, key, priority)` to specify — options-bag avoids positional-boolean noise and is the right place to attach `metadata`.

  New public exports from `@memberjunction/global`:
  - `RegisterClassEx` decorator
  - `RegisterClassOptions` interface
  - `ClassRegistration.Metadata` field (optional, additive)
  - `ClassFactory.GetAllRegistrationsByKeyPrefix(base, prefix)` — common structured-key case (case-insensitive, trimmed)
  - `ClassFactory.GetAllRegistrationsByKeyPattern(base, regex)` — nuanced key matching
  - `ClassFactory.GetAllRegistrationsByMetadata(base, predicate)` — recommended for structured discriminators

  The `Ex` suffix follows MJ's existing `Foo`/`FooAsync`/`FooEx` convention. Not a true TS overload — JS overloads are hacky compared to true OOP, and sibling decorators give cleaner IntelliSense + a clean deprecation path if we ever consolidate.

  MJGlobal README adds a "Structured registration" section documenting both decorators + all three lookup helpers.

  ## Knowledge Hub dashboard quick-edit (`@memberjunction/ng-dashboards`)

  The AI > Autotagging Pipeline dashboard's "Edit Content Source" slide-in is intentionally a **quick-edit surface**, not a full form. Added the most-useful subset of the new knobs:
  - `MaxItemsPerRun` (always shown — most-asked-for budget cap)
  - `MaxDepth` + 2 crawl toggles (Website-source-conditional)
  - **"Open advanced settings →"** link that calls `NavigationService.OpenEntityRecord('MJ: Content Sources', id)` to land in the full entity form, where every panel is available via the slot system.

  ## Documentation
  - `packages/Angular/Generic/base-forms/PANELS.md` (NEW) — comprehensive BaseFormPanel authoring guide.
  - `packages/Angular/CLAUDE.md` — restructured "Extending Entity Forms" section. Both patterns first-class.
  - `packages/Angular/Explorer/core-entity-forms/README.md` — new "Two Patterns" section above the existing custom-form guide.
  - `guides/CONTENT_AUTOTAGGING_GUIDE.md` — extended config table (all budget caps + `Website` sub-object) + UI section pointing at PANELS.md.
  - `packages/MJGlobal/README.md` — new "Structured registration: `@RegisterClassEx` + metadata" section.
  - Root `CLAUDE.md` — new "Nested CLAUDE.md Index" pointing at every sub-directory CLAUDE.md.

  ## Follow-ups (not in this PR)
  - Promote source-type-specific form sections to a registered class extension point when the count grows past 2-3 (e.g., RSS, Cloud Storage). Today's `IsWebsiteSourceType` template gate works fine for 1-2 source types.

- 918d663: Interactive Forms — runtime authoring loop is now closed end-to-end.

  **Versioning lifecycle (server-side actions).** The single `Create Interactive Form` action has been split into a versioning-aware family:
  - `Create Interactive Form` — net-new only; returns `ALREADY_EXISTS` if the user already has an Active override for the entity.
  - `Modify Interactive Form` — branches on the pointed-to Component's status: Pending → modify the row in place (no version proliferation during chat refinement); Active → insert a new Component v(N+1) with `Status='Pending'` and a sibling Pending Override, leaving the live form untouched.
  - `Activate Interactive Form Version` — flips a Pending override to Active and atomically demotes the prior Active to Inactive.
  - `Revert Interactive Form` — re-points an Active override at an older Component in the same Name lineage. Pure UPDATE; old rows preserved.
  - `Get Active Form For Entity` — read-only; returns the resolved override + the full applicable-variants list.
  - `Get Default Form Scaffold For Entity` — new read-only action that produces a working `ComponentSpec` mirroring the CodeGen Angular default layout. Replaces "write JSX from scratch" as the agent's baseline.

  **Form-aware artifact viewer.** When a component artifact's spec declares `componentRole: 'form'`, the viewer auto-loads a Top-1 record from the declared entity, mounts via `<mj-interactive-form>` (with `componentSpec` + `record` now `@Input()`s), and exposes a search-as-you-type record picker plus an **Apply to my form** action. Falls back to a synthetic `NewRecord()` when the entity has no rows yet.

  **Variant switcher.** `FormResolverService` now returns the full applicable-variants list alongside the resolved override. `<mj-record-form-container>` renders a compact "Form: \<name\> ▾" picker between the toolbar and the form body when more than one variant applies; selection is persisted per-user per-entity in localStorage.

  **Cockpit reshape.** Form Builder dashboard is no longer canvas-first: 4-pane layout with a forms list + versions rail on the left, a Preview/Code/Layout tabbed center, and a Form Builder AI pane on the right. Both side rails collapse to a strip with state persisted in localStorage.

  **Shared fixture.** `buildFixtureFormHostProps` promoted from Component Studio to `@memberjunction/interactive-component-types/forms` so the artifact viewer and Studio share one implementation.

  **Migration.** `EntityFormOverride.Notes` column (NVARCHAR(MAX), nullable) for human commentary on overrides. Validator audited against the CHECK constraint — no patch required.

  **Agent prompt.** `form-builder.template.md` rewritten around the new action toolbox; teaches the agent to call `Get Active Form For Entity` first and branch between Create / Modify (new-version) / Modify (in-place). Sage's prompt gets a one-line routing rule to delegate form requests to Form Builder.

### Patch Changes

- 6a571d3: Fix two new-record form lifecycle issues in MJ Explorer: add an entity-name discriminator to the component cache key so distinct "new record" tabs of different entities no longer collide (clicking "+ New Record" on one entity after opening another no longer reuses the wrong form), and close the tab when the user clicks Discard on a never-saved record (via a new 'dismiss' FormNavigationEvent kind that destroys the cached component so the next "Create New Record" click for the same entity gets a fresh edit-mode form instead of the stale view-mode one).
- d285996: Runtime forms substrate — Component-based entity forms swappable at runtime via EntityFormOverride. New form-role contract (FormHostProps, BeforeSave/Delete/EditModeChangeRequested events) in interactive-component-types. InteractiveFormComponent wrapper in ng-base-forms owns BaseEntity lifecycle while React stays pure. componentProps input on mj-react-component for host-supplied data context. FormResolverService + SingleRecordComponent wedge route entities to override Components with User > Role > Global scope precedence; zero behavior change when no override exists.
- Updated dependencies [4ee0b06]
- Updated dependencies [30f598d]
- Updated dependencies [748b2e7]
- Updated dependencies [ce7d2f5]
- Updated dependencies [275afda]
- Updated dependencies [d285996]
- Updated dependencies [6a3ac36]
- Updated dependencies [918d663]
- Updated dependencies [c0b40c0]
- Updated dependencies [d5a51b3]
- Updated dependencies [3d739a3]
- Updated dependencies [ebb0e3d]
  - @memberjunction/core@5.38.0
  - @memberjunction/core-entities@5.38.0
  - @memberjunction/global@5.38.0
  - @memberjunction/ng-react@5.38.0
  - @memberjunction/interactive-component-types@5.38.0
  - @memberjunction/ng-base-types@5.38.0
  - @memberjunction/ng-entity-viewer@5.38.0
  - @memberjunction/ng-list-management@5.38.0
  - @memberjunction/ng-notifications@5.38.0
  - @memberjunction/ng-record-changes@5.38.0
  - @memberjunction/ng-record-tags@5.38.0

## 5.37.0

### Patch Changes

- 0102dc6: Fix related-entity grids fetching data on form open when a record is opened already-loaded (e.g. double-clicking a row in Data Explorer). `IsSectionExpanded()` fell through to the global expanded default when a section wasn't yet in `sectionMap`; because `initSections()` runs after `await super.ngOnInit()`, the grids could render in the first change-detection pass before the seeded collapsed defaults existed, so `[AllowLoad]="IsSectionExpanded(key)"` read `true` and fired a `RunView` on open. A not-yet-seeded section now resolves to collapsed, so a missing section can never report as expanded.
- Updated dependencies [4f15f31]
  - @memberjunction/core@5.37.0
  - @memberjunction/core-entities@5.37.0
  - @memberjunction/ng-list-management@5.37.0
  - @memberjunction/ng-notifications@5.37.0
  - @memberjunction/ng-record-tags@5.37.0
  - @memberjunction/ng-base-types@5.37.0
  - @memberjunction/ng-entity-viewer@5.37.0
  - @memberjunction/ng-record-changes@5.37.0
  - @memberjunction/global@5.37.0

## 5.36.0

### Patch Changes

- e215af2: Stop related-entity grid panels in generated forms from fetching data on form open, and decouple panel-height persistence from expansion state.
  - `IsSectionExpanded()` now honors the collapsed default seeded by `initSections()` instead of falling back to the global expanded default, and the entity data grid defers its auto-load decision one microtask so a later `[AllowLoad]="false"` binding is applied before the load check runs.
  - Fixed the underlying bug where persisting a panel's height silently marked the section expanded: a `ResizeObserver` fired on initial measurement and `updateSectionState` merged `DEFAULT_SECTION_STATE` (`isExpanded: true`) into a height-only write, so on the next form open that persisted value won over the seeded collapsed default. `FormSectionState.isExpanded` is now optional (`undefined` = no explicit user choice), `updateSectionState` no longer seeds the default, and the `ResizeObserver` skips its initial fire and only persists while expanded.
  - Related-entity grids now lazy-load via an `IntersectionObserver` in `ExplorerEntityDataGridComponent`: a grid fetches only once its host scrolls into view, so off-screen and collapsed panels never fire a `RunView` on form open.
  - CodeGen now seeds all field panels expanded by default (except System Metadata), with related-entity grids collapsed. **Visible UX change:** generated forms that previously opened with related-entity sections expanded will now show those sections collapsed. Regenerate forms to pick up the new defaults.

- Updated dependencies [e215af2]
- Updated dependencies [91036ee]
- Updated dependencies [70fce34]
- Updated dependencies [4d16916]
  - @memberjunction/ng-entity-viewer@5.36.0
  - @memberjunction/ng-list-management@5.36.0
  - @memberjunction/core-entities@5.36.0
  - @memberjunction/core@5.36.0
  - @memberjunction/ng-notifications@5.36.0
  - @memberjunction/ng-record-tags@5.36.0
  - @memberjunction/ng-base-types@5.36.0
  - @memberjunction/ng-record-changes@5.36.0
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
  - @memberjunction/ng-entity-viewer@5.35.0
  - @memberjunction/ng-list-management@5.35.0
  - @memberjunction/ng-notifications@5.35.0
  - @memberjunction/ng-record-changes@5.35.0
  - @memberjunction/ng-record-tags@5.35.0

## 5.34.1

### Patch Changes

- Updated dependencies [3a35358]
  - @memberjunction/core@5.34.1
  - @memberjunction/ng-base-types@5.34.1
  - @memberjunction/ng-entity-viewer@5.34.1
  - @memberjunction/ng-list-management@5.34.1
  - @memberjunction/ng-notifications@5.34.1
  - @memberjunction/ng-record-changes@5.34.1
  - @memberjunction/ng-record-tags@5.34.1
  - @memberjunction/core-entities@5.34.1
  - @memberjunction/global@5.34.1

## 5.34.0

### Patch Changes

- 7d8a0f9: Bound memory leaks: ResultHistory cap, QueueBase Stop/ IShutdownable, A2AServer, TaskStore, sweep, MJLruCache for provider / issuer caches, BaseLLM streaming reset, ShutdownRegister + SIGTERM contract.
- 389d356: Fix XSS vulnerability in search-result highlighters across form-field labels, collapsible-panel section names, and conversation search snippets. Extracted shared `HighlightSearchMatches` helper in `@memberjunction/global` that escapes each text segment individually after a literal-string match, so HTML in the source can never leak into `[innerHTML]` as live markup. Also restored multi-match highlighting that had regressed to single-match.
- ae5cfbd: Search Scopes & RAG+ — multi-phase ship

  A bundled feature release across the search pipeline (Phases 2A–6 of
  the Search Scopes & RAG+ initiative). Highlights:

  **SearchEngine pipeline**
  - New `SimpleVectorDatabase` in-process driver — points
    `VectorDBBase` at any entity column with an `EmbeddingVector`
    field. Suitable for dev / agent-memory / small-medium corpora.
    Constructor accepts an empty/missing API key (in-process driver
    has no remote auth target).
  - `VectorDBBase.QueryIndex(params, contextUser?)` — `contextUser`
    is now a proper second parameter instead of being smuggled
    through `filter.__contextUser`. Pinecone/Qdrant/pgvector ignore
    it (they auth via API key); in-process drivers use it for
    RunView's server-side RLS guard. Method-level pattern matches
    MJ's `RunView(params, contextUser)` and `GetEntityObject(name,
contextUser)` conventions.
  - `SearchFusion` — multi-provider score evidence is now preserved
    through RRF. Previously the second provider's `ScoreBreakdown`
    contribution was silently dropped when the same RecordID
    appeared in two provider lists, causing the merged item to
    rank below single-provider hits. Records that match in
    Vector + Entity now carry both contributions and rank
    correctly.
  - Defensive sanitation in `Fuse()` — items with non-finite Score
    (NaN, Infinity), empty/non-string RecordID, or null payloads are
    filtered before fusion. Closes a class of failure modes from
    misbehaving 3rd-party providers.
  - Tier-1 input edge cases hardened — null/undefined/non-string
    Query no longer TypeErrors, surfaces a clean Failure result.
    `EntitySearchProvider` now strips SQL LIKE wildcards (`%`, `_`,
    `[`, `]`) from user input — `Query="%"` no longer matches every
    row through the LIKE-injection vector.
  - Streaming search — `SearchEngine.streamSearch()` v2 emits
    provider events as soon as each provider promise settles
    (concurrent emission), not in registration order.

  **Permission gate (Phase 2A)**
  - `SearchScopePermissionResolver` enforces a 6-step decision tree:
    AgentNone → AgentAssignedNotListed → DirectGrant → RoleGrant →
    AgentUnscopedAll → NoGrant.
  - `AIAgent.SearchScopeAccess` enum (`'None' | 'All' | 'Assigned'`)
    controls agent-side fallback when no per-user/per-role grant
    applies. `BypassCache` propagates through the dedup-linger cache
    so freshly-revoked grants take effect immediately.
  - New tests + agent scenarios cover all 13 permission-matrix cells
    (PM-01..PM-13).

  **Reranker catalog (Phase 2D)**
  - 4 reranker drivers — Cohere, Voyage, OpenAI judge, BGE local —
    all with `@RegisterClass(BaseReRanker, ...)`. Per-search
    `RerankerBudgetGuard` caps API spend; `EstimateCostCents` and
    `CostReporter` per driver. Graceful degradation when the
    upstream SDK rejects/times out/returns malformed responses.

  **Observability (Phase 3)**
  - `MJSearchExecutionLog` — every `Search()` invocation writes one
    row with Status / ResultCount / TotalDurationMs / RerankerCostCents
    / ProvidersJSON (per-source hit counts) / AIAgentID attribution.
    Forbidden gate decisions log `Status='Forbidden'` rows.
  - Knowledge Hub Config dashboard subtab visualizes the log:
    hit-rate, p50/p95 latency, top failure reasons, top users, total
    reranker cost.

  **External providers (Phase 5)**
  - 4 search providers — Elasticsearch, Typesense, Azure AI Search,
    OpenSearch — all with `@RegisterClass(BaseSearchProvider, ...)`.
  - New `AvailableSearchProviders` GraphQL query exposes the
    `BaseSearchProvider.GetAvailableProviders()` runtime catalog to
    the SearchScope form's provider dropdown (P5.5).

  **Angular / UI**
  - Custom `MJSearchScopeFormComponentExtended` (P2D.7 / P4) — fusion
    weights sliders, reranker dropdown, live-preview panel, A/B
    Kendall-tau similarity, CSV export of last 500 invocations.
  - Custom `MJSearchScopeProviderFormComponentExtended` (P5.5) —
    provider dropdown sourced from `MJ: Search Providers` rows,
    annotated with whether each provider's DriverClass is currently
    registered with the server's ClassFactory.
  - Streaming search consumer in `SearchService.StreamSearch()` —
    Angular Observable surface for the `StreamScopedSearch`
    mutation + `SearchStreamEvents` subscription.

  **Migration**
  - `V202605081416__v5.34.x__Search_Scopes_And_RAG_Plus.sql` —
    consolidated. Contains six DDL sections (Phase 1 baseline,
    `SearchScopePermission`, `SearchScope.RerankerBudgetCents`,
    `SearchExecutionLog`, `SearchScopeTestQuery`, unique-constraint
    fix) followed by five CodeGen runs that regenerate the entity
    metadata, sprocs, views, and permission grants for all of the
    above.

  **Test suite**
  - 17 end-to-end agent scenarios (s01–s17) under `agent-scenarios/`,
    driving real LLM tool-calls (Sage agent) against the SearchEngine
    - multi-provider RRF + reranker pipeline. 95 assertions; all PASS.
  - `@memberjunction/search-engine` vitest: 237 unit tests across 21
    files, all PASS. Covers fusion, providers (real + external),
    rerankers, scope template renderer, parent-ID metadata,
    streaming, permission resolver, edge cases, mid-flight failures.

  **Documentation**
  - `guides/SEARCH_SCOPES_AND_RAG_GUIDE.md` — comprehensive guide
    covering scope creation, agent integration, permission resolution,
    multi-scope fusion, reranker catalog, observability, external
    providers, how-to templates for adding a new provider /
    reranker / artifact tool library / vector index over an
    embedded entity column. Documents the embedding-regeneration
    contract for ops.

  See `RAG_plan.md` for the full multi-phase plan and `plans/
search-scopes-rag-plus/what-we-built.md` for the customer-facing
  summary.

- Updated dependencies [7d8a0f9]
- Updated dependencies [003317f]
- Updated dependencies [0caffca]
- Updated dependencies [cfffb6d]
- Updated dependencies [e999e0d]
- Updated dependencies [389d356]
- Updated dependencies [ae5cfbd]
- Updated dependencies [6d8ee1a]
- Updated dependencies [72cb92e]
  - @memberjunction/ng-base-types@5.34.0
  - @memberjunction/ng-entity-viewer@5.34.0
  - @memberjunction/ng-list-management@5.34.0
  - @memberjunction/ng-notifications@5.34.0
  - @memberjunction/ng-record-changes@5.34.0
  - @memberjunction/ng-record-tags@5.34.0
  - @memberjunction/core@5.34.0
  - @memberjunction/core-entities@5.34.0
  - @memberjunction/global@5.34.0

## 5.33.0

### Patch Changes

- Updated dependencies [95eb27e]
- Updated dependencies [74b0be0]
- Updated dependencies [5cc5326]
- Updated dependencies [7e4957d]
- Updated dependencies [3e84676]
  - @memberjunction/core@5.33.0
  - @memberjunction/global@5.33.0
  - @memberjunction/ng-entity-viewer@5.33.0
  - @memberjunction/ng-notifications@5.33.0
  - @memberjunction/ng-record-tags@5.33.0
  - @memberjunction/ng-base-types@5.33.0
  - @memberjunction/ng-list-management@5.33.0
  - @memberjunction/ng-record-changes@5.33.0
  - @memberjunction/core-entities@5.33.0

## 5.32.0

### Patch Changes

- Updated dependencies [a7e8b3b]
- Updated dependencies [b9c67ac]
  - @memberjunction/core@5.32.0
  - @memberjunction/ng-base-types@5.32.0
  - @memberjunction/ng-entity-viewer@5.32.0
  - @memberjunction/ng-list-management@5.32.0
  - @memberjunction/ng-notifications@5.32.0
  - @memberjunction/ng-record-changes@5.32.0
  - @memberjunction/ng-record-tags@5.32.0
  - @memberjunction/core-entities@5.32.0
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
  - @memberjunction/core-entities@5.31.0
  - @memberjunction/ng-base-types@5.31.0
  - @memberjunction/ng-entity-viewer@5.31.0
  - @memberjunction/ng-list-management@5.31.0
  - @memberjunction/ng-notifications@5.31.0
  - @memberjunction/ng-record-changes@5.31.0
  - @memberjunction/ng-record-tags@5.31.0
  - @memberjunction/core@5.31.0
  - @memberjunction/global@5.31.0

## 5.30.1

### Patch Changes

- @memberjunction/ng-base-types@5.30.1
- @memberjunction/ng-entity-viewer@5.30.1
- @memberjunction/ng-list-management@5.30.1
- @memberjunction/ng-notifications@5.30.1
- @memberjunction/ng-record-changes@5.30.1
- @memberjunction/ng-record-tags@5.30.1
- @memberjunction/core@5.30.1
- @memberjunction/core-entities@5.30.1
- @memberjunction/global@5.30.1

## 5.30.0

### Patch Changes

- Updated dependencies [c2c5892]
- Updated dependencies [68bf87f]
- Updated dependencies [963f2df]
- Updated dependencies [4729398]
- Updated dependencies [b1f32a4]
- Updated dependencies [c199f3b]
  - @memberjunction/core-entities@5.30.0
  - @memberjunction/core@5.30.0
  - @memberjunction/ng-base-types@5.30.0
  - @memberjunction/ng-entity-viewer@5.30.0
  - @memberjunction/ng-list-management@5.30.0
  - @memberjunction/ng-notifications@5.30.0
  - @memberjunction/ng-record-changes@5.30.0
  - @memberjunction/ng-record-tags@5.30.0
  - @memberjunction/global@5.30.0

## 5.29.0

### Patch Changes

- Updated dependencies [e02e24e]
- Updated dependencies [7006276]
  - @memberjunction/core@5.29.0
  - @memberjunction/core-entities@5.29.0
  - @memberjunction/ng-base-types@5.29.0
  - @memberjunction/ng-entity-viewer@5.29.0
  - @memberjunction/ng-list-management@5.29.0
  - @memberjunction/ng-notifications@5.29.0
  - @memberjunction/ng-record-changes@5.29.0
  - @memberjunction/ng-record-tags@5.29.0
  - @memberjunction/global@5.29.0

## 5.28.0

### Patch Changes

- Updated dependencies [115e4da]
  - @memberjunction/core@5.28.0
  - @memberjunction/core-entities@5.28.0
  - @memberjunction/ng-list-management@5.28.0
  - @memberjunction/ng-base-types@5.28.0
  - @memberjunction/ng-entity-viewer@5.28.0
  - @memberjunction/ng-notifications@5.28.0
  - @memberjunction/ng-record-changes@5.28.0
  - @memberjunction/ng-record-tags@5.28.0
  - @memberjunction/global@5.28.0

## 5.27.1

### Patch Changes

- Updated dependencies [d18aa6c]
  - @memberjunction/global@5.27.1
  - @memberjunction/ng-base-types@5.27.1
  - @memberjunction/ng-entity-viewer@5.27.1
  - @memberjunction/ng-list-management@5.27.1
  - @memberjunction/ng-notifications@5.27.1
  - @memberjunction/ng-record-changes@5.27.1
  - @memberjunction/ng-record-tags@5.27.1
  - @memberjunction/core@5.27.1
  - @memberjunction/core-entities@5.27.1

## 5.27.0

### Patch Changes

- @memberjunction/ng-base-types@5.27.0
- @memberjunction/ng-entity-viewer@5.27.0
- @memberjunction/ng-list-management@5.27.0
- @memberjunction/ng-notifications@5.27.0
- @memberjunction/ng-record-changes@5.27.0
- @memberjunction/ng-record-tags@5.27.0
- @memberjunction/core@5.27.0
- @memberjunction/core-entities@5.27.0
- @memberjunction/global@5.27.0

## 5.26.0

### Patch Changes

- Updated dependencies [55de456]
- Updated dependencies [a1002f4]
  - @memberjunction/core-entities@5.26.0
  - @memberjunction/core@5.26.0
  - @memberjunction/ng-base-types@5.26.0
  - @memberjunction/ng-entity-viewer@5.26.0
  - @memberjunction/ng-list-management@5.26.0
  - @memberjunction/ng-notifications@5.26.0
  - @memberjunction/ng-record-changes@5.26.0
  - @memberjunction/ng-record-tags@5.26.0
  - @memberjunction/global@5.26.0

## 5.25.0

### Patch Changes

- Updated dependencies [fc8cd52]
- Updated dependencies [d6370e8]
- Updated dependencies [7ddf732]
- Updated dependencies [1eb9f6e]
- Updated dependencies [cbcf477]
  - @memberjunction/core@5.25.0
  - @memberjunction/core-entities@5.25.0
  - @memberjunction/ng-entity-viewer@5.25.0
  - @memberjunction/ng-base-types@5.25.0
  - @memberjunction/ng-list-management@5.25.0
  - @memberjunction/ng-notifications@5.25.0
  - @memberjunction/ng-record-changes@5.25.0
  - @memberjunction/ng-record-tags@5.25.0
  - @memberjunction/global@5.25.0

## 5.24.0

### Patch Changes

- Updated dependencies [c318a0c]
- Updated dependencies [1912726]
  - @memberjunction/ng-record-tags@5.24.0
  - @memberjunction/core@5.24.0
  - @memberjunction/core-entities@5.24.0
  - @memberjunction/ng-notifications@5.24.0
  - @memberjunction/ng-base-types@5.24.0
  - @memberjunction/ng-entity-viewer@5.24.0
  - @memberjunction/ng-list-management@5.24.0
  - @memberjunction/ng-record-changes@5.24.0
  - @memberjunction/global@5.24.0

## 5.23.0

### Patch Changes

- 37dc301: Remove Kendo LayoutModule from CodeGen Angular form template, replace with angular-split
- Updated dependencies [247df16]
- Updated dependencies [9250070]
- Updated dependencies [513b20c]
- Updated dependencies [44bc22b]
  - @memberjunction/core@5.23.0
  - @memberjunction/global@5.23.0
  - @memberjunction/core-entities@5.23.0
  - @memberjunction/ng-base-types@5.23.0
  - @memberjunction/ng-entity-viewer@5.23.0
  - @memberjunction/ng-list-management@5.23.0
  - @memberjunction/ng-record-changes@5.23.0

## 5.22.0

### Patch Changes

- Updated dependencies [6a5093b]
- Updated dependencies [e123e4b]
- Updated dependencies [f2a6bec]
  - @memberjunction/core@5.22.0
  - @memberjunction/global@5.22.0
  - @memberjunction/ng-base-types@5.22.0
  - @memberjunction/ng-entity-viewer@5.22.0
  - @memberjunction/ng-list-management@5.22.0
  - @memberjunction/ng-record-changes@5.22.0
  - @memberjunction/core-entities@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [c7dfb20]
  - @memberjunction/core@5.21.0
  - @memberjunction/ng-base-types@5.21.0
  - @memberjunction/ng-entity-viewer@5.21.0
  - @memberjunction/ng-list-management@5.21.0
  - @memberjunction/ng-record-changes@5.21.0
  - @memberjunction/core-entities@5.21.0
  - @memberjunction/global@5.21.0

## 5.20.0

### Patch Changes

- Updated dependencies [2298f8a]
  - @memberjunction/core@5.20.0
  - @memberjunction/ng-base-types@5.20.0
  - @memberjunction/ng-entity-viewer@5.20.0
  - @memberjunction/ng-list-management@5.20.0
  - @memberjunction/ng-record-changes@5.20.0
  - @memberjunction/core-entities@5.20.0
  - @memberjunction/global@5.20.0

## 5.19.0

### Patch Changes

- @memberjunction/ng-base-types@5.19.0
- @memberjunction/ng-entity-viewer@5.19.0
- @memberjunction/ng-list-management@5.19.0
- @memberjunction/ng-record-changes@5.19.0
- @memberjunction/core@5.19.0
- @memberjunction/core-entities@5.19.0
- @memberjunction/global@5.19.0

## 5.18.0

### Patch Changes

- @memberjunction/ng-list-management@5.18.0
- @memberjunction/ng-record-changes@5.18.0
- @memberjunction/ng-base-types@5.18.0
- @memberjunction/ng-entity-viewer@5.18.0
- @memberjunction/core@5.18.0
- @memberjunction/core-entities@5.18.0
- @memberjunction/global@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [9881045]
  - @memberjunction/core@5.17.0
  - @memberjunction/ng-base-types@5.17.0
  - @memberjunction/ng-entity-viewer@5.17.0
  - @memberjunction/ng-list-management@5.17.0
  - @memberjunction/ng-record-changes@5.17.0
  - @memberjunction/core-entities@5.17.0
  - @memberjunction/global@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [2387400]
- Updated dependencies [11dba07]
  - @memberjunction/core@5.16.0
  - @memberjunction/ng-base-types@5.16.0
  - @memberjunction/ng-entity-viewer@5.16.0
  - @memberjunction/ng-list-management@5.16.0
  - @memberjunction/ng-record-changes@5.16.0
  - @memberjunction/core-entities@5.16.0
  - @memberjunction/global@5.16.0

## 5.15.0

### Patch Changes

- Updated dependencies [662d56b]
- Updated dependencies [d01f697]
  - @memberjunction/core@5.15.0
  - @memberjunction/ng-base-types@5.15.0
  - @memberjunction/ng-entity-viewer@5.15.0
  - @memberjunction/ng-list-management@5.15.0
  - @memberjunction/ng-record-changes@5.15.0
  - @memberjunction/core-entities@5.15.0
  - @memberjunction/global@5.15.0

## 5.14.0

### Patch Changes

- Updated dependencies [69b5af4]
- Updated dependencies [140fc6d]
  - @memberjunction/core@5.14.0
  - @memberjunction/ng-base-types@5.14.0
  - @memberjunction/ng-entity-viewer@5.14.0
  - @memberjunction/ng-list-management@5.14.0
  - @memberjunction/ng-record-changes@5.14.0
  - @memberjunction/core-entities@5.14.0
  - @memberjunction/global@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [f72b538]
- Updated dependencies [d0d9eba]
  - @memberjunction/core@5.13.0
  - @memberjunction/global@5.13.0
  - @memberjunction/ng-base-types@5.13.0
  - @memberjunction/ng-entity-viewer@5.13.0
  - @memberjunction/ng-list-management@5.13.0
  - @memberjunction/ng-record-changes@5.13.0
  - @memberjunction/core-entities@5.13.0

## 5.12.0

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
  - @memberjunction/ng-entity-viewer@5.12.0
  - @memberjunction/ng-list-management@5.12.0
  - @memberjunction/ng-record-changes@5.12.0
  - @memberjunction/core-entities@5.12.0
  - @memberjunction/ng-base-types@5.12.0
  - @memberjunction/global@5.12.0

## 5.11.0

### Patch Changes

- Updated dependencies [a4c3c81]
  - @memberjunction/core@5.11.0
  - @memberjunction/ng-base-types@5.11.0
  - @memberjunction/ng-entity-viewer@5.11.0
  - @memberjunction/ng-list-management@5.11.0
  - @memberjunction/ng-record-changes@5.11.0
  - @memberjunction/core-entities@5.11.0
  - @memberjunction/global@5.11.0

## 5.10.1

### Patch Changes

- @memberjunction/ng-base-types@5.10.1
- @memberjunction/ng-entity-viewer@5.10.1
- @memberjunction/ng-list-management@5.10.1
- @memberjunction/ng-record-changes@5.10.1
- @memberjunction/core@5.10.1
- @memberjunction/core-entities@5.10.1
- @memberjunction/global@5.10.1

## 5.10.0

### Patch Changes

- Updated dependencies [f2df653]
- Updated dependencies [98e9f15]
- Updated dependencies [5ce18ff]
- Updated dependencies [75dd36b]
  - @memberjunction/core@5.10.0
  - @memberjunction/core-entities@5.10.0
  - @memberjunction/ng-base-types@5.10.0
  - @memberjunction/ng-entity-viewer@5.10.0
  - @memberjunction/ng-list-management@5.10.0
  - @memberjunction/ng-record-changes@5.10.0
  - @memberjunction/global@5.10.0

## 5.9.0

### Patch Changes

- Updated dependencies [c6a0df2]
- Updated dependencies [194ddf2]
  - @memberjunction/core-entities@5.9.0
  - @memberjunction/global@5.9.0
  - @memberjunction/core@5.9.0
  - @memberjunction/ng-base-types@5.9.0
  - @memberjunction/ng-entity-viewer@5.9.0
  - @memberjunction/ng-list-management@5.9.0
  - @memberjunction/ng-record-changes@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [0753249]
  - @memberjunction/core@5.8.0
  - @memberjunction/ng-base-types@5.8.0
  - @memberjunction/ng-entity-viewer@5.8.0
  - @memberjunction/ng-list-management@5.8.0
  - @memberjunction/ng-record-changes@5.8.0
  - @memberjunction/core-entities@5.8.0
  - @memberjunction/global@5.8.0

## 5.7.0

### Patch Changes

- 7641cd2: Fix form field autocomplete to fall back to ID field
- Updated dependencies [642c4df]
  - @memberjunction/core@5.7.0
  - @memberjunction/core-entities@5.7.0
  - @memberjunction/ng-base-types@5.7.0
  - @memberjunction/ng-entity-viewer@5.7.0
  - @memberjunction/ng-list-management@5.7.0
  - @memberjunction/ng-record-changes@5.7.0
  - @memberjunction/global@5.7.0

## 5.6.0

### Patch Changes

- Updated dependencies [4547d05]
- Updated dependencies [76eaabc]
  - @memberjunction/core@5.6.0
  - @memberjunction/ng-base-types@5.6.0
  - @memberjunction/ng-entity-viewer@5.6.0
  - @memberjunction/ng-list-management@5.6.0
  - @memberjunction/ng-record-changes@5.6.0
  - @memberjunction/core-entities@5.6.0
  - @memberjunction/global@5.6.0

## 5.5.0

### Patch Changes

- df2457c: no migration, just small code changes
- Updated dependencies [2b1d842]
- Updated dependencies [a1648c5]
- Updated dependencies [7ca2459]
- Updated dependencies [ee9f788]
- Updated dependencies [df2457c]
  - @memberjunction/core@5.5.0
  - @memberjunction/ng-entity-viewer@5.5.0
  - @memberjunction/core-entities@5.5.0
  - @memberjunction/global@5.5.0
  - @memberjunction/ng-base-types@5.5.0
  - @memberjunction/ng-list-management@5.5.0
  - @memberjunction/ng-record-changes@5.5.0

## 5.4.1

### Patch Changes

- c28af42: base forms dep fix
  - @memberjunction/ng-list-management@5.4.1
  - @memberjunction/ng-base-types@5.4.1
  - @memberjunction/ng-entity-viewer@5.4.1
  - @memberjunction/ng-record-changes@5.4.1
  - @memberjunction/core@5.4.1
  - @memberjunction/core-entities@5.4.1
  - @memberjunction/global@5.4.1

## 5.4.0

### Patch Changes

- Updated dependencies [c9a760c]
  - @memberjunction/core-entities@5.4.0
  - @memberjunction/ng-base-types@5.4.0
  - @memberjunction/ng-entity-viewer@5.4.0
  - @memberjunction/ng-list-management@5.4.0
  - @memberjunction/ng-record-changes@5.4.0
  - @memberjunction/core@5.4.0
  - @memberjunction/global@5.4.0

## 5.3.1

### Patch Changes

- @memberjunction/ng-base-types@5.3.1
- @memberjunction/ng-entity-viewer@5.3.1
- @memberjunction/ng-list-management@5.3.1
- @memberjunction/ng-record-changes@5.3.1
- @memberjunction/core@5.3.1
- @memberjunction/core-entities@5.3.1
- @memberjunction/global@5.3.1

## 5.3.0

### Patch Changes

- Updated dependencies [1692c53]
  - @memberjunction/ng-entity-viewer@5.3.0
  - @memberjunction/core-entities@5.3.0
  - @memberjunction/ng-base-types@5.3.0
  - @memberjunction/ng-list-management@5.3.0
  - @memberjunction/ng-record-changes@5.3.0
  - @memberjunction/core@5.3.0
  - @memberjunction/global@5.3.0

## 5.2.0

### Patch Changes

- Updated dependencies [5e5fab6]
- Updated dependencies [06d889c]
- Updated dependencies [3542cb6]
- Updated dependencies [4618227]
  - @memberjunction/core-entities@5.2.0
  - @memberjunction/core@5.2.0
  - @memberjunction/ng-entity-viewer@5.2.0
  - @memberjunction/ng-base-types@5.2.0
  - @memberjunction/ng-list-management@5.2.0
  - @memberjunction/ng-record-changes@5.2.0
  - @memberjunction/global@5.2.0

## 5.1.0

### Patch Changes

- Updated dependencies [61079e9]
  - @memberjunction/global@5.1.0
  - @memberjunction/ng-base-types@5.1.0
  - @memberjunction/ng-entity-viewer@5.1.0
  - @memberjunction/ng-list-management@5.1.0
  - @memberjunction/ng-record-changes@5.1.0
  - @memberjunction/core@5.1.0
  - @memberjunction/core-entities@5.1.0

## 5.0.0

### Major Changes

- 4aa1b54: breaking changes due to class name updates/approach

### Patch Changes

- Updated dependencies [3cca644]
- Updated dependencies [a3e7cb6]
- Updated dependencies [4aa1b54]
- Updated dependencies [90bfa37]
  - @memberjunction/ng-entity-viewer@5.0.0
  - @memberjunction/core@5.0.0
  - @memberjunction/core-entities@5.0.0
  - @memberjunction/ng-base-types@5.0.0
  - @memberjunction/ng-list-management@5.0.0
  - @memberjunction/ng-record-changes@5.0.0
  - @memberjunction/global@5.0.0

## 4.4.0

### Patch Changes

- Updated dependencies [61079e9]
- Updated dependencies [bef7f69]
  - @memberjunction/core@4.4.0
  - @memberjunction/ng-base-types@4.4.0
  - @memberjunction/ng-entity-viewer@4.4.0
  - @memberjunction/ng-list-management@4.4.0
  - @memberjunction/ng-record-changes@4.4.0
  - @memberjunction/core-entities@4.4.0
  - @memberjunction/global@4.4.0

## 4.3.1

### Patch Changes

- Updated dependencies [318c578]
  - @memberjunction/ng-record-changes@4.3.1
  - @memberjunction/ng-base-types@4.3.1
  - @memberjunction/ng-entity-viewer@4.3.1
  - @memberjunction/ng-list-management@4.3.1
  - @memberjunction/core@4.3.1
  - @memberjunction/core-entities@4.3.1
  - @memberjunction/global@4.3.1

## 4.3.0

### Patch Changes

- Updated dependencies [564e1af]
  - @memberjunction/core@4.3.0
  - @memberjunction/core-entities@4.3.0
  - @memberjunction/ng-base-types@4.3.0
  - @memberjunction/ng-entity-viewer@4.3.0
  - @memberjunction/ng-list-management@4.3.0
  - @memberjunction/ng-record-changes@4.3.0
  - @memberjunction/global@4.3.0

## 4.2.0

### Patch Changes

- @memberjunction/ng-base-types@4.2.0
- @memberjunction/ng-entity-viewer@4.2.0
- @memberjunction/ng-list-management@4.2.0
- @memberjunction/ng-record-changes@4.2.0
- @memberjunction/core@4.2.0
- @memberjunction/core-entities@4.2.0
- @memberjunction/global@4.2.0

## 4.1.0

### Minor Changes

- 2ea241f: metadata

### Patch Changes

- Updated dependencies [f54a9e4]
- Updated dependencies [77839a9]
- Updated dependencies [2ea241f]
- Updated dependencies [5af036f]
  - @memberjunction/ng-record-changes@4.1.0
  - @memberjunction/core@4.1.0
  - @memberjunction/core-entities@4.1.0
  - @memberjunction/ng-base-types@4.1.0
  - @memberjunction/ng-entity-viewer@4.1.0
  - @memberjunction/ng-list-management@4.1.0
  - @memberjunction/global@4.1.0
