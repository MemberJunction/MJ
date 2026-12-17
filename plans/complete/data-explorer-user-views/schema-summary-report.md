# Data Explorer & User Views Platform-Wide — Schema & Entity Summary

**Date:** 2026-12-10  
**SQL Schema Migrations:** **0** (No SQL Server `migrations/` or PostgreSQL `migrations-pg/` changes)  
**Additive Metadata Sync Artifacts:** Declarative metadata updates across `metadata/` and `metadata-optional/`

---

## 1. Database Schema & Migrations Summary

| Category | Count | Details |
|---|---|---|
| **New Tables Added** | **0** | No schema DDL changes |
| **Existing Tables Altered** | **0** | All features compose existing `MJ: User Views`, `MJ: View Types`, `MJ: User View Categories`, `MJ: Resource Permissions`, `MJ: User Settings`, `MJ: Actions`, `MJ: AI Agents`, `MJ: Applications`, and `MJ: Components` tables |
| **SQL Server Migrations (`migrations/`)** | **0** | None |
| **PostgreSQL Migrations (`migrations-pg/`)** | **0** | None |
| **Generated ORM / CodeGen Drift** | **0** | Existing generated entity classes (`MJUserViewEntity`, `MJViewTypeEntity`, etc.) used directly |

---

## 2. Declarative Metadata Artifacts (`metadata/` & `metadata-optional/`)

### 2.1 Actions (`metadata/actions/.user-views-actions.json`)

Registered three new server-side actions in `@memberjunction/core-actions`:
- `Create User View` (`CreateUserViewAction`)
- `Update User View` (`UpdateUserViewAction`)
- `List User Views` (`ListUserViewsAction`)

### 2.2 AI Agent & Prompt Templates

- `metadata/agents/.query-builder-agent.json`: Linked `Create User View`, `Update User View`, and `List User Views` actions and permissions to **Query Builder** and **Query Strategist** (`List User Views`).
- `metadata/prompts/templates/query-builder/system-prompt.md` & `query-strategist-prompt.md`: Documented the `MJ: User Views` vs. `MJ: Queries` decision matrix, FLS/RLS safety rules, and `OpenResourceCommand` / `DeepLinkUrl` emission.

### 2.3 Pluggable View Types (`metadata/view-types/.view-types.json`)

Added three `MJ: View Types` metadata entries backed by `@memberjunction/viewing-core` and `@memberjunction/ng-entity-viewer`:
- `Kanban` (`DriverClass: "KanbanViewType"`, `PropertySheetDriverClass: "KanbanViewPropSheet"`)
- `Chart` (`DriverClass: "ChartViewType"`, `PropertySheetDriverClass: "ChartViewPropSheet"`)
- `Pivot` (`DriverClass: "PivotViewType"`, `PropertySheetDriverClass: "PivotViewPropSheet"`)

### 2.4 Reusable Viewing `MJ: Components` (`metadata/components/.components.json`)

Upgraded `EntityDataGrid` from legacy JS to strict TSX and added seven reusable `ComponentSpec` entries (`spec/generic/*.spec.json`, `code/generic/*`, `descriptions/generic/*`, `functional-requirements/generic/*`, `technical-design/generic/*`, plus `how-to-create-new-components.md`):
- **TSX UI Components**: `UserViewViewer`, `EntityDataGrid`, `FilterPillBar`, `RecordCardGrid`, `KanbanBoard`, `PivotMatrix`
- **Pure-TS Utility Modules (`language: "ts"`, `type: "utility"`)**: `ViewingQueryHelpers`, `ViewingFilterHelpers`

### 2.5 Explorer Application Consolidation (`metadata/applications/` & `metadata-optional/`)

Declaratively consolidated built-in Explorer applications (`metadata/applications/*.json`, `metadata/application-roles/.application-roles.json`) with full URL/pin redirect parity via `MOVED_NAV_ITEMS`:
- Folded `Agent Feedback` → `AI`, `File Browser` → `Library`, `Realtime Recordings` → `Notetaker`, `Login Studio` + `Theme Studio` → `Appearance Studio`, `Permissions` + `Credentials` → `Admin`.
- Relocated optional `Field Notes (Sample)` application metadata to `metadata-optional/mobile-app-sample/`.

---

## 3. Permanent Evergreen Documentation

- [`guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md) (indexed in [`guides/README.md`](../../../guides/README.md))
- [`packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md`](../../../packages/Angular/Generic/entity-viewer/VIEW_TYPE_PLUGINS.md)
- Package READMEs across `@memberjunction/viewing-core`, `@memberjunction/ng-entity-viewer`, `@memberjunction/ng-dashboards`, `@memberjunction/ng-explorer-core`, `@memberjunction/ng-base-forms`, `@memberjunction/ng-ui-components`, `@memberjunction/ng-shared`, `@memberjunction/ng-record-changes`, `@memberjunction/ng-record-tags`, `@memberjunction/ng-react`, `@memberjunction/interactive-component-types`, `@memberjunction/react-runtime`, `@memberjunction/react-linter`, `@memberjunction/core-actions`, `@memberjunction/core-entities-server`, `@memberjunction/server`, and `@memberjunction/graphql-dataprovider`.
