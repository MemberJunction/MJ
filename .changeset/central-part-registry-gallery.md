---
"@memberjunction/core-entities": minor
"@memberjunction/server": minor
"@memberjunction/ng-core-entity-forms": minor
"@memberjunction/ng-dashboard-viewer": minor
"@memberjunction/ng-dashboards": minor
---

Add central `MJ: Components` part-registry fields (`ApplicationID`, `DriverClass`, `ExecutionMode`, `Icon`, `Category`, `SupportedSurfaces`), register all 8 core `BaseDashboardPart` widgets under their owning applications in `metadata/applications/`, unify compiled and runtime discovery with user application-access filtering and `ClassFactory.GetRegistrationAsync` lazy-loading plus full `Properties` & `Events` parity for compiled parts, and upgrade Home and Dashboard Editor modals to the app-categorized Part Gallery.
