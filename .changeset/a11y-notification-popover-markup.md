---
"@memberjunction/ng-explorer-core": patch
---

Fix two WCAG 4.1.2 accessibility defects in `NotificationPopoverComponent`: replace the nested quick-read `<button>` inside `<div role="button">` notification rows with two independent sibling `<button type="button">` controls (preserving the full-row primary click target and identical layout), and replace incomplete `role="tablist"` / `role="tab"` markup on the Unread / All filter pills with `role="group"` and `aria-pressed` toggle buttons. Also keep keyboard focus inside the popover when quick-read removes a row from the Unread filter, moving it to the row that takes its place (or the pressed filter pill when the list empties).
