# One Contract — Wave S2 Core Home (`one-contract-s2-home`)

**Package:** `@memberjunction/ng-dashboards` (`packages/Angular/Explorer/dashboards`, `"mjUILayer": "surface"`)  
**Scope:** Wave S2 Slice 2 (`S2-Home`)

---

## 1. Purpose & Architectural Invariants

Wave S2 Core Home delivers the layered Card Grid dashboard experience on `HomeDashboardComponent` backed by `@memberjunction/ng-dashboard-viewer`, instant-first-paint compiled Angular default widgets, `UserInfoEngine`-governed per-user layout overlays, and Reset to default cleanup while preserving 100% of existing Home overview, `?dashboard=` deep linking, `mj-home-dashboard-switcher`, `HomeAppPinService`, `home-agent-context.ts`, Quick Access, and application access filtering.

### Non-Negotiable Engineering Rules

1. **Zero `any`, Zero Lazy `unknown`, Zero `.Get()`/`.Set()`**: All layout resolution, validation, widget props, and overlay persistence use strongly typed interfaces and `@memberjunction/ng-dashboard-viewer` / `@memberjunction/interactive-component-types`.
2. **Zero `window.localStorage` / `window.sessionStorage`**: User Card Grid overrides persist exclusively via `UserInfoEngine` (`HomeApp.CardGridUserOverlay` via `GetSetting` / `SetSettingDebounced`), and `ResetHomeCardGridToDefault` cleans up both the overlay and per-placement widget settings.
3. **Single Winning Base Layout (Never Merging Roles)**: `ResolveValidatedHomeCardGridLayout` delegates to `ResolveLayeredCardGridLayout` to pick the highest-priority matching `roleLayouts` entry (or `globalLayout` fallback), never merging placements across roles, and preserves `locked: true` placements immutable.
4. **Gate G11 Validation & Instant Compiled Angular Fallback**: Invalid candidate layouts fail Gate G11 (`ValidateCardGridLayout`) and automatically fall back to `BuildDefaultHomeCardGridConfig()` using compiled Angular widgets (`HomeQuickAccessWidgetComponent`, `HomePinnedShortcutsWidgetComponent`, `HomeNotificationsSummaryWidgetComponent`) with zero React runtime or BizApps dependencies.
5. **Semantic `--mj-*` Design Tokens & Zero Raw Markdown Leaks**: Component styles use semantic `--mj-*` CSS custom properties exclusively; summaries and notification previews strip Markdown syntax via `StripMarkdownPreview`.

---

## 2. Implemented Capabilities

### 2.1 Layered Layout Helper & Persistence (`src/Home/home-layered-layout.ts`)

- `BuildDefaultHomeCardGridConfig()` & `BuildDefaultHomeDashboardConfig()`: 12-column (`16px` gap, `home` surface) default layout hosting the three compiled Angular Core Home widgets.
- `ResolveValidatedHomeCardGridLayout(config, options)`: runs Gate G11 `ValidateCardGridLayout`, falls back cleanly to compiled Angular defaults on validation errors, and resolves one winning base layer + flat user overrides.
- `LoadHomeCardGridUserOverlay` / `SaveHomeCardGridUserOverlay` / `ApplyHomeCardGridOverride` / `ReorderHomeCardGridPlacement` / `ResizeHomeCardGridPlacement` / `ToggleHomeCardGridPlacementHidden`: manages per-user overrides under `HomeApp.CardGridUserOverlay` via `UserInfoEngine.GetSetting` and `SetSettingDebounced`.
- `ResetHomeCardGridToDefault`: restores the winning base layout, deletes `HomeApp.CardGridUserOverlay`, and invokes `CleanupPlacementsUserState` for unlocked placement settings.
- `StripMarkdownPreview`: sanitizes card descriptions and notification previews to plain text.

### 2.2 Compiled Angular Default Widgets (`src/Home/`)

- `HomeQuickAccessWidgetComponent` (`@RegisterClass(BaseDashboardPart, 'HomeQuickAccessWidget')`): displays accessible applications filtered via `IsApplicationAccessibleForUser` (`UserInfoEngine.UserHasApplicationAccess` / `CheckUserApplicationAccess`, with `RunView` `ResultType: 'simple'` fallback) plus recent shortcuts, emitting upward `NavigationRequested` intents.
- `HomePinnedShortcutsWidgetComponent` (`@RegisterClass(BaseDashboardPart, 'HomePinnedShortcutsWidget')`): displays pinned shortcut counts, kind filters (`All` / `Dashboards` / `Other`), and upward navigation intents.
- `HomeNotificationsSummaryWidgetComponent` (`@RegisterClass(BaseDashboardPart, 'HomeNotificationsSummaryWidget')`): displays unread and recent notifications (`MJNotificationService.Notifications$` + `RunView` `ResultType: 'simple'` fallback) with plain-text Markdown stripping and `All` / `Unread` filter persistence.

### 2.3 `HomeDashboardComponent` Integration (`src/Home/home-dashboard.component.*`)

- Preserves `<mj-page-layout>`, `BaseResourceComponent`, `NotifyLoadComplete()`, `?dashboard=` round-trip, `mj-home-dashboard-switcher`, `HomeAppPinService`, `home-agent-context.ts`, and classic Overview behavior.
- When Card Grid mode is active (`UseCardGridLayout`, `CardGridLayoutConfig`, `Data.Configuration['layoutMode'] === 'card-grid'`, or `HomeApp.CardGridEnabled === 'true'`), renders `<mj-page-layout>` + `<mj-page-header>` + `<mj-page-body>` + `<mj-dashboard-viewer>` with Customize/Reorder controls and a conditional `Reset to default` button when user overrides exist.

---

## 3. Verification Commands

```bash
pnpm --filter @memberjunction/ng-dashboards build
pnpm --filter @memberjunction/ng-dashboards test:types
pnpm --filter @memberjunction/ng-dashboards test
node packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/verify-home-card-grid.mjs
npm run check:guards
npm run check:ui
npm run check:naming
npm run check:changeset
```

### 3.1 Browser Smoke & WCAG 2.1 AA Verification

`src/Home/__tests__/playwright/verify-home-card-grid.mjs` boots the compiled `CoreDashboardsModule` and `HomeDashboardComponent` in headless Chromium (`@playwright/test` + `@axe-core/playwright`) with FontAwesome 6.7.2 and compiled `--mj-*` design tokens, verifying default Role layout rendering, Markdown stripping, application access filtering, live Customize resize (`colSpan = 4`) persistence via `UserInfoEngine`, Reset to default cleanup, mobile responsiveness, zero console/page/HTTP errors, and zero WCAG 2.1 AA violations across all states (`__artifacts__/home-card-grid-*.png`).
