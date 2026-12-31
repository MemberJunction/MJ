---
"@memberjunction/scheduling-core": patch
"@memberjunction/ng-inbox-workspace": patch
---

Remove hardcoded ICF demo fixtures from `<mj-inbox-scheduling-panel>` and wire both Unified Availability & Team Scheduler and Public & Team Booking Links (`/book`) to 100% real live MJ data via `this.ProviderToUse`, including loading skeletons, real empty states with `OpenConnectedAccountsRequested` CTA, real connected calendar discovery/enablement, colleague search with consent handling, and real `MJ: Scheduling Event Types` booking link management and live preview.
