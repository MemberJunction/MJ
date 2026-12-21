# MemberJunction Data Explorer, User Views & Built-In App Modernization Mega-Epic — Master Design Document

**Author:** Carbon (Principal Platform Architect)  
**Audience:** Software Factory (Autonomous End-to-End Execution — Option B Full-Scope Mega-Epic)  
**Target Branch Baseline:** `origin/next` (`MemberJunction/MJ`)  
**Scope:** **11 Phases** spanning L0 Core (`@memberjunction/viewing-core`), `ComponentSpec` TS/TSX Viewing Runtime (`InteractiveComponents`, `React/runtime`, `React/linter`, `ng-react`, `metadata/components`), Agent & Action Tooling (`Query Builder` + `CoreActions`), GraphQL/MJServer, Declarative Metadata (`0` SQL migrations!), L1 UI Primitives, L2 Generic Widgets (`ng-entity-viewer`, `ng-base-forms`, `ng-conversations`, `ng-record-changes`, `ng-record-tags`, `ng-file-storage`), and all **37** Built-In L3 Explorer Applications (`Data Explorer`, `UserViewResource`, `explorer-core`, `dashboards`, `explorer-settings`, and App Catalog consolidation `37 -> ~26`).  
**Companion Proposal & Audit:** `mj-builtin-apps-audit-and-data-explorer-proposal.md` (also summarized in **Appendix A** below so this plan is 100% self-contained).

---

## Executive Summary & Architectural Verdict

This Master Design Document specifies **Option B — Maximum-Complexity All-in-One Mega-Epic (Phases 1–11)**, combining:
- **Phases 1–6 (Data Explorer & User Views Next-Gen Workspace):** Transforming `ng-entity-viewer`, `DataExplorerDashboardComponent`, and standalone `UserViewResource` into an Airtable/Linear/Notion-grade multi-view workbench (accessible persisted splitters, spreadsheet keyboard navigation & inline FLS-gated cell editing, bulk updates via `TransactionGroup`, visual Filter Pill Bar + non-mutating live AI Smart Filter preview, tabbed L2 Record Inspector Drawer with quick-edit/comments/suggestions/history/tags, `Kanban`/`Chart`/`Pivot` view plugins, `<mj-resource-permissions>` sharing + categories + pinning, and Wave 7 columnar/keyset performance).
- **Phases 7–9 (Platform-Wide Built-In App Modernization & Consolidation):** Eradicating all **4** runtime `localStorage` leaks, rolling out `UserInfoEngine.Instance` persistence + `<mj-split-pane>` across the **17** stateless apps, wiring query-param deep-linking across the **21** missing/partial apps, eliminating all global `new RunView()` calls in L3, fixing structural/UI-layering debt (`FileBrowserResource`, `RubricDriftResource`, duplicate `Communication/` vs `Communications/`, last `*ngIf` in `ng-file-storage`), closing remaining Agent Context/Client Tool gaps (`UserViewResource`, `Meet` [3 tabs], `File Browser`, `Agent Feedback`), executing targeted raw-`<button>` / hex-color debt sweeps, and declaratively consolidating the built-in app catalog (`37 -> ~26` active apps) with backward-compatible URL/Home-pin redirects.
- **Phase 10 (L0 Viewing Core & `TS`/`TSX` Viewing `MJ: Components` for Dynamic `ComponentSpec` + Angular Wrapping):** Extracting all non-UI viewing primitives (ViewType registry/metadata, `ViewerQueryPlanner` columnar/keyset/FLS planner, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState`, Kanban/Pivot/Chart/Calendar projections, field formatting & column layout) into a framework-agnostic L0 package **`@memberjunction/viewing-core`** (`packages/UI/viewing-core`, `"mjUILayer": "runtime"`), consumed natively by Angular AND exposed to Skip / agent-generated TSX `ComponentSpec`s via host `utilities.views`, `callbacks.OpenUserView`, Sandbox FLS/metadata enforcement, first-class pure **`language: 'ts'` utility parts** (`InteractiveComponents` / `React/runtime` / `React/linter`), and reusable TSX `MJ: Components` (`UserViewViewer`, upgraded `EntityDataGrid`, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`) that also wrap cleanly back into Angular via `<mj-react-component>`.
- **Phase 11 (Empower `Query Builder` to Create & Manage `MJ: User Views`):** Shipping strongly typed `Create User View`, `Update User View`, and `List User Views` CoreActions (FLS-scrubbed, dry-run `RunView`-validated before save, RLS & read-only policy-ceiling safe, deep-link + `OpenResourceCommand`-emitting) and teaching the `Query Builder` orchestrator + `Query Strategist` sub-agent a clear `MJ: User View` vs `MJ: Query` decision matrix — closing the end-to-end loop where `Query Builder` builds a view and Skip/Data Explorer renders it immediately via `UserViewViewer` / `ViewWorkspaceComponent`.

### Fourteen Critical Architectural Corrections Caught During Review

Before Software Factory edits a single file, every structural constraint verified against `origin/next` and open PR `#7481` below is mandatory:

| # | Assumption / Proposal Item | Verified Ground Truth on `origin/next` | Mandatory Architectural Design Enforced |
|---|---|---|---|
| **1** | Use `<mj-splitter [PersistKey]>` from `@memberjunction/ng-ui-components` | `packages/Angular/Generic/ui-components/src/lib/splitter/splitter.component.ts` (21L) ONLY re-exports `AngularSplitModule` (`<as-split>` / `<as-split-area>`). No `<mj-splitter>` exists. | Build L1 accessible **`<mj-split-pane>`** wrapping `angular-split` with `role="separator"` keyboard controls, `--mj-*` tokens, and `UserInfoEngine.Instance` persistence wiring. |
| **2** | Place Phase 4 Drawer (`Summary/Quick Edit`, `Comments & Field Suggestions`, `History`, `Tags`) inside `@memberjunction/ng-entity-viewer` | `@memberjunction/ng-base-forms` ALREADY depends on `@memberjunction/ng-entity-viewer` (`base-forms/package.json:46`). Importing `ng-base-forms` from `ng-entity-viewer` creates a **fatal circular workspace dependency**. | Keep light fallback `<mj-entity-record-detail-panel>` in `ng-entity-viewer`. Add abstract **`BaseRecordDrawerDriver`** + ClassFactory slot in `ng-entity-viewer` and implement **`RichRecordInspectorDrawerComponent`** in **`@memberjunction/ng-base-forms`**. Zero cycle, 100% L2 pure. |
| **3** | Drop `<mj-record-comments>`, `<mj-record-changes>`, `<mj-record-tags>` directly into drawer tabs | All three wrap themselves in fixed overlays (`<mj-slide-panel>` in `ng-record-changes.component.html:1` and `record-tags.component.html:1`; fixed `<aside>` + backdrop in `record-comments.component.html:1-4`). | Add non-breaking `@Input() Embedded = false` to `RecordChangesComponent` (`ng-record-changes.component.ts:181`) & `RecordTagsComponent` (`record-tags.component.ts:45`), and extend `MjRecordCommentsComponent`'s `@Input() Mode` to `'drawer' | 'popover' | 'inline'` (`record-comments.component.ts:141`). |
| **4** | Register `Cluster` / `Kanban` / `Chart` / `Pivot` plugins without checking repo & AG Grid tier | `ClusterViewType` is **already implemented & registered** in `@memberjunction/ng-clustering` (`cluster-view-type.ts`). `ng-kanban` & `ng-charts` are leaf L1 packages. AG Grid Community (`^35.0.1`) lacks Enterprise `rowGroup`/`pivotMode`. | Leave `ClusterViewType` untouched. Implement `KanbanViewType` (wrapping `<mj-kanban-board>`), `ChartViewType` (wrapping `<mj-bar-chart>`, `<mj-area-chart>`, `<mj-donut-chart>`), and pure TypeScript/Angular **`PivotViewType`** inside `@memberjunction/ng-entity-viewer`. |
| **5** | Use `AfterKey` keyset pagination for general grid paging & infinite scroll | Verified `packages/MJCore/src/views/runView.ts:526-537` & `RunViewResolver.ts:184`: `AfterKey` **throws `AfterKeyNotSupportedError`** unless entity has a single-column PK AND `OrderBy` is absent or references ONLY the PK column. | Gate `AfterKey` cursor mode strictly behind `(entity.PrimaryKeys.length === 1 && !hasNonPKOrderBy)` + forward sequential cursor stack, seamlessly falling back to `StartRow`, paired with **`WireFormat: 'columnar'`**, **`Fields` projection**, and **`SkipTotalRowCount` count-fingerprint memoization**. |
| **6** | Phase 3 live AI filter preview reuses `GenerateSmartFilterWhereClause` without saving | `GenerateSmartFilterWhereClause` (`MJUserViewEntityServer.server.ts:338`) ONLY runs inside `.Save()`; `EntityInfo.Fields` (`entityInfo.ts:5063`) is a getter-only property so `Object.create`/`Object.assign` throws `TypeError` in strict mode; `BuildTemplateData` & `BuildRelatedViewsDescription` (`:430-527`) read `entityInfo.Fields` & `md.Entities` without checking user `CanRead` or FLS; and `tempView.AlternateBaseView` must be set explicitly. | Add standalone **`SmartFilterPreviewResolver`** (`packages/MJServer/src/resolvers/SmartFilterPreviewResolver.ts`) instantiating `tempView` via `GetEntityObject(..., userInfo)` and setting `tempView.AlternateBaseView`; fix root FLS + related-entity `CanRead`/`GetDeniedReadFields` directly inside `MJUserViewEntityServer.BuildTemplateData` & `BuildRelatedViewsDescription` (disjoint from `#7481`'s `:91, :244-382` hunks and landing after `#7481` merges); screen returned SQL via `assertClientClauseUsesEntityBaseViews` + `FieldSecuritySQLGate.FindViolation` (no regex scan) with mandatory restricted-user tests. |
| **7** | Enable inline grid editing + optimistic concurrency cleanly | `EntityDataGridComponent` ALREADY defines `EditMode`, `_editingRowKey`, `_pendingChanges`, and all 10 `Before*`/`After*` edit events; GraphQL optimistic concurrency uses `OldValues___` (`ResolverBase.ts:2734`). | Wire inline edit eligibility using bulk-cached `entityInfo.GetDeniedReadFields(user)` + `entityInfo.GetDeniedUpdateFields(user)` (never per-row `IsFieldUpdatableByUser`), hydrate via `LoadFromData(rowSnapshot)` -> mutate `GetFieldByName(f)!.Value` -> `Save()`, update local snapshot on success, and catch `LatestResult.ConcurrencyConflict.ConflictingFields` with rollback + *"Reload Latest"*. |
| **8** | Replace `IsShared` toggle with `<mj-resource-permissions>` | `UI: Own or Shared User Views` RLS requires `IsShared = 1`; `UserViewEngine` requires `IsShared && UserCanView`; `ResourcePermissionsComponent` throws in `ngAfterViewInit` if `ResourceRecordID` is null AND `ResourceShareDialog` only queries `Type='User'`. | Wrap `<mj-resource-permissions>` inside guarded `ViewSharingPanelComponent`, sync `IsShared = true` whenever >= 1 Approved grant exists, offer 1-click `'UI'` Role grant when toggling `IsShared = true` with 0 grants, and stage pre-save shares until new `view.ID` exists. |
| **9** | Refactor `DataExplorer` vs `UserViewResource` divergence | `UserViewResource` (`explorer-core/src/lib/resource-wrappers/view-resource.component.ts:141`) embeds bare `<mj-entity-viewer>`, losing View Studio, splitters, drawer, quick save, and Agent Context. | Upgrade L2 `<mj-view-workspace>` (`ng-entity-viewer`) to own split layout, density, filter pill bar, AI preview bar, bulk bar, drawer host, and view actions — trimming `DataExplorerDashboardComponent` (`3,635L -> <2,000L`) and giving `UserViewResource` 100% parity + Agent Context. |
| **10** | Eliminating OAuth `localStorage` & `ng-conversations` cross-tab `localStorage` in Phase 7 | `OAuthCallbackComponent` (`oauth-callback.component.ts:288-374`) handles third-party redirects across full-page reload (waiting for `isProviderReady()`), while `mcp-dashboard.component.ts:3765` also has a forbidden dynamic `import('@memberjunction/graphql-dataprovider')`. Meanwhile `ng-conversations/notification.service.ts` uses `localStorage` both for persistent state AND cross-tab window `'storage'` events. | Store OAuth return path in `UserInfoEngine.Instance` (`mj.mcp.oauthReturnPath.v1`) and load via `await UserInfoEngine.Instance.Config(false, provider.CurrentUser)` after `isProviderReady()` in `OAuthCallbackComponent` (also replacing dynamic `import()` in `mcp-dashboard.component.ts` with static import). In `notification.service.ts`, move state to `UserInfoEngine.Instance` and cross-tab broadcast to standard `BroadcastChannel('mj-conversation-notifications')`. |
| **11** | Retired-app redirect trap in `MOVED_NAV_ITEMS` (`moved-nav-items.ts:57`) for Phase 9 | `ResolveMovedNavItem` (`packages/Angular/Explorer/shared/src/lib/moved-nav-items.ts:57`) immediately returns `null` if `oldApp` is missing from `apps`, and `app-routing.module.ts:497` logs `'Application not found'` and aborts when an old app is retired! | Extend `MovedNavItem` with `FromApplicationRetired?: boolean` so `ResolveMovedNavItem` and `app-routing.module.ts` + explicit `MovedNavItemGuard` routes seamlessly redirect `/app/agent-feedback/*`, `/app/file-browser/*`, `/app/realtime-recordings/*`, `/app/theme-studio/*`, and `/app/login-studio/*` plus existing Home pins! |
| **12** | MobileApp live integration invariant (`app-host.itest.ts:42`) & `mj sync push` deletion rules | `packages/MobileApp/src/__tests__/integration/app-host.itest.ts:42` asserts `md.Applications.filter(a => a.Status !== 'Active').length > 0`, AND `mj sync push` does not emit `DELETE` statements on upgraded DBs if a JSON file is simply deleted. | Mark consolidated apps **`"Status": "Deprecated"`**, `DefaultForNewUser: false`, `DefaultNavItems: null` cleanly via declarative `metadata/applications/*.json`, prune their role grants in `.application-roles.json`, move `.field-notes-sample-application.json` to `metadata-optional/mobile-app-sample/`, and keep `retired.size > 0` satisfied so **zero SQL migrations** are needed and all tests pass on fresh + upgraded DBs. |
| **13** | Expose viewing primitives to `ComponentSpec` & support pure-`TS` reusable `MJ: Components` parts | `ComponentSpec.language` (`component-language.ts:14`) accepts ONLY `'jsx' \| 'tsx'` (`'ts'` rejected in `component-spec-language-ops.test.ts:56`); `ComponentCompiler.wrapComponentCode()` (`component-compiler.ts:266-271, 333-422`) wraps EVERY component & dependency in `React.createElement('div', ...)`; `BridgeHostDispatcher` (`bridge-data-provider.ts:1080-1146`) gates `RunView` on static `EntityName` and returns minimal metadata without `DefaultInView`/`IsPrimaryKey`/`DisplayName`/`DeniedReadFields`. Wrapping Data Explorer's core UI inside React `<mj-react-component>` would regress Wave 1 AG Grid/CDK perf and AOT. | Split cleanly via **Dual-Layer L0 + `MJ: Components`**: **(1)** Put framework-free viewing core in **L0 `@memberjunction/viewing-core`** (`"mjUILayer": "runtime"`, sibling of `@memberjunction/ui-primitives-core`) consumed natively by Angular AND React; **(2)** Extend `ComponentSpec`/`ComponentCompiler`/`ComponentLinter` for non-JSX **`language: 'ts'`, `type: 'utility'` parts**, expose host **`utilities.views`** + **`callbacks.OpenUserView`** + Sandbox `dataRequirements.views` FLS scrubbing, ship reusable **TSX viewing `MJ: Components`** (`UserViewViewer`, `EntityDataGrid` v2, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`), and wrap custom TSX views in Angular via `<mj-react-component>`. |
| **14** | Empower `Query Builder` to create `MJ: User Views` safely | `Query Builder` (`metadata/agents/.query-builder-agent.json`) knows only `MJ: Queries` / `ALL_ENTITIES` and has zero `User View` actions; `CoreActions` has only list-from-view actions; `Chief of Staff` delegates to `Query Builder` read-only under policy ceiling (`chief-of-staff-agent.json:888`); raw `Create Record` skips FLS column scrubbing, SQL `WhereClause` dry-run validation, entity read checks, and deep-link generation. | Ship typed **`Create User View`**, **`Update User View`**, **`List User Views`** CoreActions (honoring `ContextUser`, entity `CanRead`, `UI: Own Rows by UserID` RLS, FLS `GetDeniedReadFields(user)` checks, dry-run `RunView` (`MaxRows: 1`) BEFORE `.Save()`, read-only policy ceiling safety, and Explorer deep-link + `OpenResourceCommand` outputs), plus orchestrator decision matrix (`MJ: User View` vs `MJ: Query` vs `Both`). |

---

## 1. PR `#7481` Non-Overlap Contract & Filter Adapter Seam

Ian Zygmunt's open PR **`#7481` (`feat/relationship-aware-structured-filters`)** modifies **51 files** across `metadata/`, `MJCore`, `MJCoreEntities`, `MJCoreEntitiesServer`, `GenericDatabaseProvider`, `SQLServerDataProvider`, `PostgreSQLDataProvider`, `FilterBuilder` (`packages/Angular/Generic/filter-builder`), `entity-viewer`, `list-management`, and tests.

### 1.1 Exact File Ownership & Conflict Matrix

To guarantee zero merge conflicts whether `#7481` merges before, during, or after this epic:

| File Touched by PR `#7481` | Exact Scope Touched by PR `#7481` | This Epic's Non-Conflicting Ownership & Contract |
|---|---|---|
| `packages/MJCore/src/generic/filters/filter.types.ts` | Adds `FilterNode`, `RelatedFilterDescriptor` (`{ related, quantifier: 'any' \| 'none', where }`), `ListFilterDescriptor` (`{ list: { listId }, quantifier: 'any' \| 'none' }`), `RelativeDateValue` (`{ relative: 'last' \| 'next', amount, unit: 'days' }`), `FilterValue`, type guards (`IsRelatedFilter`, `IsListFilter`, `IsRelativeDateValue`). | **DO NOT MODIFY.** Match `#7481`'s exact union shapes structurally in `@memberjunction/viewing-core` `filter-pill.adapter.ts` + resolve `listId -> listName` from `MJ: Lists` so code compiles & renders identically both before and after `#7481`. |
| `packages/MJCoreEntities/src/custom/MJUserViewEntityExtended.ts` | Updates `GenerateWhereClauseFromFilterState` (`:777`, returning `'1 = 0'` `RUNTIME_COMPILED_VIEW_WHERE_CLAUSE` for runtime-compiled filters). | **DO NOT MODIFY** filter compilation methods. When Phase 3 draft rules supersede a rule-builder view, drop `ViewID` and pass `RunViewParams.Filter` (`CompositeFilterDescriptor` object) directly instead of calling `GenerateWhereClauseFromFilterState` into `ExtraFilter`. |
| `packages/MJCoreEntitiesServer/src/custom/MJUserViewEntityServer.server.ts` | `#7481` edits lines `~4, ~91-94, ~244-255, ~344-382` (`FilterState` fingerprint + `validateStructuredFilterState`). | Leave `#7481`'s lines untouched. In **Wave 3A / Slice 2** (after `#7481` merges), add user `CanRead` + `GetDeniedReadFields(user)` checks directly inside `BuildTemplateData` & `BuildRelatedViewsDescription` (`:430-527` on `next`) — never mutate getter-only `EntityInfo.Fields` on a prototype wrapper! |
| `packages/Angular/Generic/filter-builder/**/*` | Adds related-entity, list, relative-date, search-text UI controls (`public-api.ts` exports `FilterBuilderComponent`, `FilterGroupComponent`, `FilterRuleComponent` — no `<mj-filter-dialog>`). | **DO NOT MODIFY** any file inside `filter-builder/`. Compose `<mj-filter-builder>` inside a new `ng-entity-viewer` `<mj-filter-builder-dialog>` (wrapping `<mj-dialog>`) or open `ViewConfigPanelComponent` to its Filters tab via `[Filter]`, `[Fields]`, `(FilterChange)`. |
| `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/entity-data-grid.component.ts` | `#7481` edits `~16` (`UserViewRequiresRuntimeFilterCompilation`) and `~2911-2978` (`RefreshAggregates()` building `aggregateRunParams`). | In **Slice 1** (Wave 1), leave `RefreshAggregates()` untouched. In **Slice 2** (Wave 3A, rebased on `#7481`), extend `#7481`'s `RefreshAggregates()` via `ViewerQueryPlanner.BuildAggregateParams(...)` so `Filter`, `Properties`, `ExtraFilter`, `UserSearchString`, and `ViewID` stay synced with grid rows! |
| `packages/Angular/Generic/entity-viewer/src/lib/entity-viewer/entity-viewer.component.ts` | `#7481` edits `~5`, `~527-540` (`ViewRequiresRuntimeFilterCompilation`), `~1376-1391` (`BuildViewTargetParams`). | Delegate `BuildViewTargetParams` to `@memberjunction/viewing-core`'s `ViewerQueryPlanner`: keep `ViewID` ONLY for `ViewHasProperties`, `CustomWhereClause`, `SmartFilterEnabled`, or un-modified `#7481` runtime-compiled views; drop `ViewID` & pass dynamic `Filter` object when drafts supersede a rule-builder view without `Properties`. |
| `packages/Angular/Generic/entity-viewer/src/lib/view-config-panel/view-config-panel.component.ts` & `.html` | Lines `529-543` HTML (`[AllowRelatedFilters]`, `[AllowListFilters]`) and `~133-137` (`ViewSaveEvent`), `~317-409`, `758-1155`, `2624-2876` TS. | Leave filter-tab bindings and lines `529-543` / `758-1155` untouched. Add additive `CategoryID?: string | null` to `ViewSaveEvent` and host Category selector + `<mj-view-sharing-panel>` inside Identity header / new `'sharing'` tab. |

### 1.2 Zero-Overlap Files Owned Exclusively by This Epic
PR `#7481` makes **ZERO edits** to:
- `packages/Angular/Generic/ui-components/src/lib/split-pane/*` (new `<mj-split-pane>`)
- `packages/Angular/Generic/entity-viewer/src/lib/view-workspace/*` + `filter-pill-bar/*` + `ai-filter-bar/*`
- `packages/Angular/Generic/entity-viewer/src/lib/view-selector/*`
- `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/entity-data-grid.component.html` & `.css`, plus new `grid-context-menu/`, `grid-fk-cell-editor/`, `grid-bulk-action-bar/`, `grid-bulk-edit-dialog/`
- `packages/Angular/Generic/entity-viewer/src/lib/entity-record-detail-panel/*`
- `packages/Angular/Generic/entity-viewer/src/lib/view-types/*` (`KanbanViewType`, `ChartViewType`, `PivotViewType` — `ClusterViewType` untouched!)
- `packages/Angular/Generic/base-forms/src/lib/record-inspector-drawer/*`, `record-comments.component.*`, `record-changes`, `record-tags`
- `packages/MJServer/src/resolvers/SmartFilterPreviewResolver.ts` + `packages/MJServer/src/index.ts`
- `packages/Angular/Explorer/dashboards/**/*`, `packages/Angular/Explorer/explorer-core/**/*`, `packages/Angular/Explorer/shared/**/*`, `packages/Angular/Explorer/explorer-settings/**/*`, `packages/Angular/Generic/conversations/**/*`, `packages/Angular/Generic/file-storage/**/*`
- `metadata/view-types/.view-types.json`, `metadata/applications/*.json`, `metadata/application-roles/.application-roles.json`, `metadata-optional/mobile-app-sample/`
- **Phase 10 & Phase 11 (ZERO `#7481` overlap):** `packages/UI/viewing-core/**/*`, `packages/InteractiveComponents/**/*`, `packages/React/**/*`, `packages/Angular/Generic/react/**/*`, `metadata/components/**/*`, `packages/Actions/CoreActions/src/custom/views/**/*`, `metadata/actions/.user-views-actions.json`, `metadata/agents/.query-builder-agent.json`, `metadata/prompts/templates/query-builder/**/*` (*Note: Wave 2A / `Phase 10A` `@memberjunction/viewing-core` sits softly after `#7481` merges or uses structural filter typing so `FilterPillAdapter` natively renders `#7481` `Exists` nodes; Wave 2B / `Phase 11` has zero dependency on `#7481` and can run in parallel immediately*).

### 1.3 Filter Pill Adapter Contract (`filter-pill.adapter.ts` — Exact PR `#7481` Shapes)
File: `packages/UI/viewing-core/src/filters/filter-pill.adapter.ts` (consumed by both Angular `<mj-filter-pill-bar>` and Phase 10B TSX `<FilterPillBar>`):
```typescript
/** Exact PR #7481 RelativeDateValue shape (`packages/MJCore/src/generic/filters/filter.types.ts`). */
export interface StructuredRelativeDate {
    relative: 'last' | 'next';
    amount: number;
    unit: 'days';
}

/** Exact PR #7481 RelatedFilterReference union (no top-level `kind` on descriptor). */
export type StructuredRelatedReference =
    | { kind: 'reverse'; relatedEntity: string; joinField: string; entityKeyField?: string }
    | { kind: 'forward'; field: string; relatedEntity?: string }
    | { kind: 'polymorphic'; relatedEntity: string; recordIdField: string };

/** Discriminated union matching PR #7481 `FilterNode` (`filter.types.ts`) structurally. */
export type ExtendedFilterNode =
    | {
          logic: 'and' | 'or';
          filters: ExtendedFilterNode[];
      }
    | {
          field: string;
          operator: string;
          value: unknown;
      }
    | {
          related: StructuredRelatedReference;
          quantifier: 'any' | 'none';
          where: { logic: 'and' | 'or'; filters: ExtendedFilterNode[] };
      }
    | {
          list: { listId: string };
          quantifier: 'any' | 'none';
      };

export interface FilterPillAdapterOptions {
    /** Resolves `list.listId` from `MJ: Lists` cache; falls back to `#<shortId>` when async lookup is pending. */
    ResolveListName?: (listId: string) => string | undefined;
    FieldDisplayNames?: ReadonlyMap<string, string>;
}

export interface FilterPillViewModel {
    Path: string;
    Kind: 'field' | 'related' | 'list' | 'group' | 'smart-ai' | 'user-search';
    FieldLabel: string;
    FieldName?: string;
    OperatorLabel: string;
    ValueLabel: string;
    Quantifier?: 'any' | 'none';
    ListID?: string;
    Combinator: 'AND' | 'OR';
    RawNode: ExtendedFilterNode;
}
```
- **Exact `#7481` discrimination:**
  - Simple leaf: `'field' in node && 'operator' in node`; inspects `value` with `IsRelativeDateValue`-matching check (`value.relative === 'last' | 'next' && typeof value.amount === 'number' && value.unit === 'days'`) to format pills like `[CreatedAt: Last 30 days ×]`.
  - Related hop (`'related' in node && 'quantifier' in node && 'where' in node`): formats `[Has <relatedEntity>: ... ×]` (`quantifier === 'any'`) or `[No <relatedEntity>: ... ×]` (`quantifier === 'none'`), summarizing nested `node.where.filters` (including multi-hop nested `related` nodes!).
  - List membership (`'list' in node && 'quantifier' in node && !('where' in node)`): collects `listId`s (`CollectListFilterIds`), triggers async `MJ: Lists` name resolution (`FilterPillBar` resolves accessible list names once per view via `RunView`), and formats `[In List: <Name> ×]` / `[Not in List: <Name> ×]`.
  - Complex `or` sub-groups (`'logic' in node && node.logic === 'or'`): collapse into a single clickable `Kind: 'group'` summary pill (`"(Any of 3 rules)"` opening `<mj-filter-builder-dialog>` — wrapping `<mj-filter-builder>` in `<mj-dialog>` inside `ng-entity-viewer` — or `ViewConfigPanelComponent` Filters tab) rather than lossy flattening.
  - Grid cell *"Filter by this value"* / *"Exclude value"* injects standard `{ field, operator, value }` leaves via `ImmutableCloneFilter` into **ephemeral preview state** (`DraftFilterState`).

---

## 2. Metadata, Schema, Changeset & Package Dependency Architecture

### 2.1 Zero SQL Migrations Verification (All 11 Phases)

| Capability | Backing Store / Entity Already in Repo | SQL Migration Needed? |
|---|---|---|
| Layout splitters, sidebar collapse, density, active drawer tab, 17 app UI prefs | `MJ: User Settings` via `UserInfoEngine.Instance` | **None** |
| ViewType plugins (`Kanban`, `Chart`, `Pivot`) | `MJ: View Types` via `metadata/view-types/.view-types.json` + `mj sync push` | **None** |
| Per-view `ViewTypeID` + opaque configs | `MJ: User Views.ViewTypeID` & `DisplayState.viewTypeConfigs[]` (`IDisplayState`) | **None** |
| View Categories & sharing (`User`/`Role` `View`/`Edit`/`Owner`) | `MJ: User View Categories`, `MJ: User Views.CategoryID`, `MJ: User Views.IsShared`, `MJ: Resource Permissions` | **None** |
| Pin View to Home / Add View to Dashboard | `HomeAppPinService` (`MJ: User Settings`) & `MJ: Dashboards` (`View` part type) | **None** |
| Built-in App Catalog consolidation (`37 -> ~26`) | `metadata/applications/.*.json`, `metadata/application-roles/.application-roles.json`, `metadata-optional/` | **None** (`mj sync push` generates release-time consolidated sync only!) |
| Reusable `TS`/`TSX` Viewing `MJ: Components` (`UserViewViewer`, `EntityDataGrid` v2, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid`, TS utility parts) | `MJ: Components` (`Specification` JSON column already stores `language`/`code`/`dependencies`/`typeDefinitions`) + `@memberjunction/viewing-core` npm package | **None** |
| Query Builder User View Actions & Agent Prompts | `MJ: Actions`, `MJ: Action Params`, `MJ: AI Agents`, `MJ: AI Agent Actions`, `MJ: AI Prompts` via declarative `metadata/*.json` | **None** |

### 2.2 Changeset Bump Rule (`.claude/rules/changesets.md`)
- Because **Phase 5** (`metadata/view-types/.view-types.json`), **Phase 9** (`metadata/applications/.*.json`, `metadata/application-roles/.application-roles.json`), **Phase 10B** (`metadata/components/**`), and **Phase 11** (`metadata/actions/.user-views-actions.json`, `metadata/agents/.query-builder-agent.json`, `metadata/prompts/**`) modify files under `metadata/` (non-doc JSON), **the Mega-Epic PR (and any slice/PR batch touching `metadata/`) MUST carry a `minor` changeset bump** in `.changeset/<slug>.md` naming every `@memberjunction/*` package whose source files changed (`check:changeset` validates both directions).
- If Phases 1–4 / 6–8 / 10A ship as intermediate code-only PRs without `metadata/` changes, those use **`patch`** bumps; a docs-only PR under `plans/` needs **no** changeset.

### 2.3 Declarative Metadata Additions (`metadata/view-types/.view-types.json`)
Add 3 active view types following `metadata/CLAUDE.md` (no `sync` block, explicit lowercase UUIDs generated via `uuidgen` during execution):
- **`Kanban`** (`DriverClass: "KanbanViewType"`, `PropertySheetDriverClass: "KanbanViewType"`, `Icon: "fa-solid fa-table-columns"`, `Sequence: 60`, `IsActive: 1`, `SupportsConfiguration: 1`)
- **`Chart`** (`DriverClass: "ChartViewType"`, `PropertySheetDriverClass: "ChartViewType"`, `Icon: "fa-solid fa-chart-column"`, `Sequence: 70`, `IsActive: 1`, `SupportsConfiguration: 1`)
- **`Pivot`** (`DisplayName: "Grouped / Pivot"`, `DriverClass: "PivotViewType"`, `PropertySheetDriverClass: "PivotViewType"`, `Icon: "fa-solid fa-table-pivot"`, `Sequence: 80`, `IsActive: 1`, `SupportsConfiguration: 1`)

### 2.4 Acyclic Workspace Package Dependency DAG (`check:ui-layers` & `check:browser-manifest` Safe)
```
@memberjunction/core -> @memberjunction/core-entities (Data/ORM base)
        ▲
@memberjunction/ui-primitives-core (L0 Design Tokens & Core Primitives — existing)
@memberjunction/viewing-core (NEW L0 Runtime: "mjUILayer": "runtime", ZERO @angular/* / React deps)
        ▲
        ├──────────────────────────────────────────────────────┐
        ▼                                                      ▼
@memberjunction/ng-ui-components (L1: <mj-split-pane>)    @memberjunction/interactive-component-types (ts/tsx + views/OpenUserView contracts)
        ▲                                                      ▲
@memberjunction/ng-shared (L2/Shared: UIE helpers/routes) @memberjunction/react-runtime (L0/React: language:'ts' utility parts + utilities.views)
        ▲                                                 @memberjunction/react-linter (TS utility check + declarations)
        ├──────────────────────────────────────────────────────┘
        ▼
@memberjunction/ng-react (L2: <mj-react-component>, BridgeHostDispatcher FLS + dataRequirements.views)
@memberjunction/ng-entity-viewer (L2: consumes @memberjunction/viewing-core directly; adds BaseRecordDrawerDriver + 3 ViewTypes + Filter/AI/Bulk bars)
        ▲
@memberjunction/ng-base-forms (L2: adds RichRecordInspectorDrawerComponent + Mode='inline' comments)
@memberjunction/ng-record-changes & ng-record-tags (L2: add Embedded mode)
@memberjunction/ng-conversations (L2: BroadcastChannel + UserInfoEngine notification store)
@memberjunction/ng-file-storage (L2: remove FileBrowserResource L3 wrapper + last *ngIf)
        ▲
@memberjunction/ng-explorer-core & @memberjunction/ng-dashboards (L3: UserViewResource parity, thinned DataExplorer, Phase 7-9 modernization)
@memberjunction/core-actions (Server Actions: Phase 11 Create/Update/List User Views)
```

---

## 3. Detailed Phase-by-Phase Blueprint (Phases 1–11)

---

### Phase 1: Workspace Ergonomics, Persisted Splitters & `UserViewResource` Parity

#### 1.1 Accessible `<mj-split-pane>` Widget (`@memberjunction/ng-ui-components`)
- Create `packages/Angular/Generic/ui-components/src/lib/split-pane/split-pane.component.ts` (+ `.html`, `.css`, `.dom.test.ts`), wrapping `angular-split` (`<as-split>` — verify `angular-split: ^20.0.0` in `ui-components/package.json`) and exporting `MJSplitPaneComponent`.
- Inputs (strict PascalCase): `Direction: 'horizontal' | 'vertical' = 'horizontal'`, `PrimarySizePx = 280`, `SecondarySizePx: number | null = null`, `MinPrimaryPx = 180`, `MaxPrimaryPx = 600`, `MinSecondaryPx = 280`, `MaxSecondaryPx = 760`, `ShowSecondary = true`, `Collapsed = false`, `GutterSizePx = 6`.
- Outputs: `SizeChange`, `DragEnd`.
- Accessibility: gutter template carries `role="separator"`, `aria-orientation`, `tabindex="0"`, `aria-valuenow/min/max`, `Arrow` (±16px) / `Shift+Arrow` (±48px) resize, double-click reset, focus ring compliant (`check:focus-ring`), zero hardcoded colors.

#### 1.2 Persisted User Workspace Preferences via `UserInfoEngine` (Zero `localStorage`)
- Create `packages/Angular/Generic/entity-viewer/src/lib/models/workspace-preferences.ts` storing `DataExplorerLayoutPrefsV1` under key `'mj.dataExplorer.layout.v1'` (`NavSidebarWidthPx`, `NavSidebarCollapsed`, `DetailDrawerWidthPx`, `GridDensity: 'compact' | 'comfortable' | 'spacious'`, `DetailDrawerTab: 'summary' | 'comments' | 'history' | 'tags'`) with named constants carrying explanatory comments (`check:limits-literals`), backed by `UserInfoEngine.Instance.GetSetting` / `SetSettingDebounced` with safe `try/catch` defaults. Verify zero `localStorage` in `DataExplorer` (`data-explorer-primitives-and-widget.spec.ts:77`).

#### 1.3 `ViewWorkspaceComponent` Upgrades & L3 Parity Host
- Update `packages/Angular/Generic/entity-viewer/src/lib/view-workspace/view-workspace.component.*`:
  1. Host primary `<mj-entity-viewer>` + secondary Record Drawer slot inside `<mj-split-pane>`, persisting `DetailDrawerWidthPx`.
  2. Add `Density` selector pill (`compact` 32px / `comfortable` 40px / `spacious` 52px) forwarded into `EntityDataGridComponent.Density`.
  3. Add Resource Action hooks (`ShowOpenInTabButton`, `ShowPinToHomeButton`, `ShowAddToDashboardButton`, `IsPinnedToHome`, `PinToHomeRequested`, `AddToDashboardRequested`).
  4. Resolve `ClassFactory.CreateInstance<BaseRecordDrawerDriver>(BaseRecordDrawerDriver, 'RichRecordInspectorDrawer')` into a `ViewContainerRef` when a record is selected, falling back to existing `<mj-entity-record-detail-panel>` when absent.
  5. Host Phase 3 `FilterPillBar`, `AiFilterBar`, and `Unsaved filter/sort preview — Save / Save as New / Discard` banner inside `ViewWorkspaceComponent`.

#### 1.4 `UserViewResource` (`explorer-core`) & `DataExplorerDashboardComponent` Diet (`dashboards`)
- Replace raw `<mj-entity-viewer>` in `packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/view-resource.component.*` (`export class UserViewResource`) with `<mj-view-workspace>`, wire single-click -> Phase 4 drawer & double-click -> `NavigationService.OpenEntityRecord`, and fix its 3 raw `<button>` tags & legacy `--text-primary` CSS fallbacks.
- Slim `DataExplorerDashboardComponent` (`3,635L -> <2,000L`) by delegating workspace chrome/splitters/draft state to `<mj-view-workspace>` and hosting `<mj-explorer-navigation-panel>` inside `<mj-split-pane>`.
- Update `packages/Angular/Explorer/dashboards/src/DataExplorer/data-explorer-agent-context.ts` (replacing hardcoded `VALID_VIEW_MODES` at line 14 with `ViewTypeEngine.Instance.GetAvailableViewTypeRows(entity, provider)`) so co-agents discover & control `Calendar`, `Cluster`, `Kanban`, `Chart`, and `Pivot`.

---

### Phase 2: Spreadsheet-Grade Grid Interaction, FLS-Gated Inline Editing & Bulk Action Bar

#### 2.1 Keyboard Navigation & Safe Cell Focus (`entity-data-grid.component.*`)
- Parameterize `[suppressCellFocus]="!AllowCellFocus"` (`AllowCellFocus` defaulting `true` inside `GridViewConfig` for Data Explorer/ViewWorkspace while remaining opt-out for read-only mini tables) so lines `459` and `482` safely support `Arrow` keys, `Tab`/`Shift+Tab`, `Enter`/`F2` (edit when permitted, else `AfterRowDoubleClick`), `Escape` (cancel edit with `stopPropagation()`), `Cmd/Ctrl+C` (cell copy / multi-row TSV), and `j`/`k` row stepping (preserving `.cell-fk-link` short-circuit on `OnAgCellClicked`).

#### 2.2 Header & Cell Right-Click Context Menus
- Create `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/grid-context-menu/grid-context-menu.component.*` (.dom.test.ts):
  - **Cell Menu:** Copy Value, *Filter: Equals this value*, *Filter: Exclude this value* (emitting `@Output() QuickFilterRequested = new EventEmitter<FilterDescriptor>()`), Edit Cell (permission/FLS-gated), Open Record / Inspect in Drawer, Open Related Record.
  - **Header Menu:** Sort Asc/Desc/Clear, Pin Left/Right/Unpin, Hide Column (`VisibleColumns > 1`), Auto-size Column / All.

#### 2.3 FLS + RLS + EntityPermission + Optimistic Concurrency Inline Cell Editing
- Create `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/utils/grid-edit-session.util.ts` (.test.ts) & `grid-fk-cell-editor/grid-fk-cell-editor.component.*`:
  - Hook onto `EntityDataGridComponent`'s existing `EditMode`, `_editingRowKey`, `_pendingChanges`, and 10 `Before*`/`After*` events.
  - **Strict Eligibility (`CanInlineEditField`):** Refuse when `EditMode === 'none'`, `!AllowInlineEdit`, `!entityInfo.GetUserPermisions(user).CanUpdate`, `ReadOnly`, `IsPrimaryKey`, `AutoIncrement`, `IsVirtual`, `IsBinaryFieldType`, `__mj_*`, `!AllowUpdateAPI`, `Encrypt === true`, rich HTML/JSON blobs, OR present in precomputed sets **`entityInfo.GetDeniedReadFields(user)`** (`entityInfo.ts:4636`) / **`entityInfo.GetDeniedUpdateFields(user)`** (`entityInfo.ts:4709`). Compute denied sets once per `(entityInfo, user)` in `onParamsChanged()` — NEVER call single-field `IsFieldUpdatableByUser` in per-row loops (`entityInfo.ts:4660`).
  - **Type Editors:** text (`maxLength`), int/decimal numeric, boolean checkbox, `EntityFieldValues` picklist dropdown, timezone-safe date/dateonly (`IsDateOnlySQLType`), and lightweight `MjGridFkCellEditorComponent` (`MaxRows: 20`, scoped to `ProviderToUse`).
  - **Persistence & Concurrency Recovery:** Hydrate `BaseEntity` via `LoadFromData(originalRowSnapshot)` -> assign `entityObj.GetFieldByName(field.Name)!.Value = parsedNewValue` (NEVER `.Get()`/`.Set()`) -> `await entityObj.Save()`.
    - On success: update `RowData` + `_rowDataMap` snapshot with `entityObj.GetAll()` (refreshing `__mj_UpdatedAt` & virtual fields for subsequent edits) + emit `recordMutated` on `IViewRenderer` + 1.2s `--mj-status-success-bg` flash.
    - On `LatestResult?.ConcurrencyConflict?.ConflictingFields?.length`: revert cell + banner *"Another user modified <Field>. [Reload Latest]"*.
    - On validation/RLS denial: revert cell + `--mj-status-error` toast with `LatestResult?.CompleteMessage`.

#### 2.4 Floating Multi-Select Bulk Action Bar
- Create `grid-bulk-action-bar/` & `grid-bulk-edit-dialog/` in `entity-data-grid/`:
  - Floating bottom bar when `SelectedKeys.length > 0`: `<N> selected`, Clear, **Bulk Edit** (`CanUpdate`, max chunk `MAX_BULK_EDIT_RECORDS = 100`, using `provider.CreateTransactionGroup()` + `LoadFromData` + `GetFieldByName` + `tg.Submit()`), **Add to List**, **Export Selected**, **Merge** (exactly 2 selected + `AllowRecordMerge` + `CanUpdate` + `CanDelete`), **Delete** (`CanDelete` + confirm dialog — Primary/Confirm LEFT, Cancel RIGHT).

---

### Phase 3: Inline Filter Pill Bar & Live AI "Ask / Filter Data" Preview Bar

#### 3.1 Ephemeral Live Preview State Machine & Dynamic Target Routing (`workspace-draft-state.ts` + `ViewerQueryPlanner`)
- Manage `CommittedFilterState`, `DraftFilterState`, `DraftSmartFilterPrompt`, `DraftSmartFilterWhereClause`, `DraftSmartFilterExplanation`, `DraftSortState`, and `HasDraftChanges` on `ViewWorkspaceComponent` (`DraftFilter: CompositeFilterDescriptor | null` / `AdditiveExtraFilter: string | null` on `EntityViewerComponent`).
- **Critical `RunViewParams` Routing Rules (Fixing `ViewID` + `Filter` ANDing & `#7481` `'1 = 0'` traps):**
  1. **Rule-Builder Saved Views WITHOUT `Properties` (`!view || (!view.CustomWhereClause && !view.SmartFilterEnabled && !this.ViewHasProperties)`):**
     - When `HasDraftChanges` is false: preserve exact baseline / `#7481` behavior (`ViewID` when `ViewRequiresRuntimeFilterCompilation`, else `{ EntityName, ExtraFilter: view?.WhereClause }`).
     - When `HasDraftChanges` is **true** (pill edited/added/removed, or AI preview applied): **DROP `ViewID` and `ViewEntity`** and run **dynamically**:
       ```typescript
       {
         EntityName: entity.Name,
         ...(DraftFilter?.filters.length ? { Filter: DraftFilter } : {}),
         ...(DraftSmartWhereClause ? { ExtraFilter: DraftSmartWhereClause } : {}),
         ...abvSpread,
         Fields: effectiveFields,
       }
       ```
       Never pass `JSON.stringify(DraftFilter)` to `RunViewParams.Filter` (`runView.ts:398` takes a `CompositeFilterDescriptor` object), never call `GenerateWhereClauseFromFilterState` for `ExtraFilter` (it returns `'1 = 0'` `RUNTIME_COMPILED_VIEW_WHERE_CLAUSE` for related/list/relative-date filters at `MJUserViewEntityExtended.ts:783-785`), and never keep `ViewID` beside superseding `Filter` (since `GenericDatabaseProvider.ts:5416-5461` ANDs `ViewID`'s clause with `Filter`, which would contradict broadened pills!). If `!entity.AllowAllRowsAPI` and removing all pills would leave both `Filter` and `ExtraFilter` empty, keep a 1-rule guard / clear user prompt rather than issuing an illegal empty dynamic view.
  2. **Views WITH `Properties`, `CustomWhereClause`, OR `SmartFilterEnabled`:**
     - **MUST keep `ViewID` + `ViewEntity` (+ `Properties`)** (`entity-viewer.component.ts:1382-1391`) so server-enforced property predicates, owner `CustomWhereClause`, or saved Smart Filter SQL keep running.
     - Render `[🔒 Saved View Filter]` / `[⚡ View Property]` locked base chips in the pill bar and treat any added user pills (`Filter: DraftAdditiveFilter`) or AI preview (`ExtraFilter: DraftSmartWhereClause`) strictly as **additive (`AND`ed onto `ViewID`)**.

#### 3.2 Filter Pill Bar (`filter-pill-bar.component.*`), Filter Dialog & Aggregate Footer Sync
- Compact pill strip above grid rendering `FilterPillViewModel[]` (`[Status = Active ×]`, `[CreatedAt: Last 30 days ×]`, `[🤖 "records created this quarter" ×]`, `[Has Orders: Status = Open ×]`, `[In List: VIPs ×]`, `[+ Add Filter]`), plus inline dirty banner: **`Save`** (gated on `UserCanEdit`), **`Save as New View`**, **`Discard`**. Clicking `Kind: 'group'` or `[+ Add Filter]` opens a new **`<mj-filter-builder-dialog>`** inside `ng-entity-viewer` (wrapping `<mj-filter-builder>` inside `<mj-dialog>`, keeping `@memberjunction/ng-filter-builder` 100% untouched!) OR switches `ViewConfigPanelComponent` to its Filters tab.
- **Aggregate Footer Sync (`EntityDataGridComponent.RefreshAggregates`):** Building cleanly on `#7481`'s `RefreshAggregates()` (`entity-data-grid.component.ts:2911-2978`), construct `aggregateRunParams` from the **exact active `BuildViewTargetParams` / `this._params`** (propagating `ViewID`, `ViewEntity`, `Properties`, **`Filter`**, `ExtraFilter`, `UserSearchString`, and `AlternateBaseView` alongside `MaxRows: 0`, `Aggregates: aggregateExpressions`) via `ViewerQueryPlanner.BuildAggregateParams(...)` so aggregate footer totals always match filtered draft rows!

#### 3.3 Live AI Preview Bar + Standalone `PreviewSmartFilter` GraphQL Resolver & Server FLS Fix
- **Server File 1 (New, zero overlap with `RunViewResolver.ts`):** `packages/MJServer/src/resolvers/SmartFilterPreviewResolver.ts` exported in `packages/MJServer/src/index.ts`:
  - Extract `const userInfo = this.GetUserFromPayload(context.userPayload)` (`ResolverBase.ts:2324`) and `const provider = GetReadOnlyProvider(context.providers)`.
  - Enforce `configInfo.enableSmartFilters !== false` (`packages/MJServer/src/config.ts:158`) and `entityInfo.CheckPermissions(userInfo, EntityPermissionType.Read)` (`entityInfo.ts:5857`).
  - Instantiate `const tempView = await provider.GetEntityObject<MJUserViewEntityServer>('MJ: User Views', userInfo)` so `tempView.ContextCurrentUser` is populated; if `alternateBaseView` is supplied, verify `entityInfo.GetAlternateBaseView(alternateBaseView)?.IsUsable` and **set `tempView.AlternateBaseView = alternateBaseView` BEFORE calling `tempView.GenerateSmartFilterWhereClause(prompt, entityInfo)`** (`MJUserViewEntityServer.server.ts:340, 431`, without calling `.Save()`).
  - **NEVER** clone/shadow `EntityInfo.Fields` (`entityInfo.ts:5063` is getter-only and throws `TypeError` in strict mode!). Instead, screen returned SQL via canonical platform AST screens (**zero regex FLS scan**):
    1. **`this.assertClientClauseUsesEntityBaseViews(whereClause, 'SmartFilterPreview', provider as unknown as IMetadataProvider, userInfo)`** (`ResolverBase.ts:1571`), AND
    2. `provider.ValidateUserProvidedSQLClause` + **`FieldSecuritySQLGate.FindViolation(transformedClause, { User: userInfo, Dialect: provider.PlatformKey, Catalog: provider.Entities, TargetEntity: entityInfo })`** (`@memberjunction/core`, exact gate shared with `RunView`).
- **Server File 2 (`MJUserViewEntityServer.server.ts`, Wave 3A after `#7481` merges, disjoint block at `:430-527`):**
  - Filter `BuildTemplateData(entityInfo)` fields using `entityInfo.GetDeniedReadFields(user)` (`!denied.has(f.Name.toLowerCase())`), gate `listsFields`/`listDetailsFields` on read access to `MJ: Lists`/`MJ: List Details`, AND in `BuildRelatedViewsDescription(entityInfo, md, processedViews)` check `Boolean(e.GetUserPermisions(user)?.CanRead)` + `!e.GetDeniedReadFields(user).has(ef.Name.toLowerCase())` for every FK and related entity so restricted users neither crash nor leak unreadable related-entity schemas into LLM prompts (securing BOTH live preview AND saved Smart Filters!).
- **Client UI:** `PreviewSmartFilter` helper on `GraphQLDataProvider` + `ai-filter-bar.component.*` rendering above the grid.

---

### Phase 4: Tabbed, Resizable L2 Slide-In Record Inspector Drawer

#### 4.1 Zero-Cycle Driver Architecture (`ng-entity-viewer` <-> `ng-base-forms`)
- Define abstract `BaseRecordDrawerDriver` in `packages/Angular/Generic/entity-viewer/src/lib/entity-record-detail-panel/record-drawer-driver.ts`.
- Implement `RichRecordInspectorDrawerComponent` (`@RegisterClass(BaseRecordDrawerDriver, 'RichRecordInspectorDrawer')`) in `packages/Angular/Generic/base-forms/src/lib/record-inspector-drawer/` with `LoadRichRecordInspectorDrawer()` called from `BaseFormsModule` (included in `mj:manifest`).

#### 4.2 Non-Breaking `Embedded` / `inline` Modes on Existing L2 Widgets
1. **`RecordChangesComponent`** (`packages/Angular/Generic/record-changes/src/lib/ng-record-changes.component.ts` & `.html`): Add `@Input() Embedded = false` extracting `<ng-template #changesBody>` so `Embedded=true` skips outer `<mj-slide-panel>`.
2. **`RecordTagsComponent`** (`packages/Angular/Generic/record-tags/src/lib/record-tags.component.ts` & `.html`): Add `@Input() Embedded = false` wrapping `<ng-template #tagsBody>`.
3. **`MjRecordCommentsComponent`** (`packages/Angular/Generic/base-forms/src/lib/comments/record-comments.component.ts` & `.html`): Widen `@Input() Mode: 'drawer' | 'popover' | 'inline' = 'drawer'` so `Mode="inline"` renders flush inside the tab with `FieldSuggestionCardComponent` Accept/Reject/Undo cards & `DriverRecordMutated` sync!

#### 4.3 Drawer Tabs & Hydration
- Hydrate selected record on open/step (`j` / `k` / Prev / Next) via `entityObj.Load(BuildCompositeKey(record, entity))` (`BaseEntity.Load` enforces full FLS & RLS even when Phase 6 grid fetched narrowed `Fields`).
- 4 ARIA `role="tablist"` tabs: **Summary / Quick Edit** (inline `<mj-form-field>` save syncing directly to grid row), **Comments & Suggestions** (`<mj-record-comments Mode="inline">` + badge count), **History** (`<mj-record-changes [Embedded]="true">` when `TrackRecordChanges`), **Tags** (`<mj-record-tags [Embedded]="true">`).

---

### Phase 5: ViewType Plugins (`Kanban`, `Chart`, `Pivot`) + Granular Sharing & Pinning

#### 5.1 Three Pluggable `IViewTypeDescriptor` Plugins (`@memberjunction/ng-entity-viewer`)
Add `@memberjunction/ng-kanban`, `@memberjunction/ng-charts`, and `@memberjunction/ng-resource-permissions` to `packages/Angular/Generic/entity-viewer/package.json` (`pnpm install` at root) and register descriptors in `LoadViewTypeDescriptors()`:
1. **`KanbanViewType` (`DriverClass: 'KanbanViewType'`):** Wraps `<mj-kanban-board>`. `IsAvailableFor` checks discrete picklist/boolean/lookup fields. FLS/permission-gated `(CardMoved)` persists via `LoadFromData` -> `GetFieldByName(groupByField)!.Value` -> `Save()`, reverting on refusal.
2. **`ChartViewType` (`DriverClass: 'ChartViewType'`):** Wraps `<mj-bar-chart>`, `<mj-area-chart>`, `<mj-donut-chart>` using `--mj-viz-1..8` tokens (`count`/`sum`/`avg`, Bar/Area/Donut, click-slice drilldown filter).
3. **`PivotViewType` (`DriverClass: 'PivotViewType'`):** Zero-Enterprise pure TypeScript/Angular grouped & 2D cross-tab matrix (`rowGroupField` x optional `colPivotField` + `count`/`sum`/`avg`/`min`/`max` + grand totals + click-cell drilldown).

#### 5.2 Categories, Granular Permissions, Pin to Home & Add to Dashboard
- **Categories:** Load/filter/create `MJ: User View Categories` (`ViewEntity.CategoryID`), grouping `ViewSelectorComponent` saved views by category.
- **Sharing Workbench (`ViewSharingPanelComponent`):** Hosts `<mj-resource-permissions [PermissionTypes]="['Role', 'User']" [PermissionLevels]="['View', 'Edit', 'Owner']">` cleanly once `ViewEntity.ID` exists (staging pre-save grants on "Save as New View"). Auto-syncs `view.IsShared = true` whenever >= 1 Approved share exists (and offers 1-click `'UI'` Role grant when sharing so RLS `UI: Own or Shared User Views` and `ResourcePermissionEngine` align!), refreshing `ResourcePermissionEngine` & `UserViewEngine` on save.
- **Pin to Home (`HomeAppPinService`):** Use exact camelCase `viewId: view.ID` required by `home-pin.service.ts:256` & `home-dashboard.component.ts:2638, 3283`:
  `Configuration: { Entity: entity.Name, viewId: view.ID, recordId: view.ID, resourceType: 'User Views' }`.
- **Add to Dashboard (`DashboardEngine`):** Pick an editable dashboard (`CanEdit`), append a `'View'` part via `AddPartToBaseLayout` (`dashboard-layer-state.ts:648`) or `AddCardGridUserPart` (`card-grid-layout.ts:624`) with `{ type: 'View', viewId: view.ID, entityName: entity.Name }` matching `ViewPartComponent.loadContent()`.

---

### Phase 6: Wire Performance (`Fields` + Columnar + `AfterKey` + `ABV`) & `entity-viewer` Polish

1. **Plugin-Aware `Fields` Projection:** Add optional `GetRequiredFields?(entity, config): string[] | null` on `IViewRenderer` (`view-type.contracts.ts`). Implement on `GridViewRendererComponent` delegating to `ComputeFieldsList` (`packages/Angular/Generic/entity-viewer/src/lib/utils/record.util.ts`) ensuring PKs, visible cols, `NameField`, active sort cols, `__mj_UpdatedAt`, and FK/polymorphic `EntityIDFieldName` pairs are preserved while omitting unused `nvarchar(max)` blobs; auto-reload on view-type switch if new renderer needs omitted columns.
2. **Wave 7 `WireFormat: 'columnar'` + `AfterKey` Seek Cursors + Count Memoization (`viewer-query-planner.util.ts`):**
   - Pass `WireFormat: 'columnar'` on paged & export `RunView` params (`GraphQLDataProvider` transparently decodes via `DeserializeColumnarRows`).
   - Maintain a page-cursor map; use `AfterKey` ONLY when `entity.PrimaryKeys.length === 1 && (!orderBy || orderByReferencesOnlyPK) && (page === 1 || cursorMap.has(page))`, seamlessly falling back to `StartRow` for multi-column PKs, non-PK sorts, or arbitrary page jumps (`AfterKeyNotSupportedError` impossible!).
   - Memoize `[entity, viewId, extraFilter, filter, abv, properties, userSearchString]`; on subsequent page turns with matching fingerprint, fire **1** `RunView` call with `SkipTotalRowCount: true` instead of firing duplicate `[data, count_only]`.
3. **Quick `AlternateBaseView` Switcher Pill:** Surface `Entity.AlternateBaseViews.filter(v => v.IsUsable)` right in `ViewWorkspaceComponent` toolbar.
4. **Design-System Hygiene (`entity-viewer` + `DataExplorer`):** Clean all CSS hex/rgba colors (~46 across both) and raw `<button>` tags in touched templates, verifying `pnpm run check:ui` green.

---

### Phase 7: Platform-Wide `UserInfoEngine` State Persistence & URL Deep-Linking

#### 7.1 Eradicate All 4 Runtime `localStorage` / `sessionStorage` Leaks (100% Compliance)
Every verified runtime browser-storage violation in Explorer + Generic UI is eliminated:

| # | Package & File (Verified Exact Lines) | Legacy Keys / Purpose | Replacement via `UserInfoEngine.Instance` / Web Standard |
|---|---|---|---|
| **1** | `packages/Angular/Explorer/dashboards/src/DashboardBrowser/dashboard-browser-resource.component.ts:1503, 1512` | `'dashboard-browser-view-mode'` (`'cards' \| 'list'`) | Move to `UserInfoEngine.Instance.GetSetting` / `SetSettingDebounced` under `'DashboardBrowser.ViewMode'` (right beside existing `RAIL_COLLAPSED_SETTING` at line `1507`). |
| **2** | `packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/clusters/cluster-visualization-resource.component.ts:970, 983, 1007` | `buildEnvScopedKey(LAST_SESSION_BASE_KEY)` | Move to `UserInfoEngine.Instance` setting key `'mj.knowledgeHub.clusters.lastSession.v1'` (retaining existing `stripVectorsFromResult` compaction + bounding points if exceeding size cap). |
| **3** | `packages/Angular/Explorer/dashboards/src/MCP/mcp-dashboard.component.ts:3732-3735` + `packages/Angular/Explorer/explorer-core/src/lib/oauth/oauth-callback.component.ts:288-291, 351-354, 374` | `oauth_return_url` / `oauth_return_path` in `localStorage` & `sessionStorage` | Persist `currentPath` via `await UserInfoEngine.Instance.SetSetting('mj.mcp.oauthReturnPath.v1', currentPath)` before external redirect; inside `OAuthCallbackComponent` (which ALREADY awaits `isProviderReady()`), call `await UserInfoEngine.Instance.Config(false, provider.CurrentUser)` then read & clear `'mj.mcp.oauthReturnPath.v1'`. Also convert dynamic `import('@memberjunction/graphql-dataprovider')` (`mcp-dashboard.component.ts:3765`) to a standard static import (`check:dynamic-imports`!). |
| **4** | `packages/Angular/Generic/conversations/src/lib/services/notification.service.ts:574, 599, 612, 623` | `STORAGE_KEY` + `STORAGE_EVENT_KEY` (`window 'storage'` cross-tab sync) | Persist unread notification state & preferences via `UserInfoEngine.Instance` (`'mj.conversations.notifications.v1'`); replace `localStorage` cross-tab broadcast with **`BroadcastChannel('mj-conversation-notifications')`** (guarded when `typeof BroadcastChannel === 'undefined'` in SSR/tests) — zero `localStorage` anywhere in runtime code! |

#### 7.2 Standard Workspace Preference Helpers + Persistence Across All 17 Stateless Active Apps
- Add a tiny typed utility `packages/Angular/Explorer/shared/src/lib/user-preference.helper.ts` (`ReadUserJsonSetting<T>(key, fallback, parser?)` & `WriteUserJsonSettingDebounced<T>(key, value)`) exported from `@memberjunction/ng-shared`, backed exclusively by `UserInfoEngine.Instance`.
- Wire versioned `UserInfoEngine` preference keys (`mj.<app>.prefs.v1`) + accessible `<mj-split-pane>` (for multi-pane views) across all **17** active apps currently lacking resource-level persistence:

| # | App | Target Resource / Component Files | Persisted State Schema (`UserInfoEngine.Instance`) |
|---:|---|---|---|
| 1 | **My Connected Accounts** | `dashboards/src/ConnectedAccounts/connected-accounts-resource.component.ts` | Category filter, search query, sort column/dir |
| 2 | **Library** (incl. folded Drives) | `explorer-core/src/lib/resource-wrappers/library-resource.component.ts` + `ng-file-storage` | Active hub tab (`artifacts \| collections \| drives`), sort, grid/list mode, tree `<mj-split-pane>` width |
| 3 | **File Browser** -> Library | (See Phase 8.2 relocation & Phase 9 fold into Library) | Selected drive ID, last folder tree width, view mode (`grid \| list`) |
| 4 | **Meet** (4 tabs) | `explorer-core/src/lib/resource-wrappers/{meetings,human-handoff-console,livekit-room}-resource.component.ts` + `dashboards/src/TelephonyOperations/telephony-operations-dashboard.component.ts` | Meeting list filter/scope, queue sort, handoff splitter width, operations time window |
| 5 | **Realtime Recordings** (-> Notetaker) | `dashboards/src/RealtimeRecordings/realtime-recordings-dashboard.component.ts` | Playback speed (`1x`/`1.25x`/`1.5x`/`2x`), transcript panel width (`<mj-split-pane>`), filter |
| 6 | **Routines** | `dashboards/src/UserRoutines/user-routines-resource.component.ts` | Active filter (`all \| active \| paused`), sort order, selected detail width |
| 7 | **Video Studio** | `dashboards/src/VideoStudio/resources/*.ts` | Slide-in inspector width, view mode (`grid \| list`), default aspect/filter |
| 8 | **Permissions** | `dashboards/src/Permissions/{user-access,resource-access,audit-log}-resource.component.ts` | Role/Entity filter, audit date range, matrix compact mode |
| 9 | **Agent Feedback** (-> AI) | `explorer-core/src/lib/conversation-feedback/conversation-feedback.ts` | Default `RatingBand`, `DateRange`, `PageSize` |
| 10 | **Actions** | `dashboards/src/Actions/components/{actions-overview,explorer/action-explorer,execution-monitoring}.component.ts` | Extend partial UIE coverage to Overview/Monitor time window, category filter, card/table mode |
| 11 | **Integrations** | `dashboards/src/Integration/components/{overview,connections,activity,schedules}/*.ts` | Selected connection/timeframe filter, sync log auto-refresh interval, detail `<mj-split-pane>` |
| 12 | **Credentials** | `dashboards/src/Credentials/components/*.ts` (5 resources) | Grid/card toggle, type/category filter, masked preview pref |
| 13 | **Communication** | `dashboards/src/Communication/*.ts` & `Compliance/*.ts` | Selected provider filter, log timeframe, preview splitter width |
| 14 | **Rubrics** | `dashboards/src/Rubrics/*.ts` | Scale/category filter, drift window, rubric editor pane width |
| 15 | **Bulk Operations** | `dashboards/src/BulkOperations/bulk-operations-container.component.ts` | Default batch size, dry-run toggle, recent template sort |
| 16 | **Login Studio** | `dashboards/src/LoginStudio/login-studio-resource.component.ts` | Inspector pane width (`<mj-split-pane>`), preview device width (`desktop \| mobile`), theme mode |
| 17 | **Archiving** & **Work Queue** & **Theme Manager** | `Archiving/components/*.ts`, `WorkQueue/work-queue-dashboard.component.ts`, `ThemeStudio/theme-manager-dashboard.component.ts` | Archive run filter, queue status filter & auto-poll toggle, Theme Manager sort/preview swatch mode |

#### 7.3 URL Query-Param Deep-Linking Across All 21 Missing / Partial Apps
Wire `GetQueryParams()`, `UpdateQueryParams()`, and `OnQueryParamsChanged(params, source)` (respecting `ParentTabId` / `Data.Configuration['tabId']` scoping from `base-resource-component.ts:216-356`) on all **21** apps (17 zero-QP + 4 partial-QP):

| App (# Missing Tabs) | Canonical Deep-Link Query Params (`UpdateQueryParams` / `OnQueryParamsChanged`) |
|---|---|
| **Lists** (5/5) | `?listId=&tab=items\|refreshes\|operations&categoryId=&q=` |
| **File Browser -> Library Drives** (1/1) | `?tab=drives&driveId=&folderId=&fileId=&view=` |
| **Realtime Recordings** (1/1) | `?recordingId=&t=<seconds>&filter=` |
| **Knowledge Hub** (8/8) | `?docId=&jobId=&tagId=&clusterId=&duplicateRunId=&pipelineId=&entity=&view=` |
| **Permissions** (3/3) | `?userId=&roleId=&entityId=&action=&days=` |
| **Agent Feedback** (1/1 -> AI Feedback) | `?ratingBand=&range=&agentId=&q=&page=` |
| **Scheduling** (3/3) | `?jobId=&executionId=&status=&type=` |
| **Integrations** (4/4) | `?connectionId=&pipelineId=&scheduleId=&runId=&status=` |
| **Credentials** (5/5) | `?credentialId=&typeId=&categoryId=&auditAction=` |
| **Testing** (5/5) | `?suiteId=&testId=&runId=&reviewStatus=` |
| **Rubrics** (3/3) | `?rubricId=&scaleId=&driftWindow=&entity=` |
| **Bulk Operations** (1/1) | `?processId=&runId=&entity=` |
| **Component Studio** (2/2) | `?componentId=&formId=&mode=design\|code\|preview` |
| **Theme Studio** (2/2) | `?themeId=&mode=light\|dark&token=` |
| **Login Studio** (1/1) | `?themeId=&preset=&device=desktop\|mobile` |
| **Version History** (4/4) | `?labelId=&leftLabelId=&rightLabelId=&entity=&recordId=` |
| **Archiving** (2/2) | `?configId=&runId=&status=` |
| **Meet** *(3/4 missing: `HumanHandoffConsoleResource`, `TelephonyOperationsDashboard`, `LiveKitRoomResource` — add + verify `MeetingsResource`)* | `?meetingId=&roomName=&handoffId=&window=` |
| **AI** *(7/8 missing beyond `MCPResource`)* | `?agentId=&requestId=&promptId=&modelId=&range=&configSection=` |
| **Actions** *(2/3 missing: `ActionsOverviewResource`, `ActionsMonitorResource`)* | `?actionId=&executionId=&categoryId=&status=` |
| **Communication** *(6/7 missing beyond partial tab)* | `?providerId=&templateId=&logId=&runId=&regimeId=` |

---

### Phase 8: Architecture Hygiene, UI Layering, Global-Provider Fixes, Agent Context & UI Sweep

#### 8.1 Fix All Remaining Global `new RunView()` Violations in Explorer L3
Every caller MUST use `RunView.FromMetadataProvider(provider)` (`check:guards` green!):
- `Theme Studio`: `packages/Angular/Explorer/dashboards/src/ThemeStudio/theme-manager-dashboard.component.ts` (`lines 95, 179`) & `theme-studio-dashboard.component.ts` (`lines 654, 1841`) -> `RunView.FromMetadataProvider(this.ProviderToUse)`.
- `DatabaseDesigner` (`Admin -> Data & Schema`): `packages/Angular/Explorer/dashboards/src/DatabaseDesigner/services/database-designer.service.ts` (`line 100`) & `database-designer.engine.ts` (`lines 182, 323, 344, 366, 421, 459`) -> thread explicit `provider: IMetadataProvider` into engine/service methods and use `RunView.FromMetadataProvider(provider)`.
- `Knowledge Hub`: `packages/Angular/Explorer/dashboards/src/KnowledgeHub/components/config/knowledge-config-resource.component.ts` (`lines 577, 749, 810`) -> `RunView.FromMetadataProvider(this.ProviderToUse)`.
- `Permissions`: `packages/Angular/Explorer/dashboards/src/Permissions/permissions-shared.ts` (`lines 40, 75`) -> require non-null `provider: IMetadataProvider` (`RunView.FromMetadataProvider(provider)`) and pass `this.ProviderToUse` from all 3 `Permissions*Resource` callers.
- `explorer-core`: `packages/Angular/Explorer/explorer-core/src/lib/profile/profile-dialog.component.ts` (`line 1023`) -> `RunView.FromMetadataProvider(this.ProviderToUse)`.

#### 8.2 Structural Cleanups, UI Layering & Last Legacy `*ngIf`
1. **Relocate `FileBrowserResource` (`L2 -> L3`):** Move `packages/Angular/Generic/file-storage/src/lib/file-browser/file-browser-resource.component.ts` out of L2 `@memberjunction/ng-file-storage` into `@memberjunction/ng-explorer-core` (as a thin compatibility wrapper forwarding to `<mj-library-workspace [InitialDriveMode]="true">` / `<mj-file-browser>` during transition, updating `ng-file-storage/src/lib/module.ts`, `public-api.ts`, and `library-and-chat-resources.test.ts`), clearing debt noted in `packages/Angular/Generic/CLAUDE.md:65`.
2. **Eliminate Last `*ngIf` in Active Explorer Generic Templates:** Convert `packages/Angular/Generic/file-storage/src/lib/file-browser/file-grid.component.html:530` (`*ngIf="account"`) -> `@if (account) { ... }`.
3. **Relocate `RubricDriftResourceComponent` (`AI/` -> `Rubrics/`):** Move `packages/Angular/Explorer/dashboards/src/AI/components/rubric-drift.component.ts` (plus any companion template/css/spec) to `packages/Angular/Explorer/dashboards/src/Rubrics/rubric-drift-resource.component.ts`, updating `rubrics-dashboards.module.ts:14` & `public-api.ts`.
4. **Consolidate `Communication/` + `Communications/` & Delete Dead Backup File:** Move `packages/Angular/Explorer/dashboards/src/Communications/*` into `packages/Angular/Explorer/dashboards/src/Communication/compliance/`, update `core-dashboards.module.ts` & `public-api.ts`, remove empty `Communications/`, and delete `Communication/communication-monitor-resource.component.ts.bak`.

#### 8.3 Close Remaining Agent Context & Client Tools Holes
1. **`UserViewResource`** (`explorer-core/src/lib/resource-wrappers/view-resource.component.ts`): Publish view/entity/filters/selection/viewTypes (`ViewTypeEngine`) to `navigationService.SetAgentContext` and wire `SetAgentClientTools` (`SwitchViewType`, `SetAlternateBaseView`, `SetGridDensity`, `ApplyQuickFilter`, `RunSmartFilterPreview`, `OpenRecordInDrawer`).
2. **`Meet` Missing 3 Tabs** (`meetings-resource.component.ts`, `human-handoff-console-resource.component.ts`, `livekit-room-resource.component.ts`): Wire `SetAgentContext` + safe `SetAgentClientTools` (`FilterMeetings`, `JoinMeeting` [confirm-gated or selection-focused], `SelectHandoffConversation`, `Mute/ToggleParticipantPanel` non-destructive room controls).
3. **`File Browser` -> `LibraryResource` Drives Mode:** Wire Drive/Folder/File context (`selectedDrive`, `currentFolder`, `visibleFileCount`) and client tools (`SelectDrive`, `NavigateFolder`, `SearchFiles`, `OpenFile`) so storage files have full co-agent support both via `LibraryResource` (`?tab=drives`) and transitional `FileBrowserResource`.
4. **`Agent Feedback` (`ConversationFeedbackResource`):** Fix pre-existing `naming-conventions` violations in `packages/Angular/Explorer/explorer-core/src/lib/conversation-feedback/conversation-feedback.ts`, wrap UI in `<mj-page-layout>` / `<mj-page-header>` / `<mj-page-body>`, and wire `SetAgentContext` + `SetAgentClientTools` (`FilterFeedbackByRating`, `FilterFeedbackByDateRange`, `SearchFeedback`, `OpenRatedConversation`).
5. **Partial Tab Completion:** Close single-tab gaps on `My Agents` (`ChiefOfStaffAgentChannels`), `Credentials` (remaining 4 tabs), `Version History` (remaining 2 tabs), `Video Studio` (Brand Kits & Archetypes tools), and `Predictive Studio` (Predictions/Models resource context).

#### 8.4 Targeted Design-System & `mjButton` Hotspot Sweep
Burn down raw `<button>` -> `mjButton` and hardcoded CSS colors -> `--mj-*` semantic tokens across the top verified hotspots (verifying every modified file passes `pnpm run check:ui`):

| Target Folder (Verified Baseline) | Scope of Cleanup |
|---|---|
| `packages/Angular/Explorer/explorer-settings/src` (52 raw `<button>`, 91 CSS colors) | Replace raw hex/rgba with `--mj-*` tokens (`--mj-bg-surface*`, `--mj-border-*`, `--mj-text-*`, `--mj-status-*`); migrate action buttons to `mjButton` / `Variant`. |
| `packages/Angular/Explorer/dashboards/src/AI` & `MCP` (253 raw `<button>`, 53 CSS colors) | Eradicate hardcoded hex/rgba palette colors and convert panel/header/modal buttons to `mjButton`. |
| `packages/Angular/Generic/conversations/src` (359 raw `<button>`, 47 CSS colors) | Clean CSS color literals and convert action buttons (preserve intentional `icon-only` button accessible `aria-label`s + `mjButton`). |
| `packages/Angular/Generic/entity-viewer/src` & `DataExplorer/` (249 raw `<button>`, 46 CSS colors) | Completed across Phases 1–6 sweep; `0` raw hex colors remain. |
| `packages/Angular/Explorer/dashboards/src/Integration` (149 raw `<button>`, 26 CSS colors) | Convert raw buttons & replace all 26 CSS hex colors with `--mj-*`. |
| `packages/Angular/Explorer/dashboards/src/KnowledgeHub` + `AI/components/{autotagging,tags,duplicates,vectors}` (252 raw `<button>`, 25 CSS colors) | Tokenize colors and migrate header/drawer/toolbar buttons to `mjButton`. |
| `packages/Angular/Explorer/dashboards/src/SystemDiagnostics` (40 raw `<button>`, 21 CSS colors) | Tokenize all 21 colors and adopt `mjButton` across diagnostics cards/modals. |

---

### Phase 9: Built-In App Catalog Consolidation (`37 -> ~26`, 100% Declarative Metadata — ZERO SQL Migrations)

#### 9.1 Extend `MOVED_NAV_ITEMS` for Retired Applications (`moved-nav-items.ts` & `app-routing.module.ts`)
- Update `MovedNavItem` (`packages/Angular/Explorer/shared/src/lib/moved-nav-items.ts`) with optional `FromApplicationRetired?: boolean`.
- Update `ResolveMovedNavItem` (`line 57`): when `moved.FromApplicationRetired === true` and `oldApp` is absent (or `Status !== 'Active'`), resolve directly to `newApp` cleanly!
- Update `packages/Angular/Explorer/explorer-core/src/app-routing.module.ts` (`line 497`) AND `lib/guards/moved-nav-item-redirect.ts` so requests to `/app/agent-feedback/*`, `/app/file-browser/*`, `/app/realtime-recordings/*`, `/app/theme-studio/*`, and `/app/login-studio/*` redirect transparently (preserving URL query params via `redirectKeepingQueryParams`) AND existing Home pins (`HomeAppPinService` / `NavigationService.RetargetMovedNavItemTabs`) rewrite seamlessly!

#### 9.2 Exact Consolidation Plan (`metadata/applications/` + `metadata/application-roles/` + `metadata-optional/`)
Apply pure declarative metadata edits (**NO SQL migrations**; updates execute safely across fresh and upgraded DBs via release-time `mj sync push`):

| Action | Source Metadata File(s) & UUID | Target Metadata & Redirect Mapping | Role Access Preserved (`metadata/application-roles/`) |
|---|---|---|---|
| **1. Isolate Sample App** | `.field-notes-sample-application.json` (`D4DF5208-...`) | Move to `metadata-optional/mobile-app-sample/.field-notes-sample-application.json` (+ `.mj-sync.json`) and update [`guides/MOBILE_APP_HOSTING_GUIDE.md`](../guides/MOBILE_APP_HOSTING_GUIDE.md). Note: prior release migration `V202609221852` already inserted this row (`DefaultForNewUser: false`, zero roles), so opt-in DBs push from `metadata-optional/` while fresh installs either omit or mark `Status: "Disabled"`. | Already zero roles & `DefaultForNewUser: false`. |
| **2. Fold `Agent Feedback` -> `AI`** | `.feedback-application.json` (`4E621C4B-...`, Seq `930`) | Add nav item `{ Label: "Feedback", Icon: "fa-solid fa-comment-dots", ResourceType: "Custom", DriverClass: "ConversationFeedbackResource" }` inside `.ai-application.json`. Mark `.feedback-application.json` `"Status": "Deprecated"`, `"DefaultNavItems": null`. Remove `Agent Feedback` grants from `.application-roles.json`. Redirect `/app/agent-feedback/* -> /app/ai/Feedback`. | Both `Agent Feedback` and `AI` have `Developer*`, `Integration*` (`CanAdmin: true`). 100% parity! |
| **3. Fold `File Browser` -> `Library`** | `.file-browser-application.json` (`EB07016C-...`, Seq `200`) | Keep `LibraryResource` (`?tab=drives`) AND optionally expose `{ Label: "Files", DriverClass: "LibraryDriveResource" }` in `.library-application.json`. Mark `.file-browser-application.json` `"Status": "Deprecated"`, `"DefaultNavItems": null`. Remove `File Browser` rows in `.application-roles.json`. Redirect `/app/file-browser/* -> /app/library/Library?tab=drives`. | Both have `UI`, `Developer*`, `Integration*`. 100% parity! |
| **4. Fold `Realtime Recordings` -> `Notetaker`** | `.realtime-recordings-application.json` (`BBAD2011-...`, Seq `220`) | Add `{ Label: "Recordings", Icon: "fa-solid fa-circle-play", ResourceType: "Custom", DriverClass: "RealtimeRecordingsDashboard" }` inside `.notetaker-application.json`. Mark `.realtime-recordings-application.json` `"Status": "Deprecated"`, `"DefaultNavItems": null`. Remove `Realtime Recordings` rows in `.application-roles.json`. Redirect `/app/realtime-recordings/* -> /app/notetaker/Recordings`. | Both `Realtime Recordings` and `Notetaker` have `UI`, `Developer*`, `Integration*`. 100% parity! |
| **5. Consolidate `Theme Studio` + `Login Studio` -> `Appearance Studio`** | `.theme-studio-application.json` (`BCB7A189-...`, Seq `1040`) + `.login-studio-application.json` (`AEE03C0A-...`, Seq `1050`) | Rename `.theme-studio-application.json` display `Name: "Appearance Studio"` (`Path: "appearance-studio"`, `DefaultNavItems`: `Theme Studio`, `Manage Themes`, `Sign-in Page: LoginStudioResource`). Mark `.login-studio-application.json` `"Status": "Deprecated"`, `"DefaultNavItems": null`. Remove `Login Studio` role rows. Redirect `/app/theme-studio/* -> /app/appearance-studio/*` & `/app/login-studio/* -> /app/appearance-studio/Sign-in Page`. | Both have `Developer*`, `Integration*`. 100% parity! |
| **6. Group Admin Identity (`Permissions` + `Credentials`)** | `.permissions-application.json` (`3D2C4287-...`), `.credentials-application.json` (`1AC60B62-...`) | Keep both resources registered and routable via `Admin -> Identity & Access` (which already hosts `Entity Permissions`! Add `User Access`, `Resource Access`, `Audit Log`, and `Credentials` sub-sections in `AdminIdentityAccessComponent`), optionally marking standalone top-level entries `"Status": "Deprecated"` with `MOVED_NAV_ITEMS` redirects into `/app/admin/Identity & Access` OR retaining deep-links, trimming active top-level switcher from **35 -> ~26–28 active apps** (preserving `retired.size > 0` for `packages/MobileApp/src/__tests__/integration/app-host.itest.ts:42` alongside `.admin-deprecated-application.json`!). | Both already share `Developer*`, `Integration*` (`CanAdmin: true`) with `Admin`. |

*Net Result:* **37 metadata records -> ~26 active top-level applications** (7 crisp `DefaultForNewUser` apps + clean non-redundant user/admin domain hubs) with zero broken Home pins, zero lost deep links, and **zero SQL migrations**.

---

### Phase 10: L0 Viewing Core & `TS`/`TSX` Viewing `MJ: Components` for `ComponentSpec` + Angular Wrapping

#### 10A: Framework-Agnostic L0 Package `@memberjunction/viewing-core` (`packages/UI/viewing-core`)
Create a pure ES2022 runtime package mirroring `packages/UI/primitives-core` (`"mjUILayer": "runtime"`, `"type": "module"`, dependencies strictly `@memberjunction/core`, `@memberjunction/global`, `@memberjunction/core-entities`; **zero `@angular/*` or `react` dependencies** in `./core` so Node, Angular AOT, Web React, `ComponentSpec`, and React Native import the exact same code):

1. **Extract Existing Pure-TS Primitives Out of `@memberjunction/ng-entity-viewer`:**
   - **ViewType Registry (`src/view-types/`):** Decouple `ViewTypeEngine` (`packages/Angular/Generic/entity-viewer/src/lib/view-types/view-type.engine.ts`, already noted at line 18 as *"intentionally Angular-free"*) and UI-free `ViewTypeMetadata` / `ViewTypeCapability` / `ViewTypeSlot` descriptors from Angular `Type<unknown>` / `EventEmitter` bindings in `view-type.contracts.ts`. Angular keeps `AngularViewTypeHostRegistry` mapping `DriverClass -> AngularComponentClass`.
   - **Records, Columns & Formatting (`src/records/`):** Move `record.util.ts` (`BuildCompositeKey`, `BuildUsablePkString`, `CanonicalizeColumnFields`, `ComputeFieldsList`, polymorphic resolution), `aggregate-field.util.ts`, `export-column.util.ts`, `highlight.util.ts`, plus extract `FieldFormatterCore` (`formatCustom*`, conditional styling evaluator) and `ColumnLayoutCore` (`sortFieldsByImportance`, `getFieldPriority`, `getDefaultFieldsFallback`) from `entity-data-grid.component.ts`.
   - **Calendar & Edit Session (`src/projections/calendar-placement.ts` + `src/editing/grid-edit-session.util.ts`):** Move `calendar-placement.ts` and Slice 1's already Angular-free `grid-edit-session.util.ts` (`BuildEntityFieldEditEligibilityCache`, `SaveInlineCellEdit`, `ExecuteBulkFieldEdit`, `MAX_BULK_EDIT_RECORDS`) cleanly into L0.
2. **Build Wave 2–7 Viewing Core Once in L0 (Zero Angular/React Duplication):**
   - **Filter Pill Adapter (`src/filters/filter-pill.adapter.ts`):** Bidirectional `CompositeFilterDescriptor` ↔ `FilterPillViewModel[]` adapter using PR `#7481`'s exact union shapes (`RelatedFilterDescriptor { related, quantifier: 'any' | 'none', where }`, `ListFilterDescriptor { list: { listId }, quantifier: 'any' | 'none' }`, `RelativeDateValue { relative: 'last' | 'next', amount, unit: 'days' }`), FLS-safe field allowlist filtering (`GetDeniedReadFields`), and injected `ResolveListName` callback/cache for `MJ: Lists` name resolution (`CollectListFilterIds`).
   - **Query Planner (`src/query/viewer-query-planner.ts`):** Pure `RunViewParams` builder computing narrowed FLS-safe `Fields`, **dynamic `Filter` object routing** (dropping `ViewID` when superseding rule-builder views without `Properties` vs keeping `ViewID` + `Properties` + additive `Filter` otherwise), `BuildAggregateParams` (ensuring `RefreshAggregates` matches grid row filters), `WireFormat: 'columnar'`, PK-only `AfterKey` cursor stacks vs `StartRow` fallback, `AlternateBaseView` pinning, and query fingerprint keys for `SkipTotalRowCount` memoization.
   - **Workspace Draft State (`src/workspace/workspace-draft-state.ts` + layout types):** Pure dirty-state diffing (`Columns`, `FilterState`, `OrderBy`, `ViewTypeID`, `DisplayState`, `Properties`), `Rule-Builder` superseding vs `CustomWhereClause`/`SmartFilter` layering, plus pure layout preference normalizers/constants (`DataExplorerLayoutPrefsV1`).
   - **Grouping, Pivot, Chart & Card Projections (`src/projections/`):**
     - `kanban-grouping.engine.ts` (picklist/FK/boolean bucket resolution, card field summarization, drag-move FLS/permission guard)
     - `pivot-aggregator.engine.ts` (2D row × col aggregation `count | sum | avg | min | max`, grand totals, click-cell filter emission)
     - `chart-series.engine.ts` (group-by, date-binning, top-N + "Other", slice drill-down filter emission)
     - `card-template.engine.ts` (auto-mapped title/subtitle/status-tone badge/key-value specs from `EntityInfo` + `DefaultInView`).
3. **Wire Native Angular `@memberjunction/ng-entity-viewer` to `@memberjunction/viewing-core`:**
   - Replace internal duplicates across `ng-entity-viewer` (`EntityViewerComponent`, `ViewWorkspaceComponent`, `EntityDataGridComponent`, Phase 3 Pill Bar, Phase 5 Kanban/Chart/Pivot renderers, Phase 6 Query Planner) with direct `@memberjunction/viewing-core` imports (remembering `.claude/rules/typescript-style.md`: update callers cleanly rather than re-exporting cross-package). Native Angular keeps full AOT, AG Grid v35, `cdk-virtual-scroll`, `<mj-split-pane>`, keyboard nav, and `RecordDrawerDriver` intact.

#### 10B: Pure-TS `ComponentSpec` Utility Parts, Reusable Viewing `MJ: Components`, Host Runtime & Angular Wrapping
1. **Enable Pure-TS (`language: 'ts'`, `type: 'utility'`) `MJ: Components` Parts:**
   - **`packages/InteractiveComponents`:** Add `'ts'` to `COMPONENT_LANGUAGES = ['jsx', 'tsx', 'ts'] as const` (`IsComponentLanguage('ts') === true`), preserving G9 (`omitted -> 'jsx'`). Allow `type: 'utility'` / non-UI TS helper specs.
   - **`packages/React/runtime`:**
     - `babel-config.ts`: add `TS_BABEL_PRESET: ['typescript', { allExtensions: true }]` (`isTSX: false`) for `language === 'ts'`.
     - `component-compiler.ts`: when `codeLanguage === 'ts'`, compile without `'react'` JSX preset and return the utility module/namespace/factory export verbatim (no `ComponentWithMethodRegistry` `div` wrapper); in parent `wrapComponentCode()`, pass `dep.language === 'ts'` (`dep.type === 'utility'`) dependencies cleanly onto `components.<DepName>` **without** wrapping them in `React.createElement('div', { 'data-mj-component': ... }, ...)`.
     - `component-resolver.ts` & `component-manager.ts`: preserve resolved utility modules alongside React UI components.
   - **`packages/React/linter`:** Allow `'ts'` utility parts (`SingleFunctionOnlyRule` permitting typed helper export objects/functions under `erasableSyntaxOnly: true`, verified via `TypeCheckTsxComponentSpec`), and update `declaration-generator.ts` so `components.<UtilityName>` emits exact TS helper method signatures inside parent TSX `spec-contract.d.ts`.
2. **Host Viewing Surface (`utilities.views`), `OpenUserView` Callback & Sandbox FLS Bridge:**
   - Add host-controlled **`utilities.views`** (modeled after P12 `props.primitives` isolation in `@memberjunction/ui-primitives-core`, backed by `@memberjunction/viewing-core` + active `Provider`) providing `LoadUserView({ viewId, entityName, viewName })`, `PlanViewQuery`, `FiltersToPills`, `BuildKanbanGroups`, `BuildPivotMatrix`, `BuildChartSeries`, and `FormatFieldValue` — offline-ready in both `'in-realm'` and `'iframe-opaque'` runtimes without external CDN dependencies.
   - Add **`OpenUserView: (target: { viewId?: string; entityName?: string; extraFilter?: string; alternateBaseView?: string; viewName?: string }) => void`** to `ComponentCallbacks` (`packages/InteractiveComponents/src/runtime-types.ts`) and wire `@Output() OpenUserView` in `MJReactComponent` (`packages/Angular/Generic/react/src/lib/components/mj-react-component.component.ts`), bridged to `NavigationService.OpenView` / `OpenDynamicView` in Explorer hosts.
   - **Sandbox Security Bridge (`packages/Angular/Generic/react/src/lib/sandbox/`):**
     - Add `dataRequirements.views?: Array<{ viewId?: string; viewName?: string; entityName: string }>` to `ComponentDataRequirements` and enforce exact view-level allowlists in `ComponentAccessPolicy`.
     - Extend `BridgeHostDispatcher` (`bridge-data-provider.ts`) to resolve view definitions (`ExecuteViewLoad` / `RunView` for allowed views), enforce target `EntityName` read permissions + `UI: Own or Shared User Views` RLS + `MJ: Resource Permissions`, strip `GetDeniedReadFields(user)` **host-side** before `MessagePort` serialization, and enrich `handleGetEntityMetadata()` (`lines 1132-1146`) with `DisplayName`, `IsPrimaryKey`, `IsNameField`, `DefaultInView`, `RelatedEntity`, `EntityFieldValues`, and `DeniedReadFields`.
3. **Ship Reusable `MJ: Components` Library (`metadata/components/spec/generic/` & `code/generic/`):**
   - **Upgrade `EntityDataGrid` (`Generic/UI/Table`, `.spec.json` + `.tsx`):** Preserve full prop backward compatibility (`entityName`, `extraFilter`, `fields`, `orderBy`, etc.), add optional `viewId`, `viewName`, `viewMode`, `showFilterPills`, `compositeFilter`, and delegate column selection (`ComputeFieldsList`), FLS projection, formatting, columnar `RunView` loading, and export to `utilities.views` (`@memberjunction/viewing-core`) instead of ad-hoc `fields.slice(0, 15)` JSX.
   - **Author Composable Typed TSX Parts (`language: 'tsx'`, `erasableSyntaxOnly: true`, namespace `'Generic/UI/Views'`):**
     - `UserViewViewer`: full live viewer accepting `viewId` OR `(entityName, viewName)` OR ad-hoc `(entityName, extraFilter | compositeFilter, viewMode)` across `grid | cards | kanban | chart | pivot`, optionally rendering `FilterPillBar` + view header + `OpenEntityRecord` / `OpenUserView` callbacks.
     - `FilterPillBar`: interactive pill chip strip backed by `FilterPillAdapter`.
     - `KanbanBoard`: card-column board backed by `KanbanGroupingEngine` + `@memberjunction/ui-primitives-core` `Card`/`Badge`/`Row` (with FLS/permission-gated drag move).
     - `PivotMatrix`: cross-tab matrix backed by `PivotAggregatorEngine` with cell drill-down events.
     - `RecordCardGrid`: smart responsive cards backed by `CardTemplateEngine` + `@memberjunction/ui-primitives-core`.
   - **Register Lower-Level `'ts'` Utility Parts (`language: 'ts'`, `type: 'utility'`):** Register `ViewingQueryHelpers` / `ViewingFilterHelpers` / `ViewingProjectionHelpers` in `metadata/components/spec/generic/` so agent-authored specs can import fine-grained pure-TS helper parts directly via `dependencies` (while keeping the canonical runtime in `@memberjunction/viewing-core`).
   - **Prompt & Catalog Updates:** Update `packages/UI/primitives-core` / Skip / Component Builder prompts (`metadata/prompts/`) so Skip prefers `<UserViewViewer viewId={...} />`, `<EntityDataGrid viewId={...} />`, `utilities.views`, and `callbacks.OpenUserView` over hand-built AntD tables.
4. **Angular Wrapping Bridge:**
   - Any custom TSX `ComponentSpec` dashboard, Home/Tray widget (`WidgetHostProps`), or optional `ComponentSpecViewType` plugin (a `ViewType` whose driver is an `MJ: Component` spec!) mounts cleanly inside Angular via `<mj-react-component>` (`@memberjunction/ng-react`), sharing exact `--mj-*` tokens (`tokens.css` / `primitives.css`) and exact L0 logic (`@memberjunction/viewing-core`).

---

### Phase 11: Empower Query Builder Agent to Create & Manage `MJ: User Views`

#### 11.1 New Typed View CoreActions (`packages/Actions/CoreActions/src/custom/views/` + `metadata/actions/.user-views-actions.json`)
Create 3 thin, strongly-typed CoreActions exported from `packages/Actions/CoreActions/src/index.ts` (strictly threading `params.ContextUser` & `params.Provider` — never `CreateRecordAction` directly!):
1. **`Create User View`** (`@RegisterClass(BaseAction, 'Create User View')`):
   - **Inputs:** `EntityName` (required), `Name` (required), `Description?`, `CategoryName?` / `CategoryID?`, `ViewTypeName?` (`'Grid' | 'Cards' | 'Kanban' | 'Pivot' | 'Chart' | 'Timeline' | 'Map' | 'Calendar' | 'TagCloud'`, default `'Grid'`), `FilterStateJson?` (`CompositeFilterDescriptor` — preferred for Phase 3 Pill Bar round-trip), `WhereClause?`, `SmartFilterPrompt?` (optional AI Smart Filter), `Columns?` (`string[]`), `SortBy?` (`Array<{ field: string; direction: 'asc' | 'desc' }>`), `DisplayStateJson?` (e.g., Kanban `groupByField`, Chart axes), `IsShared?` (boolean, default `false`), `OverwriteExisting?` (boolean, default `false`).
   - **Security, FLS & Dry-Run Validation (Mandatory BEFORE `.Save()`):**
     1. Require non-null `params.ContextUser`; verify `entityInfo.GetUserPermisions(user).CanRead` and `MJ: User Views` `CanCreate` (`UI: Own Rows by UserID` RLS); set `view.UserID = user.ID`.
     2. Enforce policy-ceiling / read-only invocation guard (e.g., when a parent agent like `Chief of Staff` delegates strictly read-only to `Query Builder`, fail closed or return a declarative unsaved View Spec draft for user confirmation rather than mutating silently!).
     3. Validate every field in `Columns`, `SortBy`, `FilterStateJson`, and `DisplayStateJson` against `entityInfo.Fields` AND scrub/reject any field in `entityInfo.GetDeniedReadFields(user)` (never store or leak FLS-denied fields!).
     4. Resolve `ViewTypeName -> MJ: View Types.ID` and optional `CategoryName -> MJ: User View Categories.ID`; respect `IsShared` sharing permissions & server `CustomWhereClause` owner gates.
     5. **Dry-Run Validation:** Compile `FilterStateJson` via `CompositeFilterSQLCompiler` (or validate `WhereClause`) and execute `RunView` with `{ EntityName, ExtraFilter, OrderBy, Fields: validColumns.slice(0, 1), MaxRows: 1 }` under `params.ContextUser` + `params.Provider`. Abort `.Save()` on any SQL/clause failure and return `ResultCode: 'INVALID_FILTER'` with exact error diagnostics for LLM self-correction.
   - **Outputs:** `ViewID`, `ViewName`, `EntityName`, `ViewTypeName`, `SampleTotalRowCount`, `DeepLinkUrl` (`/app/data-explorer?entity=${encodeURIComponent(entityName)}&viewId=${view.ID}`), `DirectViewUrl` (`/resource/view/${view.ID}`), and `UICommand` (`OpenResourceCommand` `{ resourceType: 'View', resourceId: view.ID, label: view.Name }`).
2. **`Update User View`** (`@RegisterClass(BaseAction, 'Update User View')`):
   - Loads view under `params.ContextUser`, checks `view.UserCanEdit(contextUser)`, rejects `CustomWhereClause` changes unless `UUIDsEqual(view.UserID, contextUser.ID)`, applies partial field/filter/sort/display updates, re-runs FLS validation + dry-run `RunView`, saves, and returns updated deep links.
3. **`List User Views`** (`@RegisterClass(BaseAction, 'List User Views')`):
   - On-demand catalog lookup querying accessible `MJ: User Views` (filtered by optional `EntityName`, `SearchTerm`, `OnlyMine`), strictly honoring `UI: Own or Shared User Views` RLS + `ContextUser` without bloating Query Builder's base prompt context.

#### 11.2 Query Builder Agent, Prompt Decision Matrix & Idea A × Idea B Synergy
- **`metadata/agents/.query-builder-agent.json`:**
  - Add `Create User View`, `Update User View`, `List User Views` to `MJ: AI Agent Actions` (and add `Create User View` / `List User Views` to `TypeConfiguration.realtime.directActions.actionNames`). Do NOT dump all user views into `MJ: AI Agent Data Sources`; use `List User Views` on demand.
- **`metadata/prompts/templates/query-builder/system-prompt.md` & `query-strategist-prompt.md`:**
  - Embed explicit **Decision Matrix**:
    - **Create `MJ: User View`** for single-entity filtering/sorting/column curation, repeatable team workspaces, Grid/Cards/Kanban/Chart/Pivot/Timeline/Calendar/Map browsing, inline editing, and Data Explorer / `<UserViewViewer>` embedding. Prefer structured `FilterStateJson` over raw SQL when representable so Data Explorer's Filter Pill Bar stays editable!
    - **Create `MJ: Query`** (`Query Strategist` path) for multi-entity JOINs, CTEs, SQL window functions, cross-entity aggregations, and parameterized analytical reporting.
    - **Promote / Create Both** when an analysis has both a cross-entity summary metric (`MJ: Query`) and an actionable single-entity operational follow-up list (`MJ: User View`), or when a user asks to save a single-entity exploration as a view.
  - Instruct `Query Builder` to always return clickable markdown links `[Open "<ViewName>" in Data Explorer](/app/data-explorer?entity=...&viewId=...)` plus structured `viewId` in payload output so upstream agents (`Sage`, Component Builder, `Video Studio`) can seamlessly feed `viewId` straight into `<UserViewViewer viewId="..." />` or `<EntityDataGrid viewId="..." />`!

---

## 4. Guardrails, Edge Cases & Security Checklist (Phases 1–11)

| Domain | Mandatory Invariant / Edge Case | Proof Target |
|---|---|---|
| **Field-Level Security (FLS)** | Never render, edit inline, bulk-edit, quick-filter, sort, pass in `PreviewSmartFilter` prompt schema, save via `Create/Update User View`, serialize across `BridgeHostDispatcher`, or export any field in `entity.GetDeniedReadFields(user)` / `GetDeniedUpdateFields(user)` / `AllowUpdateAPI === false` / `Encrypt === true`. Preserve denied column prefs in `GridState` (never strip). | `entity-data-grid-field-security.test.ts` + `SmartFilterPreviewResolver.test.ts` + `user-view-actions.test.ts` + `bridge-data-provider.test.ts`. |
| **Row-Level Security (RLS) & Permissions** | Gate `New`, `Bulk Edit`, `Delete`, `Merge`, `Kanban CardMoved` on `entity.GetUserPermisions(user)`. Handle server RLS denials on inline/drag saves gracefully by reverting UI state cleanly + displaying refusal message. Enforce `UI: Own Rows by UserID` + entity `CanRead` + read-only agent policy ceiling on `Create/Update User View`. | Unit + Playwright test with mocked refusal + `user-view-actions.test.ts`. |
| **View Sharing RLS + ResourcePermission** | Sync `view.IsShared = true` whenever >= 1 Approved share exists; offer `'UI'` role share on toggle so views never vanish behind `UI: Own or Shared User Views` RLS + `ResourcePermissionEngine`. | `view-sharing-panel.component.dom.test.ts`. |
| **SQL Injection & Custom SQL** | `SmartFilterPreviewResolver` MUST resolve user via `this.GetUserFromPayload(context.userPayload)`, enforce `CheckPermissions(..., Read)`, set `tempView.AlternateBaseView`, filter FLS & related-entity `CanRead`/`GetDeniedReadFields` inside `MJUserViewEntityServer.BuildTemplateData`/`BuildRelatedViewsDescription` (never `Object.create`/`Object.assign` on getter-only `EntityInfo.Fields`), and run `this.assertClientClauseUsesEntityBaseViews(...)` + `FieldSecuritySQLGate.FindViolation(...)` (no regex scan). `Create/Update User View` runs dry-run `RunView` (`MaxRows: 1`) BEFORE `.Save()` and preserves owner-only `CustomWhereClause`. | `SmartFilterPreviewResolver.test.ts` + `MJUserViewEntityServer.smartFilterFLS.test.ts` (mandatory restricted-user + denied related-entity tests) + `user-view-actions.test.ts`. |
| **ComponentSpec Sandbox & Pure-TS Compilation** | Default-deny `dataRequirements.views` in `ComponentAccessPolicy`; strip `DeniedReadFields` host-side in `BridgeHostDispatcher` before `MessagePort`; isolate `utilities.views` from user `props.components`; enforce `erasableSyntaxOnly: true` for `'ts'`/`'tsx'` specs + Gate G9 `'jsx'` backward compatibility. | `component-spec-language-ops.test.ts` + `tsx-type-checker.test.ts` + `legacy-jsx-and-tsx-backcompat.test.ts`. |
| **Optimistic Concurrency** | Inline grid edits load `LoadFromData(originalRowSnapshot)` BEFORE assigning `GetFieldByName(f)!.Value = val` so `OldValues___` triggers conflict checks; update local `RowData` snapshot on save; catch `ConflictingFields` with rollback + Reload button. | `grid-edit-session.util.test.ts`. |
| **Strict Typing (`check:standards`)** | Zero `any`, `as any`, `.Get()`, `.Set()`. Zero `new RunView()` without explicit provider (`RunView.FromMetadataProvider`). `UUIDsEqual` for all ID comparisons. Explanatory comments on every numeric constant (`check:limits-literals`). PascalCase public `@Input`/`@Output`/methods; Primary button LEFT, Cancel RIGHT in dialogs. | `test:types` + `check:guards` + `check:standards`. |
| **Zero `localStorage` / `sessionStorage`** | ZERO runtime `localStorage` or `sessionStorage` across Explorer & Generic packages; OAuth callback uses `UserInfoEngine.Instance` post-auth and notifications use `UserInfoEngine` + `BroadcastChannel`. | Repo grep + `unit`/`dom` spies (`Storage.prototype`). |
| **DOM Coverage Ratchet** | Every new UI component (`.ts` + `.html`) ships alongside a `.dom.test.ts` (`>= 3` behavioral assertions) so `dom-test-report.mjs` NEVER increases `none` count! | `scripts/dom-test-report.mjs --max-none=...`. |

---

## 5. Exact File-by-File Creation & Modification Blueprint (All 11 Phases)

### New Files
- **Phase 10A (`packages/UI/viewing-core/`):** `package.json`, `tsconfig.json`, `vitest.config.ts`, `src/index.ts`, `src/view-types/{view-type-registry.ts,view-type-metadata.ts}`, `src/filters/filter-pill.adapter.ts` (+ `.test.ts`), `src/query/viewer-query-planner.ts` (+ `.test.ts`), `src/records/{record.util.ts,aggregate-field.util.ts,export-column.util.ts,highlight.util.ts,field-formatter.util.ts,column-layout.util.ts}`, `src/editing/grid-edit-session.util.ts` (+ `.test.ts`), `src/workspace/{workspace-draft-state.ts,workspace-preferences.ts}`, `src/projections/{calendar-placement.ts,kanban-grouping.engine.ts,pivot-aggregator.engine.ts,chart-series.engine.ts,card-template.engine.ts}` (+ `.test.ts`)
- **Phase 10B (`InteractiveComponents` / `React` / `ng-react` / `metadata/components/`):** `packages/React/runtime/src/utilities/viewing-utilities.ts` (+ `.test.ts`), `metadata/components/spec/generic/{user-view-viewer,filter-pill-bar,kanban-board,pivot-matrix,record-card-grid,viewing-query-helpers,viewing-filter-helpers}.spec.json`, `metadata/components/code/generic/{user-view-viewer,filter-pill-bar,kanban-board,pivot-matrix,record-card-grid}.tsx`, `metadata/components/code/generic/{viewing-query-helpers,viewing-filter-helpers}.ts`, plus optional `packages/Angular/Generic/entity-viewer/src/lib/view-types/descriptors/component-spec-view-type.ts`
- **Phase 11 (`CoreActions` + `metadata/`):** `packages/Actions/CoreActions/src/custom/views/{create-user-view,update-user-view,list-user-views}.action.ts`, `packages/Actions/CoreActions/src/__tests__/user-view-actions.test.ts`, `metadata/actions/.user-views-actions.json`
- `packages/Angular/Explorer/shared/src/lib/user-preference.helper.ts` (+ `.test.ts`)
- `packages/Angular/Generic/ui-components/src/lib/split-pane/split-pane.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/models/workspace-preferences.ts`
- `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/utils/grid-edit-session.util.ts` (+ `.test.ts`) *(created in Slice 1, extracted to `@memberjunction/viewing-core` in Slice 1.5!)*
- `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/grid-context-menu/grid-context-menu.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/grid-fk-cell-editor/grid-fk-cell-editor.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/grid-bulk-action-bar/grid-bulk-action-bar.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/entity-data-grid/grid-bulk-edit-dialog/grid-bulk-edit-dialog.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/view-workspace/filter-pill-bar/filter-pill-bar.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/view-workspace/filter-builder-dialog/filter-builder-dialog.component.ts` (+ `.html`, `.css`, `.dom.test.ts`) *(wraps `<mj-filter-builder>` inside `<mj-dialog>`, keeping `ng-filter-builder` untouched)*
- `packages/Angular/Generic/entity-viewer/src/lib/view-workspace/ai-filter-bar/ai-filter-bar.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/view-workspace/view-workspace.component.dom.test.ts`
- `packages/Angular/Generic/entity-viewer/src/lib/entity-record-detail-panel/record-drawer-driver.ts`
- `packages/Angular/Generic/base-forms/src/lib/record-inspector-drawer/rich-record-inspector-drawer.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/view-types/descriptors/{kanban,chart,pivot}-view-type.ts`
- `packages/Angular/Generic/entity-viewer/src/lib/view-types/renderers/{kanban,chart,pivot}-view-renderer.component.ts` & `{kanban,chart,pivot}-view-prop-sheet.component.ts` (+ `.dom.test.ts`)
- `packages/Angular/Generic/entity-viewer/src/lib/view-config-panel/view-sharing-panel/view-sharing-panel.component.ts` (+ `.html`, `.css`, `.dom.test.ts`)
- `packages/MJServer/src/resolvers/SmartFilterPreviewResolver.ts` (+ `.test.ts`)
- `packages/MJCoreEntitiesServer/src/custom/__tests__/MJUserViewEntityServer.smartFilterFLS.test.ts`
- `packages/Angular/Explorer/explorer-core/src/lib/resource-wrappers/view-resource.component.dom.test.ts` (plus agent-context helpers & unit tests for `UserViewResource`, `Meet`, `File Browser`/`Library`, `ConversationFeedback`)
- `packages/Angular/Explorer/dashboards/src/Rubrics/rubric-drift-resource.component.ts` (relocated from `AI/components/rubric-drift.component.ts`)
- `packages/Angular/Explorer/dashboards/src/Communication/compliance/*` (relocated from `Communications/`)
- `metadata-optional/mobile-app-sample/.field-notes-sample-application.json` (+ `.mj-sync.json`)
- `.changeset/<mega-epic-slug>.md` (**`minor`** bump listing all modified `@memberjunction/*` packages since `metadata/` changes!)

### Modified / Relocated / Deleted Files
- `metadata/view-types/.view-types.json` (`Kanban`, `Chart`, `Pivot`)
- `metadata/applications/.*.json` & `metadata/application-roles/.application-roles.json` (Phase 9 consolidations + retirements; move `.field-notes-sample-application.json` to `metadata-optional/mobile-app-sample/`)
- `packages/MJServer/src/index.ts`, `packages/GraphQLDataProvider/src/graphQLDataProvider.ts`
- `packages/Angular/Generic/ui-components/src/{public-api.ts,module.ts}` + `package.json`
- `packages/Angular/Generic/record-changes/src/lib/ng-record-changes.component.{ts,html}`
- `packages/Angular/Generic/record-tags/src/lib/record-tags.component.{ts,html}`
- `packages/Angular/Generic/base-forms/src/{public-api.ts,module.ts}` & `lib/comments/record-comments.component.{ts,html}`
- `packages/Angular/Generic/entity-viewer/{package.json,src/public-api.ts,src/module.ts}` + `entity-viewer/`, `entity-data-grid/`, `view-workspace/`, `view-selector/`, `view-config-panel/`, `view-types/`
- `packages/Angular/Generic/conversations/src/lib/services/notification.service.ts` + hotspot CSS/HTML (`conversations/src/`)
- `packages/Angular/Generic/file-storage/src/lib/file-browser/file-grid.component.html:530` (last `*ngIf`) & move `file-browser-resource.component.ts` -> L3 `explorer-core`
- `packages/Angular/Explorer/shared/src/lib/{moved-nav-items.ts,user-preference.helper.ts}` & `src/public-api.ts`
- `packages/Angular/Explorer/explorer-core/src/{app-routing.module.ts,lib/guards/moved-nav-item-redirect.ts,lib/oauth/oauth-callback.component.ts,lib/profile/profile-dialog.component.ts,lib/conversation-feedback/*,lib/resource-wrappers/{view,library,meetings,human-handoff-console,livekit-room}-resource.component.*}`
- `packages/Angular/Explorer/dashboards/src/{DataExplorer/*,DashboardBrowser/dashboard-browser-resource.component.ts,KnowledgeHub/**/*,MCP/*,AI/**/*,Integration/**/*,Permissions/*,ThemeStudio/*,DatabaseDesigner/**/*,SystemDiagnostics/**/*,Communication/**/*,Lists/*,Scheduling/*,Credentials/*,Testing/*,Rubrics/*,BulkOperations/*,ComponentStudio/*,LoginStudio/*,VersionHistory/*,Archiving/*,WorkQueue/*,Actions/*,VideoStudio/*,ConnectedAccounts/*,UserRoutines/*,RealtimeRecordings/*,ChiefOfStaff/*,Admin/*,core-dashboards.module.ts,rubrics-dashboards.module.ts,public-api.ts}` (delete `Communications/` dir after merge + delete `Communication/communication-monitor-resource.component.ts.bak`)
- `packages/Angular/Explorer/explorer-settings/src/**/*` (Phase 8 UI token/button sweep)
- `guides/MOBILE_APP_HOSTING_GUIDE.md` & `packages/MobileApp/src/__tests__/integration/app-host.itest.ts` (update sample location / deprecated assertion comment)
- **Phase 10B & Phase 11 & Phase 3 Server/Core Modifications:** `packages/MJCoreEntitiesServer/src/custom/MJUserViewEntityServer.server.ts` (`BuildTemplateData` / `BuildRelatedViewsDescription` root FLS + related-entity `CanRead`/FLS filtering in Wave 3A after `#7481` merges), `packages/InteractiveComponents/src/{component-language.ts,component-spec.ts,runtime-types.ts,data-requirements.ts}`, `packages/React/runtime/src/{compiler/babel-config.ts,compiler/component-compiler.ts,registry/component-resolver.ts,component-manager/component-manager.ts,utilities/runtime-utilities.ts}`, `packages/React/linter/src/{runtime-rules/single-function-only.ts,tsx/declaration-generator.ts}`, `packages/Angular/Generic/react/src/lib/{components/mj-react-component.component.ts,sandbox/component-access-policy.ts,sandbox/bridge-data-provider.ts}`, `metadata/components/spec/generic/entity-data-grid.spec.json` & `code/generic/entity-data-grid.tsx` (replacing `.js`), `packages/Actions/CoreActions/src/index.ts`, `metadata/agents/.query-builder-agent.json`, `metadata/prompts/templates/query-builder/{system-prompt.md,query-strategist-prompt.md}`, Skip/component authoring prompts under `metadata/prompts/`
- **Regenerate via `pnpm run mj:manifest`:** `Bootstrap` & `BootstrapLite` `mj-class-registrations.ts`, `MJExplorer/src/app/generated/*`, `explorer-core/src/generated/lazy-feature-config.ts`, `MJAPI/src/generated/*`, plus `.changeset/<mega-epic-slug>.md` (`minor` bump covering all modified `@memberjunction/*` packages including `@memberjunction/viewing-core`, `@memberjunction/interactive-component-types`, `@memberjunction/react-runtime`, `@memberjunction/react-linter`, `@memberjunction/ng-react`, `@memberjunction/core-actions`, and UI packages!).

---

## 6. Phase Dependency DAG, SWF Wave Plan & Autonomous Execution Matrix

> **SWF Wave 1 Continuity Mandate:** Wave 1 (`Slice 1: L1 Split-Pane Foundation, ViewWorkspace & UserViewResource Parity, Grid Keyboard Nav, FLS Inline Editing & Bulk Actions`) is ALREADY executing against `sf/epic-5206656d-data-explorer-user-views-platform-wi`. **Do NOT pause or re-baseline Wave 1** — Slice 1's pure-TS `grid-edit-session.util.ts` merges cleanly, and Wave 2A (`Slice 1.5` / Phase 10A) extracts `@memberjunction/viewing-core` right before Wave 3A/3B (`Slices 2–3`) so Filter Pill Bar, Query Planner, Kanban, Chart, and Pivot are written ONCE in L0 with zero rework!

### Updated Wave / Slice Decomposition (SWF Execution Plan)

| Wave | Slice | Phases Covered | Dependencies | Key Deliverables & Status |
|---|---|---|---|---|
| **Wave 1** | **Slice 1** *(UNTOUCHED / RUNNING)* | Phases 1–2 | — | L1 `<mj-split-pane>`, `UserInfoEngine` prefs, `ViewWorkspace` / `UserViewResource` parity, Grid keyboard nav, FLS inline editing (`grid-edit-session.util.ts`) & Bulk Action Bar |
| **Wave 2A** | **Slice 1.5** *(NEW INSERT)* | **Phase 10A** | Slice 1 (+ PR `#7481` preferred) | Create `@memberjunction/viewing-core` (`packages/UI/viewing-core`), extract pure TS viewing primitives (`ViewTypeRegistryCore`, `GridEditSessionCore`, `FilterPillAdapter`, `ViewerQueryPlanner`, `WorkspaceDraftState`, `Kanban/Pivot/Chart/Calendar/Card` projections), point `ng-entity-viewer` to `@memberjunction/viewing-core` |
| **Wave 2B** | **Slice 6** *(NEW — PARALLEL with 2A)* | **Phase 11** | None *(independent!)* | `Create/Update/List User Views` CoreActions (FLS + dry-run `RunView` + read-only policy-ceiling safe + deep links) + `metadata/actions/.user-views-actions.json` + `Query Builder` agent & prompts |
| **Wave 3A** | **Slice 2** *(AMENDED)* | Phase 3 + Phase 6 (Filters & Wire) | Slice 1, Slice 1.5 | `<mj-filter-pill-bar>` + `SmartFilterPreviewResolver` AI bar + `GridDataSource` columnar/keyset wiring consuming `@memberjunction/viewing-core` directly |
| **Wave 3B** | **Slice 3** *(AMENDED)* | Phase 4 + Phase 5 (Drawer, ViewTypes, Sharing) | Slice 1.5, Slice 2 | `RichRecordInspectorDrawerComponent` + `Kanban/Chart/Pivot` Angular renderers backed by `@memberjunction/viewing-core` + `<mj-resource-permissions>` Sharing + Pinning |
| **Wave 3C** | **Slice 7** *(NEW — PARALLEL with 3A/3B)* | **Phase 10B** | Slice 1.5 | Pure `'ts'` utility parts in `InteractiveComponents` / `react-runtime` / `react-linter`; `utilities.views` + `callbacks.OpenUserView`; Sandbox `dataRequirements.views` FLS bridge; TSX `UserViewViewer`, `EntityDataGrid` v2, `FilterPillBar`, `KanbanBoard`, `PivotMatrix`, `RecordCardGrid` + `TS` utility parts + `<mj-react-component>` Angular wrapping |
| **Wave 4** | **Slice 4** *(UNCHANGED)* | Phases 7–9 | Slices 1, 2, 3 | Zero-`localStorage` + 17 apps UIE prefs + 21 apps deep links + Global `RunView` / UI layering / Agent contexts + 37->~26 app catalog consolidation |
| **Wave 5** | **Slice 5** *(UPDATED CLOSEOUT)* | Docs, Gates & Closeout | Waves 1–4 | Full schema/doc parity, `mj:manifest`, `minor` changeset validation, Playwright E2E + live integration suites |

```mermaid
flowchart LR
    S1["Wave 1 / Slice 1: SplitPane + Workspace Parity + Grid Nav + Inline/Bulk Edit (Phases 1-2)"]
    S15["Wave 2A / Slice 1.5: L0 @memberjunction/viewing-core Extraction (Phase 10A)"]
    S6["Wave 2B / Slice 6: Query Builder MJ: User Views Actions & Prompts (Phase 11)"]
    S2["Wave 3A / Slice 2: Filter Pill Bar + PreviewSmartFilter + Columnar/Keyset (Phases 3 & 6)"]
    S3["Wave 3B / Slice 3: Rich Drawer + Kanban/Chart/Pivot + Sharing (Phases 4 & 5)"]
    S7["Wave 3C / Slice 7: TS/TSX ComponentSpec Viewing Parts + Sandbox Bridge (Phase 10B)"]
    S4["Wave 4 / Slice 4: Platform Zero-localStorage + 37-App Consolidation (Phases 7-9)"]
    S5["Wave 5 / Slice 5: Final Gates, Playwright & Live Integration Closeout"]

    S1 --> S15
    S15 --> S2
    S15 --> S3
    S15 --> S7
    S2 --> S3
    S2 --> S4
    S3 --> S4
    S4 --> S5
    S6 --> S5
    S7 --> S5
```

---

## 7. Objective Verification & Acceptance Matrix (All 11 Phases)

Software Factory is NOT finished until **every check below passes cleanly after the final edit**:

### 7.1 Unit, DOM & Type Checks
| Package | Exact Command | Mandatory Verification Coverage |
|---|---|---|
| `@memberjunction/viewing-core` | `cd packages/UI/viewing-core && pnpm test && pnpm run test:types && pnpm run build` | Zero `@angular/*`/`react` imports; unit suites for `ViewTypeRegistryCore`, `FilterPillAdapter` (exact `#7481` `RelatedFilterDescriptor`/`ListFilterDescriptor`/`RelativeDateValue` shapes + `ResolveListName`), `ViewerQueryPlanner` (`Columnar`, dynamic `Filter` vs `ViewID+Properties` routing, `BuildAggregateParams`, PK-only `AfterKey`, FLS omission), `GridEditSessionCore`, `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement`, `FieldFormatterCore`. |
| `@memberjunction/interactive-component-types`, `@memberjunction/react-runtime`, `@memberjunction/react-linter` | Run `pnpm test && pnpm run test:types && pnpm run build` in each | `'ts'` language validation (`IsComponentLanguage('ts') === true`), Babel TS utility compilation without `div` wrapper, G9 `'jsx'` parity, `declaration-generator` + `TypeCheckTsxComponentSpec` for TSX specs consuming `utilities.views`, `OpenUserView`, `dataRequirements.views`, and child `'ts'` utility parts. |
| `@memberjunction/ng-react` | `cd packages/Angular/Generic/react && pnpm test && pnpm run test:types && pnpm run build` | `legacy-jsx-and-tsx-backcompat.test.ts`, `OpenUserView` emission, `ComponentAccessPolicy` + `BridgeHostDispatcher` view resolution, `DeniedReadFields` stripping, and enriched entity metadata serialization. |
| `@memberjunction/core-actions` | `cd packages/Actions/CoreActions && pnpm test && pnpm run build` | `user-view-actions.test.ts`: `Create/Update/List User Views` entity read check, `UI: Own Rows by UserID` RLS, FLS `GetDeniedReadFields` blocking, dry-run `RunView` failure aborting `.Save()`, read-only policy ceiling safety, and `/app/data-explorer?entity=...&viewId=...` deep link output. |
| `@memberjunction/server` & `@memberjunction/core-entities-server` | `cd packages/MJServer && pnpm test && pnpm run build` + `cd packages/MJCoreEntitiesServer && pnpm test && pnpm run build` | `SmartFilterPreviewResolver.test.ts` + `MJUserViewEntityServer.smartFilterFLS.test.ts`: auth check, `CheckPermissions(Read)`, `tempView.AlternateBaseView`, strict-mode restricted-user FLS (`GetDeniedReadFields`) + unreadable related-entity `CanRead` filtering inside `BuildTemplateData`/`BuildRelatedViewsDescription`, `assertClientClauseUsesEntityBaseViews` + `FieldSecuritySQLGate.FindViolation`. |
| `@memberjunction/graphql-dataprovider` | `cd packages/GraphQLDataProvider && pnpm test && pnpm run build` | Client wire spec for `PreviewSmartFilter`. |
| `@memberjunction/ng-ui-components` | `cd packages/Angular/Generic/ui-components && pnpm test && pnpm run test:types && pnpm run build` | `split-pane.component.dom.test.ts`: ARIA separator, Arrow +/-16px step, Collapse, DragEnd (`>= 3` assertions). |
| `@memberjunction/ng-shared` | `cd packages/Angular/Explorer/shared && pnpm test && pnpm run test:types && pnpm run build` | `moved-nav-items.test.ts` (testing `FromApplicationRetired: true`), `user-preference.helper.test.ts`. |
| `@memberjunction/ng-record-changes` & `ng-record-tags` & `ng-file-storage` | Run `pnpm test && pnpm run test:types && pnpm run build` in each | DOM specs proving `Embedded=true` hides `<mj-slide-panel>`, zero `*ngIf` remains in `ng-file-storage`, zero `FileBrowserResource` in `ng-file-storage`. |
| `@memberjunction/ng-base-forms` & `ng-conversations` | Run `pnpm test && pnpm run test:types && pnpm run build` in each | `rich-record-inspector-drawer.component.dom.test.ts` (4 tabs, FLS quick-edit suppression, stepping, inline comments/history/tags); `notification.service.test.ts` asserting `0` `localStorage` calls & `BroadcastChannel` + `UserInfoEngine`. |
| `@memberjunction/ng-entity-viewer` | `cd packages/Angular/Generic/entity-viewer && pnpm test && pnpm run test:types && pnpm run build` | `<mj-filter-pill-bar>` + `<mj-filter-builder-dialog>` (`ListFilterDescriptor` name resolution from `MJ: Lists`, PR `#7481` nodes), `RefreshAggregates` syncing draft `Filter` + `Properties` + `ViewID`, `grid-edit-session` (FLS, encrypt, PK, `ConcurrencyConflict`), `Kanban`/`Chart`/`Pivot` + `view-sharing-panel` + `view-workspace` `.dom.test.ts` specs. |
| `@memberjunction/ng-explorer-core`, `ng-dashboards`, `ng-explorer-settings` | Run `pnpm test && pnpm run test:types && pnpm run build` in each | `view-resource.component.dom.test.ts`, Agent Context unit specs (`UserViewResource`, `Meet`, `File Browser`/`Library`, `Agent Feedback`), zero `localStorage` spies across `DashboardBrowser`, `KnowledgeHub`, `MCP`, query-param round-trip tests, `MovedNavItemGuard` redirects. |

### 7.2 Repo-Wide CI & Metadata Gates (Every Command Must Exit `0`)
1. `npx mj sync validate --dir=metadata` (validate declarative metadata JSON before any push!)
2. `pnpm run mj:manifest` (regenerate Angular & Server class manifests cleanly)
3. `pnpm run check:browser-manifest` (`0` server imports in `Bootstrap` / `BootstrapLite`)
4. `node scripts/dom-test-report.mjs packages/Angular/Generic --max-none=134` (must not regress!)
5. `node scripts/dom-test-report.mjs packages/Angular/Bootstrap --max-none=0`
6. `pnpm run check:ui` (`0` raw colors, `0` `.mj-btn` overrides, valid SCSS, focus rings & contrast)
7. `pnpm run check:guards` (`0` UUID violations, `0` bare `new RunView()`, `0` global `Metadata.Provider`, FLS/PK scanners)
8. `pnpm run check:standards` (`ui-layers`, `naming-conventions`, `limits-literals` — incl. `ConversationFeedbackResource` fixed!)
9. `pnpm run check:claude-md` (`0` broken inbound/outbound doc links)
10. `pnpm run check:changeset` (verify `.changeset/<slug>.md` declares **`minor`** whenever `metadata/` changed!)
11. `pnpm run test:integration` AND `MJ_INTEGRATION_TEST=1 RUN_AGENT_TESTS=1 pnpm mj test suite "Integration Tests — Live Model"`

### 7.3 End-to-End Playwright Live Browser Verification (`MJAPI:4000` + `MJExplorer:4201`)
1. **Phases 1–6 Data Explorer & `UserViewResource` Walkthrough:** Drag splitters + reload (`UserInfoEngine` persisted, 0 `localStorage`), arrow/`j`/`k`/inline cell edit/save/reload + restricted FLS cell block + `Bulk Edit` `TransactionGroup`, right-click cell filter + live `PreviewSmartFilter` pill bar (`Save as New` / `Discard`), Phase 4 tabbed drawer (`Quick Edit`, `Comments & Field Suggestions`, `History`, `Tags`) with zero nested slide-panels, **Kanban** card drag save + **Chart** + **Pivot**, `<mj-resource-permissions>` Sharing (`IsShared` auto-sync) + Pin to Home -> launch from Home, and Chrome DevTools GraphQL Network check verifying `WireFormat: 'columnar'`, narrowed `Fields`, and `SkipTotalRowCount: true` on Page 2.
2. **Phases 7–9 Platform Apps Walkthrough:** Reload across `DashboardBrowser`, `Knowledge Hub Clusters`, `MCP`, and `Chat` confirming zero runtime `localStorage`/`sessionStorage` keys written; verify URL query-param deep links reload exact selections on `Lists`, `Testing`, `Scheduling`, `Integrations`, `Knowledge Hub`, `Rubrics`, `Component Studio`, `Theme Studio`; confirm App Switcher shows ~26 clean active apps while legacy URLs (`/app/agent-feedback/*`, `/app/file-browser/*`, `/app/realtime-recordings/*`, `/app/login-studio/*`) cleanly redirect to consolidated destinations with **zero console or uncaught page errors** across light & dark themes.
3. **Phases 10–11 Cross-Agent & `ComponentSpec` Walkthrough:** Ask **`Query Builder`** in live Chat to create a filtered `MJ: User View` (e.g., Kanban or Grid with structured filters), verify dry-run SQL check succeeds and clickable `/app/data-explorer?entity=...&viewId=...` link opens directly in Data Explorer with matching Filter Pills; render a TSX `ComponentSpec` embedding **`<UserViewViewer viewId="..." />`** and **`<EntityDataGrid viewId="..." />`** inside Component Studio / Angular `<mj-react-component>`, confirming both `'in-realm'` and `'iframe-opaque'` respect FLS `GetDeniedReadFields` and fire `OpenEntityRecord` / `OpenUserView` cleanly.

---

## Appendix A: Complete 37-App Baseline Audit Scorecard (`origin/next`)

| # | App Name | Status / Def / Seq | Nav Tabs | Chrome | Btn (`mj/raw`) | Grade | Key Modernization Target in Phases 1–9 |
|---:|---|---|---:|---|---|---:|---|
| 1 | **Home** | Active · **Def** · `-1` | 1 | Exc (Hero) | 22 / 50 | **A** | Clean up raw buttons; consumes pinned User Views (`viewId`) from Phase 5. |
| 2 | **Chat** | Active · **Def** · `10` | 3 | Exc (`ng-conversations`) | 167 / 359 *(L2)* | **A-** | Phase 7: remove `localStorage` in `notification.service.ts` (`BroadcastChannel` + `UserInfoEngine`); Phase 8 UI sweep. |
| 3 | **Library** | Active · **Def** · `20` | 1 | L2 (`ng-conversations`) | 0 / 0 *(thin)* | **A-** | Phase 9: absorbs `File Browser` (`?tab=drives` / `Files` tab) + persistent drives prefs. |
| 4 | **Notetaker** | Active · **Def** · `30` | 1 | Trio | 2 / 0 | **A** | Phase 9: absorbs `Realtime Recordings` as `Recordings` tab. |
| 5 | **My Agents** | Active · **Def** · `40` | 3 | Trio (3/3) | 68 / 28 | **A-** | Phase 8: wire Agent Context on 3rd tab (`ChiefOfStaffAgentChannels`); convert 28 raw buttons. |
| 6 | **My Connected Accounts** | Active · **Def** · `50` | 1 | Trio | 27 / 6 | **A-** | Phase 7: add `UserInfoEngine` filter/sort persistence. |
| 7 | **Data Explorer** | Active · **Def** · `60` | 2 | Exc (Workspace) | 2 / 39 *(L2: 10/210)* | **B+** | **Phases 1–6 flagship** + `UserViewResource` parity + monolith slim `<2,000L` + dynamic `ViewTypeEngine`. |
| 8 | **Dashboards** | Active · Opt · `70` | 2 | Trio + LeftNav | 3 / 5 *(L2: 11/60)* | **A-** | Phase 7: fix `localStorage` leak (`dashboard-browser-view-mode` at lines `1503, 1512`). |
| 9 | **Lists** | Active · Opt · `80` | 5 | Trio (4/5) | 20 / 51 | **B+** | Phase 7: add QP round-trip (`?listId=&tab=`); complete Trio & raw `<button>` cleanup. |
| 10 | **File Browser** | Active · Opt · `200` | 1 | None | 0 / 54 *(L2: 10/92)* | **C** | Phase 8: relocate out of L2 `ng-file-storage` + fix `*ngIf`; Phase 9: fold into `Library`. |
| 11 | **Meet** | Active · Opt · `210` | 4 | Partial (1/4) | 0 / 27 | **C+** | Phase 7/8: add `UserInfoEngine`, QP (`?meetingId=`), Agent Context/Tools on 3 missing tabs. |
| 12 | **Realtime Recordings** | Active · Opt · `220` | 1 | Trio | 2 / 0 *(L2: 0/9)* | **B** | Phase 7: add QP (`?recordingId=&t=`) & UIE; Phase 9: fold into `Notetaker -> Recordings`. |
| 13 | **Routines** | Active · Opt · `230` | 1 | Trio | 2 / 0 | **A-** | Phase 7: add `UserInfoEngine` filter/view prefs. |
| 14 | **Knowledge Hub** | Active · Opt · `240` | 8 | Trio + Shell+Int | 80 / 252 | **B+** | Phase 7: fix `localStorage` (`clusters`), add QP (8 tabs); Phase 8: fix 3 bare `new RunView()`, button/token sweep. |
| 15 | **Predictive Studio** | Active · Opt · `250` | 3 | Partial | 66 / 57 | **B+** | Phase 8: complete `<mj-page-layout>`, `NotifyLoadComplete`, Agent Contexts across all 3 resources. |
| 16 | **Video Studio** | Active · Opt · `260` | 3 | Trio (3/3) | 28 / 12 | **B+** | Phase 7: add `UserInfoEngine` prefs; Phase 8: complete Agent Client Tools across tabs. |
| 17 | **Admin** | Active · Opt · `900` | 6 | Shell+Int + Trio | 23 / 10 *(sub: 111/182)* | **B+** | Phase 8: fix 7 bare `new RunView()` in `DatabaseDesigner` + sweep `explorer-settings` / `SystemDiagnostics`; Phase 9: surface `Permissions`/`Credentials` cleanly. |
| 18 | **Permissions** | Active · Opt · `910` | 3 | Trio (3/3) | 3 / 0 | **B+** | Phase 7: UIE + QP; Phase 8: require explicit provider in `permissions-shared.ts`; Phase 9 consolidation candidate. |
| 19 | **AI** | Active · Opt · `920` | 8 | Trio + Shell+Int | 127 / 253 | **B** | Phase 7: fix `MCP` `oauth_return_*` `localStorage`/`sessionStorage` + QP (7 tabs); Phase 8: UI sweep; Phase 9: absorb `Agent Feedback`. |
| 20 | **Agent Feedback** | Active · Opt · `930` | 1 | None | 2 / 11 | **C-** | Phase 8: fix `naming-conventions` + `<mj-page-layout>` + Agent Context/Tools; Phase 9: fold into `AI -> Feedback`. |
| 21 | **Actions** | Active · Opt · `940` | 3 | Trio (3/3) | 31 / 6 | **A-** | Phase 7: extend QP to remaining 2 tabs (`Overview`, `Monitor`) & UIE prefs. |
| 22 | **Workflows** | Active · Opt · `950` | 2 | Trio (2/2) | 35 / 23 | **A** | Reference flagship L2/L3 splitters + UIE + QP. |
| 23 | **Scheduling** | Active · Opt · `960` | 3 | Trio (3/3) | 8 / 5 | **B+** | Phase 7: add QP round-trip (`?jobId=&executionId=&status=`). |
| 24 | **Integrations** | Active · Opt · `970` | 4 | Trio (4/4) | 32 / 149 | **B** | Phase 7: add UIE + QP (`?connectionId=&runId=`); Phase 8: sweep 149 raw `<button>` + 26 CSS colors. |
| 25 | **Credentials** | Active · Opt · `980` | 5 | Trio (5/5) | 17 / 19 | **B-** | Phase 7: add UIE + QP; Phase 8: wire Agent Context on 4 remaining tabs; Phase 9 grouping candidate. |
| 26 | **Communication** | Active · Opt · `990` | 7 | Trio + LeftNav | 28 / 8 | **B** | Phase 7: add UIE + QP (6 remaining tabs); Phase 8: merge `Communications/` into `Communication/compliance/` + delete `.bak`. |
| 27 | **Testing** | Active · Opt · `1000` | 5 | Trio + LeftNav | 5 / 33 | **B** | Phase 7: add QP (`?suiteId=&runId=&testId=`); clean 33 raw `<button>`. |
| 28 | **Rubrics** | Active · Opt · `1010` | 3 | Trio (2/3) | 4 / 0 | **B+** | Phase 7: UIE + QP; Phase 8: move `RubricDriftResourceComponent` from `AI/components/` -> `Rubrics/`. |
| 29 | **Bulk Operations** | Active · Opt · `1020` | 1 | L2 | 14 / 2 *(L2)* | **B** | Phase 7: add UIE + QP (`?processId=&runId=`) + outer `<mj-page-layout>`. |
| 30 | **Component Studio** | Active · Opt · `1030` | 2 | Exc (IDE) | 32 / 107 | **B+** | Phase 7: add QP (`?componentId=&formId=&mode=`); Phase 8 raw `<button>` reduction. |
| 31 | **Theme Studio** | Active · Opt · `1040` | 2 | Trio (2/2) | 15 / 47 | **B** | Phase 7: add QP (`?themeId=`); Phase 8: fix 4 bare `new RunView()`; Phase 9: merge w/ `Login Studio` -> `Appearance Studio`. |
| 32 | **Login Studio** | Active · Opt · `1050` | 1 | Trio | 17 / 0 | **A-** | Phase 7: add UIE + QP; Phase 9: fold into `Appearance Studio -> Sign-in Page`. |
| 33 | **Version History** | Active · Opt · `1060` | 4 | Trio (4/4) | 1 / 14 | **B+** | Phase 7: add QP (`?labelId=&diffLeft=`); Phase 8: complete Agent Context (2 missing tabs) + raw `<button>`. |
| 34 | **Archiving** | Active · Opt · `1070` | 2 | Trio (2/2) | 0 / 0 *(L2: 0/9)* | **B** | Phase 7: add UIE + QP (`?configId=&runId=`). |
| 35 | **Work Queue** | Active · Opt · `1080` | 1 | Trio | 4 / 0 | **A-** | Phase 7: add `UserInfoEngine` filter/view prefs. |
| 36 | **Field Notes (Sample)** | Active · Opt · `9000` | 2 | N/A | 0 / 0 | **D** | Phase 9: move to `metadata-optional/mobile-app-sample/` + update `MOBILE_APP_HOSTING_GUIDE.md`. |
| 37 | **Admin (Deprecated)** | **Deprecated** | 0 | N/A | 0 / 0 | **Dep** | Superseded stub; keep retired semantics intact (alongside deprecated Phase 9 folded apps so `app-host.itest.ts:42` passes). |
