---
"@memberjunction/ng-dashboard-viewer": patch
"@memberjunction/ng-dashboards": patch
---

Upgrade Card Grid layouts to fluid micro-grid sizing (every integer column `3..12` plus `48px` micro-row height steps from `144px` to `1152px` with `Auto` intrinsic height default and double-click reset to `Auto`), add smart beside-drop hit-testing and automatic row rebalancing (`ComputeRowRebalanceColSpans` with live preview and persistence across partial and full rows), add `SelfHeaded` support to eliminate double headers on resized Home cards, polish the mobile customization floating dock to prevent chat FAB overlap, and upgrade `HomePinnedShortcutsWidgetComponent` with `@container`-adaptive Wide/Medium/Narrow layouts, a single accessible gear menu, and an opt-in collapse toggle (off by default).
