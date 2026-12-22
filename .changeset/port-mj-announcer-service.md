---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-dashboard-viewer": patch
---

Port `MJAnnouncerService` (backed by `@angular/cdk/a11y` `LiveAnnouncer`) into `@memberjunction/ng-ui-components` and switch Card Grid reorder announcements in `@memberjunction/ng-dashboard-viewer` to use it, removing the component-local live region.
