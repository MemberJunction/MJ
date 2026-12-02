# Core Home Dashboard (`@memberjunction/ng-dashboards`)

The Core Home dashboard (`HomeDashboardComponent`, registered under `@RegisterClass(BaseResourceComponent, 'HomeDashboard')`) provides both the classic Overview (greeting, Pinned items, and My Applications) and the unified **Layered Card Grid** experience rendered through `@memberjunction/ng-dashboard-viewer`'s `<mj-dashboard-viewer>`.

## Architecture Overview

- **Page Chrome & UI Primitives**: Wrapped in `<mj-page-layout>`, `<mj-page-header>`, and `<mj-page-body>`, composing `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-row>`, and `<mj-badge>` from `@memberjunction/ui-primitives-core/angular` with semantic `--mj-*` CSS design tokens. View mode stays quiet with a single **Customize** button (and subtle active-dot indicator when personal overrides exist).
- **Fluid 12-Column Layered Card Grid (`home-layered-layout.ts`)**:
  - **Single Winning Base Layer**: `ResolveValidatedHomeCardGridLayout` validates candidate configs through Gate G11 (`ValidateCardGridLayout`) and selects the single highest-priority matching Role layout (else Org Default, falling back to compiled Angular defaults if validation fails).
  - **Compiled Default Parts Registered in `MJ: Components`**: `HomePinnedShortcutsWidgetComponent`, `HomeQuickAccessWidgetComponent`, and `HomeNotificationsSummaryWidgetComponent` register via `@RegisterClass(BaseDashboardPart, ...)` AND live as `ExecutionMode = 'Compiled'` rows in `MJ: Components` under `metadata/applications/.home-application.json` (`relatedEntities["MJ: Components"]`), enabling lazy discovery and `ClassFactory.GetRegistrationAsync` loading.
  - **Fluid Micro-Grid**: 12-column responsive widths (`3..12` cols), `48px` vertical height steps (`Auto` or explicit `heightPx`, double-click bottom handle to reset to Auto), 2D drag-reorder with adaptive row rebalancing, and `locked: true` governance protection.
- **Unified Part Gallery (`+ Add Part`)**:
  - Entering Customize mode exposes **`+ Add Part`** and **`Properties`**.
  - Opening the Part Gallery calls `DiscoverPluggableWidgets(provider, 'home')` (backed by the Central `MJ: Components` Part Registry) combined with built-in **`Data & Views`** parts (`Entity View`, `Saved Query`, `AI Artifact`, `Web Page`).
  - Dynamic category pills show **`All` · `Data & Views` · App pills (`Home`, `CRM`, `Orders`, ...) · `Custom`**, while the `All Types | Compiled | Runtime` execution filter stays collapsed behind the `fa-sliders` Advanced button.
  - Picking a `Data & Views` part smoothly routes into `<mj-dashboard-part-dialog Mode="add" [InitialPartTypeName]>` so users can pin any Entity View, Saved Query, AI Artifact, or Web Page directly onto Home.
- **Unified Part Configuration & Properties/Event Wires**:
  - Clicking the Configure (`fa-sliders`) button on any unlocked Home card opens `<mj-dashboard-part-dialog Mode="edit">` with `PartInputsEditor`, persisting per-user title/icon/config overrides live without reloading.
  - Clicking **Properties** in Customize mode opens `<mj-dashboard-properties-dialog>`, updating `DashboardPropertyResolver` live across all mounted Home parts (Views, Queries, WebURLs, Compiled Angular parts, and Runtime ComponentSpec parts).
- **Governed Persistence (`MJ: Dashboard User States`)**:
  - All per-user Home customizations (`overlay.placements`, `overlay.addedPlacements`, personal `properties` & `wires`, up to 20 named/auto-saved versions, and last-render thumbnails) persist in `MJ: Dashboard User States` via `dashboard-user-state-storage.ts` (zero `localStorage` usage). Confirming **Reset to default** automatically captures a restore snapshot before clearing the overlay.

## Testing

```bash
cd packages/Angular/Explorer/dashboards
pnpm run build
pnpm run test:types
pnpm vitest run src/Home/
```

For real headless Chromium Playwright verification of the Home Card Grid, Unified Part Gallery, Part Configuration, and Properties & Event Wires, see `src/Home/__tests__/playwright/`.
