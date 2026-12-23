---
"@memberjunction/ng-dashboards": patch
---

Address accessibility follow-ups from PR #7585 across Data Explorer Home, the left navigation rail, Saved Views Library, Lists Hub, and Query Browser: keyboard-accessible saved view cards and table rows without nested interactive controls, interactive Home KPI stat tiles, sibling select/favorite buttons in the entity rail, full WAI-ARIA Tabs semantics on Workbench Activity, semantic `<nav>` with `aria-current="page"` on the collapsed Lists strip, removed unused `role="grid"` on the Views table, and `aria-pressed` / `aria-expanded` / `aria-label` state coverage.
