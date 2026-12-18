# Responsive Mobile Sweep — Master Plan & Tracking Index

## Overview

This document defines the systematic, multi-wave audit, remediation, visual verification, and merge plan to bring **MemberJunction (`MJ`)** Explorer and all downstream **`bizapps-*`** Angular applications to a clean, touch-friendly, zero-overflow mobile standard (`390×844`) with **zero visual regressions** on desktop (`1440×900`).

> **Tracking Convention:** Once this Master Plan PR (**PR 0**) is merged, its title and description are frozen (never edited post-merge). Every implementation PR across Waves 1, 2, and 3 links back to PR 0 in its description and logs a summary comment on PR 0 upon merge.

---

## Quality & Verification Gates (Required for Every Implementation PR)

Every implementation PR must satisfy **all** of the following gates before merge:

### 1. Dual-Viewport Playwright Visual & DOM Audit Protocol
For every audited route/surface, capture **Before** and **After** screenshots at both viewports:
- **Desktop:** `1440×900` (must exhibit **zero visual regressions** or unintended layout shifts)
- **Mobile:** `390×844` (iPhone 14/15 portrait viewport)

Automated DOM assertions on every mobile view:
- **Zero horizontal overflow:** `document.documentElement.scrollWidth <= document.documentElement.clientWidth` and no unintended overflowing main/content containers (`scrollWidth <= clientWidth + 1` unless explicitly scrollable like a data grid or horizontal pill bar).
- **No clipped or overlapping controls:** Header titles, primary CTAs, search inputs, filter popovers, cards, sidebars/drawers, and dialogs remain readable, unclipped, and non-overlapping.
- **Touch-friendly ergonomics:** Primary interactive controls meet comfortable tap targets, left rails/sidebars collapse or stack cleanly on mobile, and multi-column grids adapt down to single-column or fluid tracks without cramping.
- **No temporary PNGs committed to git branches:** Verification screenshots are attached to PR descriptions/comments (or external/gist URLs) rather than checked into `next`.

### 2. Design-Token, Angular & Layering Compliance
All changes must adhere strictly to MJ engineering standards:
- **Semantic design tokens only** (`.claude/rules/design-tokens.md`): Never introduce hardcoded hex/rgb/hsl/named colors or primitive tokens (`--mj-color-*`). Use semantic `--mj-*` tokens and `color-mix()` where translucent variants are needed so light and dark themes both stay crisp.
- **Button discipline** (`packages/Angular/CLAUDE.md`): Never override `.mj-btn` or `.mj-btn-*` in component CSS; use `mjButton` `[variant]` / `[size]` inputs or container-scoped layout rules.
- **Modern Angular & MJ conventions**: `@if`/`@for`/`@switch`, PascalCase public / camelCase private members, no `any`, no Router imports in `Generic/**` / `*-ng-widgets` packages (`guides/UI_LAYERING_GUIDE.md`), shared `<mj-page-layout>` / `<mj-page-header>` / `<mj-page-body>` / `<mj-page-header-interior>` chrome (`packages/Angular/Explorer/dashboards/CLAUDE.md`).

### 3. Independent Adversarial Visual & Code Clearance
Before opening/merging each implementation PR, an **independent read-only reviewer** inspects:
- Both **Before** and **After** Desktop (`1440×900`) and Mobile (`390×844`) PNG screenshots directly.
- The full `git diff` against all design-token, Angular, and responsive standards.
- Any finding is remediated and re-verified with fresh screenshots until explicitly cleared.

### 4. Automated Local & Remote CI Gates
- **MJ local gates:** `npm run check:ui`, `npm run check:standards`, `npm run check:guards`, `npm run check:changeset` (`patch` changeset listing every modified package under `packages/`), and `pnpm test` on every modified package.
- **Remote GitHub CI:** 100% green on every PR.
- **Merge strategy:** Standard merge commits only (`gh pr merge --merge --admin --delete-branch` — never squash-merge).

---

## Repository & Surface Inventory

### Wave 1 — `MemberJunction/MJ` Priority Core Surfaces (Immediate Priority)

| Priority | Surface / Package | Key Entry Points / Components | Primary Mobile Risk Areas |
|---|---|---|---|
| **P0** | **My Agents** (`packages/Angular/Explorer/dashboards/src/ChiefOfStaff/`) | `ChiefOfStaffOverview`, `ChiefOfStaffGovernance` (Agents), `ChiefOfStaffAgentChannels`, `ChiefOfStaffApprovals`, `ChiefOfStaffFollowedSurfaces` | Multi-column bento/master-detail layouts, fixed `288px` left roster rail, agent strip & density controls, header/toolbar action crowding, channel policy forms, fixed `min-width` cards/inputs (`220px`–`340px`) |
| **P0** | **Explorer Shell & Shared Chrome** (`packages/Angular/Explorer/explorer-core`, `packages/Angular/Generic/ui-components`) | Top shell header, app switcher, nav tabs/rail, `<mj-page-layout>`, `<mj-page-header>`, `<mj-page-header-interior>`, `<mj-left-nav>` | Horizontal overflow in header/nav tabs, cramped page-header `[meta]`/`[actions]`/`[toolbar]` slots, left-nav drawer collapse on `<=768px` |
| **P1** | **Home** (`dashboards/src/Home/`) | Home Overview, pinned items, recent items, add-pin panel, sidebar | Grid card overflow, pin-edit toolbar wrapping, sidebar drawer overlap |
| **P1** | **Data Explorer** (`dashboards/src/DataExplorer/`, `Generic/entity-viewer`) | Entity browser home, entity data grid, filter/view bar, detail slide-in panel | Fixed-width sidebars, toolbar overflow, detail drawer width on `390px` |
| **P1** | **Conversations** (`explorer-core` chat resource, `Generic/conversations`) | Conversation list rail, message thread, composer, chat overlay | Split-pane collision between thread list and active chat, composer controls clipping |
| **P1** | **Workflows** (`dashboards/src/Workflows/`, `Generic/task-graph-editor`) | Workflows dashboard, run list, workflow canvas/debugger | Header/toolbar crowding, split list/detail panes, canvas viewport overflow |

---

### Wave 2 — `MemberJunction/MJ` Remaining Explorer Dashboards & Core Entity Forms

Split into clean, focused PRs grouped by functional area so each PR remains reviewable and independently verified:

1. **Wave 2A — AI, Knowledge Hub & Content Surfaces**
   - `dashboards/src/AI/` (Agents, Models, Prompts, Analytics, Duplicates, Vectors, Autotagging, Tags — 70 template/style files, 12 with `@media`)
   - `dashboards/src/KnowledgeHub/` (Search, Config, Feature Pipelines, Scheduling, Clusters, Visualize — 26 files, 4 with `@media`)
   - `dashboards/src/PredictiveStudio/`, `Rubrics/`, `Testing/`, `Notetaker/`, `VideoStudio/`
2. **Wave 2B — Operations, Automation & Data Surfaces**
   - `dashboards/src/Actions/`, `Lists/`, `Scheduling/`, `Integration/`, `MCP/`, `Communication/`, `WorkQueue/`, `UserRoutines/`, `ConnectedAccounts/`, `Credentials/`, `VersionHistory/`, `TelephonyOperations/`, `RealtimeRecordings/`
3. **Wave 2C — Admin, Studios & Developer Tools**
   - `dashboards/src/Admin/`, `AdminLimits/`, `AdminOverrides/`, `APIKeys/`, `ApplicationRoles/`, `Permissions/`, `SystemDiagnostics/`, `HealthObservatory/`, `DevTools/`, `QueryBrowser/`, `EntityAdmin/`, `DatabaseDesigner/`, `DashboardBrowser/`, `DashboardEditor/`, `ComponentStudio/`, `FormBuilder/`, `ThemeStudio/`, `LoginStudio/`
   - `packages/Angular/Explorer/explorer-settings/` (User Management, Role Management, Application/Entity settings)
4. **Wave 2D — Core Entity Forms & Form Infrastructure**
   - `packages/Angular/Generic/base-forms/` (`<mj-record-form-container>`, `<mj-form-toolbar>`, section layout, form dialogs & slide-ins)
   - `packages/Angular/Explorer/core-entity-forms/` (custom extended forms & generated form layout behavior)

---

### Wave 3 — Downstream `bizapps-*` Repositories (1 Clean PR Per Affected Repo)

Every downstream repository is cloned cleanly from its default branch (`origin/next`), audited at `1440×900` and `390×844`, and remediated in a dedicated PR. Repositories that already pass cleanly with zero mobile defects are verified and explicitly marked as clean without creating unnecessary PRs.

| # | Repository | Angular Packages | Components | Dashboards | Forms | Existing `@media` Files (Ext / Inline) | Status |
|---|---|---|---|---:|---:|---|---|
| 1 | `MemberJunction/bizapps-accounting` | `@mj-biz-apps/accounting-ng` | 79 | 25 | 27 | 11 ext / 4 inline | Queued |
| 2 | `MemberJunction/bizapps-ats` | `@mj-biz-apps/ats-ng` | 27 | 3 | 12 | 0 ext / 4 inline | Queued |
| 3 | `MemberJunction/bizapps-caliber` | `@mj-biz-apps/caliber-ng` | 101 | 4 | 27 | 30 ext / 1 inline | Queued |
| 4 | `MemberJunction/bizapps-collaboration` | `collaboration-ng`, `collaboration-ng-widgets`, `ux-gallery`, `example-space-types-ng` | 66 | 1 | 20 | 0 ext / 17 inline | Queued |
| 5 | `MemberJunction/bizapps-committees` | `@mj-biz-apps/committees-ng` | 66 | 15 | 11 | 23 ext / 3 inline | Queued |
| 6 | `MemberJunction/bizapps-common` | `@mj-biz-apps/common-ng` | 52 | 3 | 32 | 3 ext / 0 inline | Queued |
| 7 | `MemberJunction/bizapps-community` | `community-ng`, `community-ng-widgets` | 36 | 1 | 25 | 6 ext / 0 inline | Queued |
| 8 | `MemberJunction/bizapps-contact-center` | `@mj-biz-apps/contact-center-ng` | 18 | 2 | 16 | 0 ext / 0 inline | Queued |
| 9 | `MemberJunction/bizapps-contracts` | `@mj-biz-apps/contracts-ng` | 11 | 3 | 7 | 1 ext / 0 inline | Queued |
| 10 | `MemberJunction/bizapps-forms` | `@mj-biz-apps/forms-ng` | 66 | 4 | 23 | 3 ext / 14 inline | Queued |
| 11 | `MemberJunction/bizapps-fpna` | `@mj-biz-apps/fpna-ng` | 50 | 4 | 35 | 5 ext / 0 inline | Queued |
| 12 | `MemberJunction/bizapps-issues` | `@mj-biz-apps/issues-ng` | 14 | 3 | 6 | 0 ext / 1 inline | Queued |
| 13 | `MemberJunction/bizapps-marketing` | `@mj-biz-apps/marketing-ng` | 137 | 13 | 79 | 1 ext / 1 inline | Queued |
| 14 | `MemberJunction/bizapps-orders` | `@mj-biz-apps/orders-ng` | 119 | 3 | 80 | 7 ext / 12 inline | Queued |
| 15 | `MemberJunction/bizapps-planning` | `@mj-biz-apps/planning-ng` | 17 | 4 | 0 | 0 ext / 3 inline | Queued |
| 16 | `MemberJunction/bizapps-referrals` | `@mj-biz-apps/referrals-ng` | 8 | 7 | 0 | 0 ext / 0 inline | Queued |
| 17 | `MemberJunction/bizapps-sales` | `@mj-biz-apps/sales-ng` | 34 | 1 | 25 | 1 ext / 1 inline | Queued |
| 18 | `MemberJunction/bizapps-secure-messaging` | `@mj-biz-apps/secure-messaging-ng` | 18 | 2 | 6 | 2 ext / 3 inline | Queued |
| 19 | `MemberJunction/bizapps-sonar` | `@mj-biz-apps/sonar-ng` | 35 | 8 | 14 | 9 ext / 0 inline | Queued |
| 20 | `MemberJunction/bizapps-tasks` | `tasks-ng`, `tasks-ng-widgets` | 105 | 7 | 45 | 1 ext / 15 inline | Queued |
| 21 | `MemberJunction/bizapps-voting` | `voting-ng`, `voting-ng-widgets` | 45 | 2 | 30 | 0 ext / 4 inline | Queued |
| — | `MemberJunction/bizapps-credentialing` | `@mj-biz-apps/credentialing-ng` | 0 | 0 | 0 | 0 / 0 | N/A (no Angular components) |

---

## Standard Responsive Breakpoints & Patterns

To ensure consistency across `MJ` and all `bizapps-*` apps:
- **Tablet / Compact Desktop:** `@media (max-width: 1024px)` — collapse auxiliary right rails, reduce multi-column grids to 2 columns, tighten padding.
- **Mobile Navigation / Split-Pane Collapse:** `@media (max-width: 768px)` — stack master-detail / split-pane layouts or convert left rails to collapsible drawers/sheets; wrap header `[actions]` and `[toolbar]` rows cleanly; allow horizontal scrolling inside explicit data tables/grids rather than expanding page width.
- **Compact Phone (`390×844`):** `@media (max-width: 480px)` — single-column card grids (`minmax(min(100%, 260px), 1fr)` or `1fr`), full-width primary inputs/search fields, `min-width: 0` on all flex/grid children to prevent blowout, `overflow-wrap: anywhere` on long identifiers/emails/URLs, and touch-friendly button/control heights without overriding `.mj-btn`.

---

## Progress Log

All merged PRs across Waves 1, 2, and 3 are posted as chronological comments on **PR 0** so the full sweep history stays auditable without modifying this document or PR 0 after merge.
