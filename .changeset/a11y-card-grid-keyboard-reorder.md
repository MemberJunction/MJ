---
"@memberjunction/ng-dashboard-viewer": patch
---

Enable keyboard-accessible Card Grid card reordering on desktop viewports in `DashboardViewerComponent`. Move up and Move down buttons now render in Customize mode on both desktop and mobile for mutable placements, size to at least 26px on desktop and 44px on mobile or coarse touch pointers, preserve or shift focus across boundary moves, update DOM order synchronously when committing reorders, and announce new positions via a polite visually hidden status live region.
