---
"@memberjunction/display-core": patch
"@memberjunction/display-react": patch
"@memberjunction/ng-bootstrap": patch
"@memberjunction/ng-bootstrap-lite": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-gantt": patch
"@memberjunction/ng-query-viewer": patch
"@memberjunction/server-bootstrap": patch
---

S16 UX L0–L5 final QA polish, accessibility fixes, and regression test coverage:

- **`@memberjunction/display-react`:** Rendered viewport-derived `GanttChart` time-axis header ticks (keeping month+day labels for short Fit All ranges via `includeYear = stepDays >= 60` so labels remain unique), added `role="row"`/`role="gridcell"` semantics in `CalendarDisplay` and `GanttChart`, suppressed Cartesian axis rails on pie/donut `ChartDisplay`, improved WCAG 2.1 AA semantics/truncation across display widgets, and added corresponding unit tests.
- **`@memberjunction/display-core`:** Updated semantic contrast tokens in `display-tokens.css`.
- **`@memberjunction/ng-gantt`:** Widened default grid/owner columns, added label halos, moved the `TODAY` indicator behind bars/labels, and improved treegrid semantics and contrast.
- **`@memberjunction/ng-entity-viewer` & `@memberjunction/ng-query-viewer`:** Hardened async reload/save guards, error handling, SQL escaping, and added DOM regression tests (`F-8a`–`F-8e`).
- **`@memberjunction/ng-bootstrap`, `@memberjunction/ng-bootstrap-lite`, `@memberjunction/server-bootstrap`:** Updated generated `mj-class-registrations.ts` manifests.
