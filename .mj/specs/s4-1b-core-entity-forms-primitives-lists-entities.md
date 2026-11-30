# S4.1b: Core Entity Forms — Overview Panels, MJ: Lists, and Full-Width MJ: Entities

- **Task**: `5DA2B51C-F8A6-46C9-9C25-5B2EBF8CB735` (One Contract Wave S4.1 Form Chrome)
- **Package**: `@memberjunction/ng-core-entity-forms` (`packages/Angular/Explorer/core-entity-forms`)
- **Target Branch Base**: `sf/epic-f179a034-one-contract-wave-s4-1-form-chrome-r`

## Architecture Summary

### 1. `@memberjunction/ui-primitives-core` Workspace Dependency (`S2-AC-1`)
- Added `"@memberjunction/ui-primitives-core": "6.3.0-edge.2"` to `packages/Angular/Explorer/core-entity-forms/package.json` matching `@memberjunction/ng-base-forms` and regenerated `pnpm-lock.yaml`'s importer entry for `@memberjunction/ng-core-entity-forms`.
- Imported `@memberjunction/ui-primitives-core/angular` standalone primitives (`MJSurfaceComponent`, `MJCardComponent`, `MJStatTileComponent`, `MJBadgeComponent`, `MJRowComponent`, `MJIconComponent`, `MJMetricComponent`, and part directives) into `MemberJunctionCoreEntityFormsModule`.

### 2. Primary Lead Overview Panels (`S2-AC-2`)
Updated all 5 core Overview slot panels:
- `Companies/company-overview.panel.ts` (`CompanyOverviewPanel`)
- `Employees/employee-overview.panel.ts` (`EmployeeOverviewPanel`)
- `AIAgentCategories/ai-agent-category-overview.panel.ts` (`AIAgentCategoryOverviewPanel`)
- `Users/user-overview.panel.ts` (`UserOverviewPanel`)
- `Conversations/conversation-overview.panel.ts` (`ConversationOverviewPanel`)

Each panel:
- Declares `@RegisterClassEx(BaseFormPanel, { metadata: { entity, slot: 'before-fields', sortKey: 250, contributionKey: 'overview', sectionKey: 'overview', inclusion: 'Primary', count: false } })`.
- Wraps content in `<mj-collapsible-panel SectionKey="overview" SectionName="Overview" Icon="fa-solid fa-gauge-high" [Order]="DisplayOrder" [Form]="FormComponent" [FormContext]="FormContext" [DefaultExpanded]="true">` with null-safe `FormComponent` / `Record` guards.
- Renders structured KPI tiles and detail lists using `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-badge>`, and `<mj-row>`, using semantic `--mj-*` CSS tokens and FontAwesome Free Solid (`fa-solid`) icons exclusively.

### 3. `MJ: Lists` Container Migration (`S2-AC-3`)
- Migrated `MJListFormComponentExtended` (`src/lib/custom/Lists/list-form.component.{ts,html,css}`) from its bespoke CSS Grid `.nav-rail` shell onto `<mj-record-form-container>` with sticky `[before-toolbar]` header (`header.list-header`).
- Replaced manual nav switching DOM with 6 `<mj-collapsible-panel Variant="related-entity">` sections (`overview`, `items`, `refresh`, `sharing`, `activity`, `settings`) styled with MJ UI Primitives; Settings sub-cards render inside `<mj-card>` blocks (avoiding nested `<mj-collapsible-panel>` flattening).
- Added `MJListFormPolicy` (`@RegisterClassEx(BaseFormPolicy, { key: 'MJ: Lists', metadata: { entity: 'MJ: Lists' } })`) and `LoadMJListFormComponentExtended()` enforcing `Layout: 'left-nav'` and `'overview'` lead placement while preserving extra groups.
- Retained `ActiveSection`, `activeSection`, `SetActiveSection`, `setActiveSection`, `NavItems`, `SectionPickerItems`, `OnSectionPicked`, `@RegisterClass(BaseFormComponent, 'MJ: Lists')`, `super.ngOnDestroy()`, dialogs, source review/refresh panel, and inline edits.

### 4. `MJ: Entities` Full-Width Container Migration (`S2-AC-4`)
- Migrated `MJEntityFormComponentExtended` (`src/lib/custom/Entities/entity-form.component.{ts,html,css}`) onto `<mj-record-form-container [WidthMode]="EffectiveEntityWidthMode">` defaulting to `'full-width'` via `getDefaultFormWidthMode()` / `getFormWidthMode()` overrides while honoring user toolbar toggle persistence in `FormStateService` (`UserInfoEngine`).
- Moved `.explorer-header` (including IS-A parent/child/virtual badges, breadcrumb, and clickable `<mj-stat-tile>` summary tiles) into `<div before-toolbar>`.
- Converted all 9 explorer sections (`overview`, `fields`, `relationships`, `organicKeys`, `permissions`, `data`, `lineage`, `history`, `settings`) to `<mj-collapsible-panel Variant="related-entity">` wrapped with `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, and `<mj-badge>`, lazily mounting `<mj-entity-viewer>` until `'data'` is visited (`HasVisitedData`).
- Added `MJEntityFormPolicy` and `LoadMJEntityFormComponentExtended()`.

### 5. Safety Boundaries (`S2-AC-5`)
- Zero edits to `OwnsEntireFormBody = true` studio forms (`Queries`, `AIAgentSessions`, `Actions`, `EntityActions`, `Templates`, `AIPrompts`, `AIPromptRuns`).
- Verified `src/__tests__/form-ngondestroy-super.test.ts`, CSS semantic `--mj-*` token compliance, zero `any`/`unknown` shortcuts, zero `.Get()`/`.Set()`, zero `localStorage`, and zero FA Pro icons.
