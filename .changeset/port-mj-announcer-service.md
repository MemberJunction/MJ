---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-dashboard-viewer": patch
---

Add `MJAnnouncerService` to `@memberjunction/ng-ui-components`, a shared screen reader live region that queues messages sent close together instead of letting the latest replace the rest, and use it for Card Grid reorder announcements in `@memberjunction/ng-dashboard-viewer` in place of the component's own live region.
