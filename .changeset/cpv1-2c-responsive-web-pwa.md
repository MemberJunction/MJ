---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-search": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-dashboard-viewer": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-explorer-app": patch
"@memberjunction/ng-dashboards": patch
---

Polish MJExplorer responsive mobile/tablet UX and PWA support while preserving the full responsive Explorer shell (ADR-7):
- Add PWA web app manifest, neutral MemberJunction 192px/512px PNG icons, `viewport-fit=cover`, `theme-color`, and `env(safe-area-inset-*)` spacing across shell header, mobile drawer, app launcher, filter sheet, login theme toggle, and chat overlay.
- Raise mobile (`<= 768px`) header and login interactive touch targets to `>= 44×44px` with zero horizontal overflow.
- Fix search input border overflow on narrow phone viewports (`<= 430px`), fix raw lowercase route slug display in Data Explorer headers, add safe-area FAB clearance to prevent corner-badge overlap, and unify inconsistent `700px` breakpoints to `768px`.
- Default `ng-entity-viewer` to Card view on phone viewports (`<= 768px`) when no view mode was explicitly chosen while preserving explicit user switches back to Grid view, and add responsive `@media (max-width: 768px)` rules across remaining Explorer dashboards using MJ semantic design tokens.
- Resolve the `<mj-card>` selector collision between `@memberjunction/ng-ui-components` and `@memberjunction/ui-primitives-core` by renaming the expandable grid card selector to `<mj-grid-card>`, delegating base surface/ARIA state to `ComputeCardProps`, and removing the `:has(> .mj-card)` CSS hack.
