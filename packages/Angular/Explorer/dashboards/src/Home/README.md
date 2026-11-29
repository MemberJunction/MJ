# Core Home Dashboard (`@memberjunction/ng-dashboards`)

The Core Home dashboard (`HomeDashboardComponent`, registered under `@RegisterClass(BaseResourceComponent, 'HomeDashboard')`) provides both the classic Overview (greeting, Pinned items, and My Applications) and the opt-in **Layered Card Grid** experience rendered through `@memberjunction/ng-dashboard-viewer`'s `<mj-dashboard-viewer>`.

## Architecture Overview

- **Page Chrome & UI Primitives**: Wrapped in `<mj-page-layout>`, `<mj-page-header>`, and `<mj-page-body>`, using `<mj-surface>`, `<mj-stat-tile>`, `<mj-card>`, `<mj-row>`, and `<mj-badge>` from `@memberjunction/ui-primitives-core/angular` with semantic `--mj-*` CSS design tokens.
- **Layered Card Grid (`home-layered-layout.ts`)**:
  - **Single Winning Base Layer**: `ResolveValidatedHomeCardGridLayout` validates candidate configs through Gate G11 (`ValidateCardGridLayout`) and selects the single highest-priority matching role layout (else global default, falling back to compiled Angular defaults if validation fails).
  - **Default Compiled Widgets**: `HomePinnedShortcutsWidgetComponent`, `HomeQuickAccessWidgetComponent`, and `HomeNotificationsSummaryWidgetComponent` register via `@RegisterClass(BaseDashboardPart, ...)` with static `WidgetDiscoveryMetadata` for instant first paint.
- **Customize Mode & Pluggable Widget Catalog Picker**:
  - Clicking **Customize** reveals the inline Customize & Reorder bar with **`+ Add Widget`**.
  - Opening the Widget Catalog Picker calls `DiscoverPluggableWidgets(provider, 'home')` to combine compiled `ClassFactory` `BaseDashboardPart` widgets matching `'home'` and `Published` + `Approved` `Widget` `MJ: Components` records (batched `RunView` with `ResultType: 'simple'`).
  - The picker renders `<mj-surface>`, `<mj-card>`, `<mj-row>`, and `<mj-badge>` with filter tabs (**All**, **Compiled Widgets**, **Runtime ComponentSpec (JSX / TSX)**), live search, kind badges (`Angular`, `JSX`, `TSX`), Markdown-stripped descriptions (`StripMarkdownPreview`), and `+ Add` / `Remove` actions.
  - User-added placements support resizing (`1/3`, `1/2`, `Full`), reordering (`up`/`down`), direct removal, and full cleanup on **Reset to default**.
- **Governed Persistence (`UserInfoEngine`)**:
  - All per-user layout customizations (`placements` overrides and `addedPlacements`) persist solely under `UserInfoEngine` setting `HomeApp.CardGridUserOverlay` via `SetSettingDebounced` / `GetSetting` / `DeleteSetting` (zero `localStorage` usage).

## Testing

```bash
cd packages/Angular/Explorer/dashboards
pnpm run build
pnpm run test:types
pnpm vitest run src/Home/
```

For headless Chromium Playwright verification of the Card Grid and Widget Catalog Picker, see `src/Home/__tests__/playwright/`.
