# S4.1c — Home Widget Catalog & Badge Pill Visual QA Polish

**Package:** `@memberjunction/ng-dashboards` (`packages/Angular/Explorer/dashboards/src/Home/`)  
**Status:** Implemented

---

## 1. Root Causes & Fixes

### 1.1 Customized Badge Pill Icon-to-Text Spacing (`S3-AC-1`)
- **Root Cause:** `<mj-badge>` projects `<ng-content />` inside `<span class="mj-badge-label">`, whose base primitive style sets `display: inline-flex; align-items: center;` without `gap`. Inline whitespace between `<i class="fa-solid fa-sliders">` and `Customized` collapsed inside the flex formatting context, causing the icon to touch the `C` in `Customized` (and similarly in `Role layout` and `Default fallback` pills).
- **Fix:**
  - Updated `.home-card-grid-pill` in `home-dashboard.component.css` to use `display: inline-flex; align-items: center; gap: var(--mj-space-1, 4px);` (replacing `gap: 5px`).
  - Added `.home-card-grid-pill-content` wrapper spans inside `<mj-badge class="home-card-grid-pill ...">` in `home-dashboard.component.html` with `display: inline-flex; align-items: center; gap: var(--mj-space-1, 4px);` so every pill icon and label have clean `4px` (`--mj-space-1`) horizontal separation and vertical centering.

### 1.2 Widget Catalog Picker Card Height & Density (`S3-AC-2`)
- **Root Cause:** Unlayered global `.mj-card` / `mj-card` rules in `@memberjunction/ng-ui-components` (`card-grid.scss`) apply `height: 100%; min-height: 290px;` and larger padding, overriding `@layer primitives` on `<mj-card class="widget-catalog-card">`. Each catalog card stretched to `290px` tall with surplus vertical whitespace, pushing the lower catalog row below the fold.
- **Fix:**
  - Updated `.widget-catalog-card` (and `.widget-catalog-empty`) in `home-dashboard.component.css` with `height: auto; min-height: 0; padding: var(--mj-space-2) var(--mj-space-3); border-radius: var(--mj-radius-md);` and `--mj-row-min-height: 0; --mj-row-padding-block: var(--mj-space-0-5);`, plus `gap: var(--mj-space-2-5, 10px)` on `.widget-catalog-grid`.
  - All 6+ catalog widgets now render compactly above the fold at standard desktop viewport height (`1440x900`) using semantic `--mj-*` spacing tokens and zero hardcoded colors.

---

## 2. Verification

- **Build (`ngc`):** `pnpm --filter @memberjunction/ng-dashboards build`
- **Unit & DOM Tests (Vitest):** `pnpm --filter @memberjunction/ng-dashboards test` (including `src/Home/home-dashboard-visual-qa.test.ts` and `src/Home/home-dashboard.styles.dom.test.ts`)
- **Headless Browser Verification (Playwright):**
  - `node packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/verify-home-card-grid.mjs`
  - `node packages/Angular/Explorer/dashboards/src/Home/__tests__/playwright/verify-home-widget-catalog.mjs`
- **Repo Gates:** `npm run check:ui`, `npm run check:guards`, `npm run check:changeset`
